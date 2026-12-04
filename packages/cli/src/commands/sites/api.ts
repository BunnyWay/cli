import type { createComputeClient } from "@bunny.net/openapi-client";
import type { components } from "@bunny.net/openapi-client/generated/core.d.ts";
import {
  type CoreClient,
  fetchStorageZone,
  fetchStorageZones,
  type StorageZoneModel,
} from "@/commands/storage/api.ts";
import {
  type ZoneTierChoice,
  zoneTierChoice,
  zoneTierLabel,
  zoneTierValue,
} from "@/commands/storage/constants.ts";
import {
  connectStorageZone,
  deleteFile,
  downloadFile,
  listFiles,
  type StorageZone,
  uploadFile,
} from "@/commands/storage/files-api.ts";
import { mapWithConcurrency } from "@/core/concurrency.ts";
import {
  type EdgeRule,
  EdgeRuleAction,
  EdgeRuleMatch,
  EdgeRuleTriggerType,
  fetchEdgeRules,
  upsertEdgeRule,
} from "@/core/edge-rules.ts";
import { ApiError, errorMessage, UserError } from "@/core/errors.ts";
import {
  createPullZone,
  setForceSsl,
  systemHostname,
} from "@/core/hostnames/index.ts";
import { logger } from "@/core/logger.ts";
import {
  ASSET_BROWSER_TTL_SECONDS,
  ASSET_EXTENSION_GROUPS,
  ASSETS_RULE_DESC,
  AUTO_PRUNE_KEEP,
  DEPLOY_HEADER,
  DEPLOYS_DIR,
  deployPrefix,
  GATE_RULE_DESC,
  type LegacySiteState,
  migrateLegacyState,
  notFoundSettings,
  PLACEHOLDER_DEPLOY,
  parseLegacyState,
  parseRemoteState,
  REMOTE_STATE_PATH,
  REWRITE_RULE_DESC,
  type RemoteSiteState,
  STATE_RULE_DESC,
  STATE_VERSION,
  siteResourcePattern,
  suffixedResourceName,
} from "./constants.ts";

export type ComputeClient = ReturnType<typeof createComputeClient>;
type PullZone = components["schemas"]["PullZoneModel"];

// Storage-file IO seam; tests swap these for an in-memory store (bun's `mock.module` leaks across files, this doesn't).
export const siteFiles = {
  connect: connectStorageZone,
  download: downloadFile,
  upload: uploadFile,
  remove: deleteFile,
  list: listFiles,
};

/** Everything a sites command needs once the site is resolved. */
export interface SiteContext {
  state: RemoteSiteState;
  /** Checksum of the state as read; the optimistic lock for writes. */
  etag: string;
  storageZone: StorageZoneModel;
  connection: StorageZone;
}

interface SiteSummary extends SiteContext {
  systemHostname?: string;
}

export function sha256Hex(text: string): string {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(text);
  return hasher.digest("hex");
}

// Only a genuine 404 means "no file"; 401/timeout/5xx must propagate so ownership checks never fail open.
function isNotFoundError(err: unknown): boolean {
  return err instanceof Error && /not found/i.test(err.message);
}

async function downloadText(
  connection: StorageZone,
  path: string,
): Promise<string | null> {
  try {
    const { stream } = await siteFiles.download(connection, path);
    return await new Response(stream).text();
  } catch (err) {
    if (isNotFoundError(err)) return null;
    throw err;
  }
}

function readRawState(connection: StorageZone): Promise<string | null> {
  return downloadText(connection, REMOTE_STATE_PATH);
}

/** Read `_bunny/site.json`. Returns null when the zone isn't a site. */
export async function readRemoteState(
  connection: StorageZone,
): Promise<{ state: RemoteSiteState; etag: string } | null> {
  const raw = await downloadText(connection, REMOTE_STATE_PATH);
  if (raw === null) return null;
  const state = parseRemoteState(raw);
  if (!state) return null;
  return { state, etag: sha256Hex(raw) };
}

// Re-read state right before a destructive step, since a confirmation window is long enough for a concurrent writer to change it.
export async function rereadRemoteState(
  connection: StorageZone,
  retryHint: string,
): Promise<{ state: RemoteSiteState; etag: string }> {
  const fresh = await readRemoteState(connection);
  if (!fresh)
    throw new UserError("Couldn't re-read the site state.", retryHint);
  return fresh;
}

// Write `_bunny/site.json` (returns the new etag). On an `expectedEtag` mismatch a parseable concurrent state is reconciled: deploy records merge (minus any `removedIds` this writer intentionally deleted, so a prune racing a deploy doesn't resurrect pruned records), and the current/previous pointers follow `promotedTo` (last promote wins; a non-promoting writer adopts the concurrent pointers rather than clobber them with its stale read). An unparseable conflict aborts rather than overwrite.
export async function writeRemoteState(
  connection: StorageZone,
  state: RemoteSiteState,
  expectedEtag?: string,
  opts?: {
    /** Deploy this writer just promoted to production; omit when the write doesn't change `current`. */
    promotedTo?: string;
    /** Deploy IDs this writer intentionally removed (e.g. prune); the conflict merge must not resurrect them from concurrent state. */
    removedIds?: readonly string[];
  },
): Promise<string> {
  if (expectedEtag) {
    const current = await downloadText(connection, REMOTE_STATE_PATH);
    if (current !== null && sha256Hex(current) !== expectedEtag) {
      const remote = parseRemoteState(current);
      if (!remote) {
        throw new UserError(
          "Remote site state changed since it was read and is no longer parseable.",
          "Another process may be writing it. Re-run the command.",
        );
      }
      const ours = new Set(state.deploys.map((d) => d.id));
      const removed = new Set(opts?.removedIds ?? []);
      state.deploys = [
        ...state.deploys,
        ...remote.deploys.filter((d) => !ours.has(d.id) && !removed.has(d.id)),
      ].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      state.keep ??= remote.keep;
      if (opts?.promotedTo) {
        // Our promote wins (it set CURRENT_DEPLOY last), and the concurrent writer's production deploy becomes the rollback target.
        state.current = opts.promotedTo;
        state.previous =
          remote.current && remote.current !== opts.promotedTo
            ? remote.current
            : remote.previous;
      } else {
        state.current = remote.current;
        state.previous = remote.previous;
      }
      logger.warn(
        "Remote site state changed since it was read (concurrent deploy?): merged deploy records.",
      );
    }
  }
  const raw = `${JSON.stringify(state, null, 2)}\n`;
  await siteFiles.upload(connection, REMOTE_STATE_PATH, new Blob([raw]), {
    sha256Checksum: sha256Hex(raw).toUpperCase(),
  });
  return sha256Hex(raw);
}

export type ZoneState =
  | { kind: "legacy"; state: LegacySiteState; etag: string }
  | { kind: "current"; state: RemoteSiteState }
  | { kind: "none" };

export async function classifySiteZone(
  zone: StorageZoneModel,
): Promise<ZoneState> {
  const raw = await readRawState(siteFiles.connect(zone));
  if (raw === null) return { kind: "none" };
  const legacy = parseLegacyState(raw);
  if (legacy) return { kind: "legacy", state: legacy, etag: sha256Hex(raw) };
  const current = parseRemoteState(raw);
  if (current) return { kind: "current", state: current };
  return { kind: "none" };
}

export async function siteContextFromZone(
  zone: StorageZoneModel,
): Promise<SiteContext | null> {
  const connection = siteFiles.connect(zone);
  const remote = await readRemoteState(connection);
  if (!remote) return null;
  return { ...remote, storageZone: zone, connection };
}

const PULL_ZONE_PAGE_SIZE = 1000;

interface PullZonePage {
  Items?: PullZone[];
  CurrentPage?: number;
  HasMoreItems?: boolean;
}

// List pull zones, tolerating both response shapes: the plain array the spec documents, and the `{ Items, CurrentPage, HasMoreItems }` envelope the live API returns for some queries.
async function fetchPullZones(
  client: CoreClient,
  search?: string,
): Promise<PullZone[]> {
  const all: PullZone[] = [];
  let page: number | undefined;
  while (true) {
    const { data } = await client.GET("/pullzone", {
      params: {
        query: {
          ...(search !== undefined ? { search } : {}),
          ...(page !== undefined ? { page } : {}),
          perPage: PULL_ZONE_PAGE_SIZE,
        },
      },
    });

    const raw = data as unknown;
    if (Array.isArray(raw)) {
      // A plain array is the complete result set.
      all.push(...(raw as PullZone[]));
      return all;
    }

    const envelope = (raw ?? {}) as PullZonePage;
    const items = envelope.Items ?? [];
    all.push(...items);
    // Empty page guards against a server that never clears HasMoreItems.
    if (!envelope.HasMoreItems || items.length === 0) return all;
    page = (envelope.CurrentPage ?? 0) + 1;
  }
}

// Discover sites: every storage-backed pull zone gets the per-zone `_bunny/site.json` read (concurrency-capped). A candidate is only a site when the state names it as the site's own pull zone, so another zone pointed at the same storage origin is never mistaken for one.
export async function fetchSites(client: CoreClient): Promise<SiteSummary[]> {
  // One list call per resource; a per-zone GET for every candidate bursts the core API into 429s on larger accounts.
  const [pullZones, storageZones] = await Promise.all([
    fetchPullZones(client),
    fetchStorageZones(client),
  ]);
  const zonesById = new Map(storageZones.map((zone) => [zone.Id, zone]));
  const candidates = pullZones.filter(
    // The live API reports "no storage origin" as 0 (URL origin) or -1 (script/container origin), not null.
    (pz: PullZone) => (pz.StorageZoneId ?? 0) > 0,
  );

  let unreadable = 0;
  const summaries = await mapWithConcurrency(
    candidates,
    8,
    async (pz: PullZone): Promise<SiteSummary | null> => {
      try {
        const listed = zonesById.get(pz.StorageZoneId);
        const zone = listed?.Password
          ? listed
          : await fetchStorageZone(client, pz.StorageZoneId as number);
        const context = await siteContextFromZone(zone);
        if (!context || context.state.pullZoneId !== pz.Id) return null;
        return { ...context, systemHostname: systemHostname(pz.Hostnames) };
      } catch {
        unreadable++;
        return null;
      }
    },
  );
  if (unreadable > 0) {
    logger.warn(
      `Couldn't read ${unreadable} storage zone${unreadable === 1 ? "" : "s"}, so some sites may be missing; re-run to retry.`,
    );
  }

  return summaries
    .filter((s): s is SiteSummary => s !== null)
    .sort((a, b) => a.state.name.localeCompare(b.state.name));
}

// Account storage zones whose name is `sites-{name}-{suffix}`, re-fetched by ID because search results may omit the zone password.
async function findSiteStorageZones(
  client: CoreClient,
  name: string,
): Promise<StorageZoneModel[]> {
  const { data } = await client.GET("/storagezone", {
    params: { query: { search: name } },
  });
  const pattern = siteResourcePattern(name);
  const matches = (data ?? []).filter((zone) => pattern.test(zone.Name ?? ""));
  return Promise.all(
    matches
      .filter((zone) => zone.Id != null)
      .map((zone) => fetchStorageZone(client, zone.Id as number)),
  );
}

// The site's pull zone on a resumed create: the name-pattern match already pointing at the storage zone.
async function findSitePullZone(
  client: CoreClient,
  name: string,
  storageZoneId: number,
): Promise<PullZone | undefined> {
  const pattern = siteResourcePattern(name);
  return (await fetchPullZones(client, name)).find(
    (pz) => pattern.test(pz.Name ?? "") && pz.StorageZoneId === storageZoneId,
  );
}

// The globally-unique name is taken (often by another account, so the pre-create lookup missed it): a 409, or a 400 whose message says so.
function isNameTaken(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  if (err.status === 409) return true;
  return (
    err.status === 400 &&
    /already (exists|taken|in use)|not available|is taken/i.test(err.message)
  );
}

// Edge caches everything (purged on publish); browsers revalidate everything (max-age=0) except what the assets rule overrides.
const SITE_CACHE_SETTINGS = {
  CacheControlMaxAgeOverride: 2592000,
  CacheControlPublicMaxAgeOverride: 0,
};

// Applied at create/migrate and again on a site's first publish, which is when an imported zone takes them on.
export async function applySiteCacheSettings(
  coreClient: CoreClient,
  pullZoneId: number,
): Promise<void> {
  await coreClient.POST("/pullzone/{id}", {
    params: { path: { id: pullZoneId } },
    body: SITE_CACHE_SETTINGS,
  });
}

// The API's "no middleware script" sentinel on update. `null` is accepted and silently ignored, and `-1` is rejected as a missing script, so neither clears the field.
const NO_MIDDLEWARE_SCRIPT = 0;

// Verified rather than assumed: an ignored detach would leave the router rewriting into `*/deploys/*`, which the gate rule blocks, so the site would serve 403s.
export async function detachMiddlewareScript(
  coreClient: CoreClient,
  pullZoneId: number,
): Promise<number | null> {
  const attached = await fetchMiddlewareScriptId(coreClient, pullZoneId);
  if (attached == null) return null;
  await coreClient.POST("/pullzone/{id}", {
    params: { path: { id: pullZoneId } },
    body: { MiddlewareScriptId: NO_MIDDLEWARE_SCRIPT },
  });
  if ((await fetchMiddlewareScriptId(coreClient, pullZoneId)) != null) {
    throw new UserError(
      `Couldn't detach edge script ${attached} from pull zone ${pullZoneId}.`,
      "Remove the linked edge script from the pull zone in the dashboard, then re-run this command.",
    );
  }
  return attached;
}

async function fetchMiddlewareScriptId(
  coreClient: CoreClient,
  pullZoneId: number,
): Promise<number | null> {
  const { data } = await coreClient.GET("/pullzone/{id}", {
    params: { path: { id: pullZoneId } },
  });
  const id = data?.MiddlewareScriptId;
  return id == null || id === NO_MIDDLEWARE_SCRIPT ? null : id;
}

const DEPLOYS_PATTERN = `*/${DEPLOYS_DIR}/*`;

// The rules that serve a site, rewrite last so a failed upsert never switches routing early; bodies are rebuilt in full so a hand-edited rule heals, except the rewrite rule's extra exclusions.
function siteRules(
  storageZone: { Id: number; Name: string },
  deployId: string,
  exclusions: string[] = [],
): Array<EdgeRule & { Description: string }> {
  return [
    {
      Description: GATE_RULE_DESC,
      Enabled: true,
      ActionType: EdgeRuleAction.BlockRequest,
      TriggerMatchingType: EdgeRuleMatch.Any,
      Triggers: [
        {
          Type: EdgeRuleTriggerType.Url,
          PatternMatches: [DEPLOYS_PATTERN],
          PatternMatchingType: EdgeRuleMatch.Any,
        },
      ],
    },
    {
      Description: STATE_RULE_DESC,
      Enabled: true,
      ActionType: EdgeRuleAction.BlockRequest,
      TriggerMatchingType: EdgeRuleMatch.Any,
      Triggers: [
        {
          Type: EdgeRuleTriggerType.Url,
          PatternMatches: ["*/_bunny/*"],
          PatternMatchingType: EdgeRuleMatch.Any,
        },
      ],
    },
    ...ASSET_EXTENSION_GROUPS.map((extensions, i) => ({
      Description: `${ASSETS_RULE_DESC} (${i + 1})`,
      Enabled: true,
      ActionType: EdgeRuleAction.OverrideBrowserCacheTime,
      ActionParameter1: String(ASSET_BROWSER_TTL_SECONDS),
      TriggerMatchingType: EdgeRuleMatch.Any,
      Triggers: [
        {
          Type: EdgeRuleTriggerType.UrlExtension,
          PatternMatches: [...extensions],
          PatternMatchingType: EdgeRuleMatch.Any,
        },
      ],
    })),
    {
      Description: REWRITE_RULE_DESC,
      Enabled: true,
      ActionType: EdgeRuleAction.OriginStorage,
      ActionParameter1: String(storageZone.Id),
      ActionParameter2: storageZone.Name,
      ActionParameter3: `/${deployPrefix(deployId)}/`,
      ExtraActions: [
        {
          ActionType: EdgeRuleAction.SetResponseHeader,
          ActionParameter1: DEPLOY_HEADER,
          ActionParameter2: deployId,
        },
      ],
      TriggerMatchingType: EdgeRuleMatch.Any,
      Triggers: [
        {
          Type: EdgeRuleTriggerType.Url,
          PatternMatches: [DEPLOYS_PATTERN, ...exclusions],
          PatternMatchingType: EdgeRuleMatch.None,
        },
      ],
    },
  ];
}

// Paths a user excluded from the rewrite rule (e.g. `*/api/*` routed to another origin); storage-origin rules win over origin-URL rules whatever the order, so this is the only way to route around the site.
function rewriteExclusions(rules: EdgeRule[]): string[] {
  const trigger = rules
    .find((r) => r.Description === REWRITE_RULE_DESC)
    ?.Triggers?.find(
      (t) =>
        t.Type === EdgeRuleTriggerType.Url &&
        t.PatternMatchingType === EdgeRuleMatch.None,
    );
  return (trigger?.PatternMatches ?? []).filter((p) => p !== DEPLOYS_PATTERN);
}

/** An Override Origin URL rule whose URL patterns the serve rule still matches, so the site answers instead. */
export interface ShadowedRule {
  name: string;
  patterns: string[];
}

function shadowedOriginRules(
  rules: EdgeRule[],
  exclusions: string[],
): ShadowedRule[] {
  const shadowed: ShadowedRule[] = [];
  for (const rule of rules) {
    if (rule.Enabled === false) continue;
    const routesOrigin =
      rule.ActionType === EdgeRuleAction.OriginUrl ||
      rule.ExtraActions?.some((a) => a.ActionType === EdgeRuleAction.OriginUrl);
    if (!routesOrigin) continue;
    const patterns = (rule.Triggers ?? [])
      .filter(
        (t) =>
          t.Type === EdgeRuleTriggerType.Url &&
          t.PatternMatchingType !== EdgeRuleMatch.None,
      )
      .flatMap((t) => t.PatternMatches ?? [])
      .filter((p) => !exclusions.includes(p));
    if (patterns.length > 0) {
      shadowed.push({
        name: rule.Description || rule.Guid || "unnamed",
        patterns,
      });
    }
  }
  return shadowed;
}

// Converge the pull zone's rules on `deployId`; create and promote both funnel through here, so a missing or stale rule heals on any run.
async function ensureSiteRules(opts: {
  coreClient: CoreClient;
  pullZoneId: number;
  storageZone: StorageZoneModel;
  deployId: string;
}): Promise<ShadowedRule[]> {
  const { coreClient, pullZoneId, storageZone, deployId } = opts;
  const { Id: storageZoneId, Name: storageZoneName } = storageZone;
  if (storageZoneId == null || !storageZoneName) {
    throw new UserError("The site's storage zone is missing its ID or name.");
  }
  const existing = await fetchEdgeRules(coreClient, pullZoneId);
  const exclusions = rewriteExclusions(existing);
  for (const rule of siteRules(
    { Id: storageZoneId, Name: storageZoneName },
    deployId,
    exclusions,
  )) {
    await upsertEdgeRule(coreClient, pullZoneId, rule, existing);
  }
  return shadowedOriginRules(existing, exclusions);
}

interface CreateSiteOptions {
  coreClient: CoreClient;
  name: string;
  /** Explicitly requested region; a fresh zone falls back to DE, and a resumed zone must already be in it. */
  region?: string;
  tier?: ZoneTierChoice;
  /** Progress callback; drives the spinner text. */
  onStep?: (message: string) => void;
}

export interface CreateSiteResult extends SiteContext {
  systemHostname?: string;
  reused: { storageZone: boolean; pullZone: boolean };
}

// Provision a site (storage zone -> placeholder -> pull zone -> cache settings + edge rules -> state); each step looks up by name first so a half-finished create re-runs cleanly, and a zone already carrying state is never re-provisioned.
export async function createSite(
  opts: CreateSiteOptions,
): Promise<CreateSiteResult> {
  const { coreClient, name, region, tier } = opts;
  const step = opts.onStep ?? (() => {});
  const reused = { storageZone: false, pullZone: false };

  // 1. Storage zone; the site's identity.
  // A stateless name-pattern match is a half-finished create to resume; one carrying this site's state already is the site.
  step("Creating storage zone...");
  // An imported site keeps its original zone names, so the name-pattern scan below can't see it.
  if ((await fetchSites(coreClient)).some((s) => s.state.name === name)) {
    throw new UserError(
      `Site "${name}" already exists.`,
      `Run \`bunny sites link ${name}\` to use it from this directory.`,
    );
  }
  let storageZone: StorageZoneModel | undefined;
  for (const zone of await findSiteStorageZones(coreClient, name)) {
    const existing = await siteContextFromZone(zone);
    if (existing?.state.name === name) {
      throw new UserError(
        `Site "${name}" already exists.`,
        `Run \`bunny sites link ${name}\` to use it from this directory.`,
      );
    }
    if (!existing && !storageZone) storageZone = zone;
  }
  if (storageZone) {
    // Tier is fixed at creation, so a resumed zone can't be moved to the requested one; say so instead of finishing on the wrong tier.
    if (tier && zoneTierChoice(storageZone) !== tier) {
      throw new UserError(
        `A half-finished site zone for "${name}" is on the ${zoneTierLabel(storageZone, "long")} tier, but \`--tier ${tier}\` was requested.`,
        `Storage tier can't be changed after a zone is created. Re-run with \`--tier ${zoneTierChoice(storageZone)}\` (or without \`--tier\`) to resume it, or delete storage zone "${storageZone.Name}" to start over.`,
      );
    }
    // The primary region is fixed at creation too; only an explicit --region mismatch is an error, so a flagless retry resumes the zone where it is.
    if (region && storageZone.Region && storageZone.Region !== region) {
      throw new UserError(
        `A half-finished site zone for "${name}" is in the ${storageZone.Region} region, but \`--region ${region}\` was requested.`,
        `Storage region can't be changed after a zone is created. Re-run with \`--region ${storageZone.Region}\` (or without \`--region\`) to resume it, or delete storage zone "${storageZone.Name}" to start over.`,
      );
    }
    reused.storageZone = true;
  } else {
    // The suffix keeps the globally-unique name from colliding with other accounts; retry fresh suffixes on the off chance one still does.
    for (let attempt = 0; !storageZone && attempt < 3; attempt++) {
      const zoneName = suffixedResourceName(name);
      try {
        const { data } = await coreClient.POST("/storagezone", {
          body: {
            Name: zoneName,
            Region: region ?? "DE",
            ReplicationRegions: null,
            ZoneTier: tier ? zoneTierValue(tier) : undefined,
          },
        });
        if (!data?.Id) {
          throw new UserError(`Failed to create storage zone "${zoneName}".`);
        }
        // Re-fetch for the full record (including the zone password).
        storageZone = await fetchStorageZone(coreClient, data.Id);
      } catch (err) {
        if (!isNameTaken(err)) throw err;
      }
    }
    if (!storageZone) {
      throw new UserError(
        `Couldn't find an available storage zone name for "${name}".`,
        "Re-run the command, or choose a different site name.",
      );
    }
  }
  const storageZoneId = storageZone.Id;
  if (storageZoneId == null) {
    throw new UserError(`Storage zone "${name}" has no ID.`);
  }

  // 2. Pull zone with the storage origin.
  // Named like the storage zone; a fresh suffix on collision keeps the create moving (nothing keys on the names matching).
  step("Creating pull zone...");
  const resourceName = storageZone.Name ?? name;
  let pullZone = await findSitePullZone(coreClient, name, storageZoneId);
  if (pullZone) {
    reused.pullZone = true;
  } else {
    let pullZoneName = resourceName;
    for (let attempt = 0; !pullZone && attempt < 3; attempt++) {
      try {
        pullZone = await createPullZone(
          coreClient,
          pullZoneName,
          storageZoneId,
        );
      } catch (err) {
        if (!isNameTaken(err)) throw err;
        pullZoneName = suffixedResourceName(name);
      }
    }
    if (!pullZone) {
      throw new UserError(
        `Couldn't find an available pull zone name for "${name}".`,
        "Re-run the command, or choose a different site name.",
      );
    }
  }
  if (pullZone.Id == null) {
    throw new UserError(`Pull zone "${name}" has no ID.`);
  }

  // 3. Cache settings + edge rules, immediately after the zone exists: an unruled zone serves the raw storage origin.
  step("Configuring edge rules...");
  const systemHost = systemHostname(pullZone.Hostnames);
  if (!systemHost) {
    throw new UserError(
      `Pull zone "${resourceName}" has no system hostname.`,
      "Re-run the command to finish provisioning.",
    );
  }
  await applySiteCacheSettings(coreClient, pullZone.Id);
  await ensureSiteRules({
    coreClient,
    pullZoneId: pullZone.Id,
    storageZone,
    deployId: PLACEHOLDER_DEPLOY,
  });

  // Force HTTPS on the <name>.b-cdn.net system host (already on bunny's wildcard cert, so this just redirects HTTP); best-effort.
  try {
    await setForceSsl(coreClient, pullZone.Id, systemHost, true);
  } catch (err) {
    logger.warn(`Couldn't force HTTPS on ${systemHost}: ${errorMessage(err)}`);
  }

  // 4. Remote state; from here on the zone identifies as a site.
  step("Writing site state...");
  const connection = siteFiles.connect(storageZone);
  const state: RemoteSiteState = {
    version: STATE_VERSION,
    name,
    storageZoneId,
    pullZoneId: pullZone.Id,
    keep: AUTO_PRUNE_KEEP,
    deploys: [],
  };
  // A fresh zone's credentials propagate asynchronously and refuse writes for the first seconds; retry briefly instead of failing the create.
  let etag: string;
  for (let attempt = 0; ; attempt++) {
    try {
      etag = await writeRemoteState(connection, state);
      break;
    } catch (err) {
      if (attempt >= 5 || !/unauthorized/i.test(errorMessage(err))) throw err;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }

  return {
    state,
    etag,
    storageZone,
    connection,
    systemHostname: systemHostname(pullZone.Hostnames),
    reused,
  };
}

// Paths the site layout writes to; a zone already using either at its root can't be imported without clobbering or hiding content.
const RESERVED_ROOT_ENTRIES = [DEPLOYS_DIR, "_bunny"];
const SITE_RULE_PREFIX = "bunny sites:";

export interface SiteImportPlan {
  storageZone: StorageZoneModel;
  pullZone: PullZone;
  /** Files and directories at the zone root; they keep serving until the first deploy, then stay in storage unserved. */
  rootEntries: number;
  /** Edge rules the site doesn't manage; they keep running alongside the site's rules. */
  foreignRules: number;
}

// Check an existing storage zone can become a site without touching it: not already a site, no reserved root paths, exactly one storage-backed pull zone, no edge script, and a free site name.
export async function planSiteImport(opts: {
  coreClient: CoreClient;
  storageZone: StorageZoneModel;
  name: string;
}): Promise<SiteImportPlan> {
  const { coreClient, storageZone, name } = opts;
  const zoneName = storageZone.Name ?? String(storageZone.Id);

  const existing = await classifySiteZone(storageZone);
  if (existing.kind === "current") {
    throw new UserError(
      `Storage zone "${zoneName}" is already the site "${existing.state.name}".`,
      `Run \`bunny sites link ${existing.state.name}\` to use it from this directory.`,
    );
  }
  if (existing.kind === "legacy") {
    throw new UserError(
      `Storage zone "${zoneName}" is a site from an older CLI.`,
      `Run \`bunny sites migrate ${storageZone.Id}\` instead.`,
    );
  }

  const root = await siteFiles.list(siteFiles.connect(storageZone), "");
  const reserved = root.find((entry) =>
    RESERVED_ROOT_ENTRIES.includes(entry.objectName),
  );
  if (reserved) {
    throw new UserError(
      `Storage zone "${zoneName}" already has a "${reserved.objectName}" ${reserved.isDirectory ? "directory" : "file"} at its root, which sites reserves.`,
      "Move or delete it, then re-run the import.",
    );
  }

  const linked = (await fetchPullZones(coreClient)).filter(
    (pz) => pz.StorageZoneId === storageZone.Id,
  );
  // Every other pull zone on the origin would serve `_bunny/` and `deploys/` unguarded, so the site must be the zone's only one.
  if (linked.length !== 1) {
    throw new UserError(
      linked.length === 0
        ? `No pull zone serves storage zone "${zoneName}".`
        : `Storage zone "${zoneName}" is served by ${linked.length} pull zones (${linked.map((pz) => pz.Id).join(", ")}).`,
      linked.length === 0
        ? "Attach one with `bunny storage zones update`, or start fresh with `bunny sites create <name>`."
        : "Detach all but the one the site should own, then re-run the import.",
    );
  }
  const pullZone = linked[0];
  if (pullZone?.Id == null) {
    throw new UserError(`Pull zone for "${zoneName}" has no ID.`);
  }
  const pullZoneId = pullZone.Id;

  // The site's rewrite rule and an attached script would both route requests, and sites has no way to reconcile them.
  const scriptId = await fetchMiddlewareScriptId(coreClient, pullZoneId);
  if (scriptId != null) {
    throw new UserError(
      `Pull zone ${pullZoneId} runs edge script ${scriptId}.`,
      "Detach the script from the pull zone first; sites serves deploys with edge rules instead.",
    );
  }

  const taken = (await fetchSites(coreClient)).some(
    (site) => site.state.name === name,
  );
  if (taken) {
    throw new UserError(
      `A site named "${name}" already exists.`,
      "Pass a different name: bunny sites create <name> --from-zone <zone>.",
    );
  }

  const rules = await fetchEdgeRules(coreClient, pullZoneId);
  return {
    storageZone,
    pullZone,
    rootEntries: root.length,
    foreignRules: rules.filter(
      (rule) => !rule.Description?.startsWith(SITE_RULE_PREFIX),
    ).length,
  };
}

// Mark the zone as a site: the block rules and state land now; routing and cache settings wait for the first deploy, so the existing site keeps serving.
export async function importSite(opts: {
  coreClient: CoreClient;
  plan: SiteImportPlan;
  name: string;
}): Promise<RemoteSiteState> {
  const { coreClient, plan, name } = opts;
  const state: RemoteSiteState = {
    version: STATE_VERSION,
    name,
    storageZoneId: plan.storageZone.Id as number,
    pullZoneId: plan.pullZone.Id as number,
    domain:
      plan.pullZone.Hostnames?.find(
        (h) => !h.IsSystemHostname && h.Value && !h.Value.startsWith("*."),
      )?.Value ?? undefined,
    keep: AUTO_PRUNE_KEEP,
    deploys: [],
  };
  // Storage has no create-if-absent, so recheck right before the write to narrow a concurrent import or create to the smallest window.
  if ((await classifySiteZone(plan.storageZone)).kind !== "none") {
    throw new UserError(
      `Storage zone "${plan.storageZone.Name}" became a site while this import was waiting.`,
      "Run `bunny sites list` to see it.",
    );
  }
  const blockRules = siteRules(
    { Id: state.storageZoneId, Name: plan.storageZone.Name ?? "" },
    PLACEHOLDER_DEPLOY,
  ).filter((rule) => rule.ActionType === EdgeRuleAction.BlockRequest);
  for (const rule of blockRules) {
    await upsertEdgeRule(coreClient, state.pullZoneId, rule);
  }
  await writeRemoteState(siteFiles.connect(plan.storageZone), state);
  return state;
}

/** The pull zone's system hostname (`*.b-cdn.net`), or undefined on any failure. */
export async function fetchSystemHostname(
  coreClient: CoreClient,
  pullZoneId: number,
): Promise<string | undefined> {
  try {
    const { data } = await coreClient.GET("/pullzone/{id}", {
      params: { path: { id: pullZoneId } },
    });
    return systemHostname(data?.Hostnames);
  } catch {
    return undefined;
  }
}

const PROBE_TIMEOUT_MS = 4000;
const PROPAGATION_DEADLINE_MS = 20_000;
const PROPAGATION_INTERVAL_MS = 1500;
// Config syncs bundle in ~5s buckets, so the floor must outlast one bucket or the final purge can race a lagging node.
const SETTLE_FLOOR_MS = 7500;

export const promoteVerification = {
  /** Probe the live site through the CDN; resolves to the status and the serving deploy id. */
  probe: async (
    url: string,
  ): Promise<{ status: number; deploy: string | null }> => {
    const res = await fetch(url, {
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    return {
      status: res.status,
      deploy: res.headers.get(DEPLOY_HEADER),
    };
  },
  wait: (ms: number): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, ms)),
};

// Wait until the edge serves the promoted deploy, identified by the rewrite rule's response header.
async function waitForEdgePropagation(
  host: string,
  deployId: string,
): Promise<boolean> {
  const start = Date.now();
  const deadline = start + PROPAGATION_DEADLINE_MS;
  let attempt = 0;
  let confirmed = false;
  while (Date.now() < deadline) {
    try {
      // A unique path per attempt keeps each probe out of the CDN cache (the zone ignores query strings) so a stale entry can't mask a propagated rule.
      const { deploy } = await promoteVerification.probe(
        `https://${host}/__bunny_promote/${deployId}-${attempt++}`,
      );
      if (deploy === deployId) {
        confirmed = true;
        break;
      }
    } catch {
      // Edge briefly unreachable (DNS/warmup); keep trying until the deadline.
    }
    await promoteVerification.wait(PROPAGATION_INTERVAL_MS);
  }
  // Let the rule reach every node before the follow-up purge, so re-promotes don't re-cache the outgoing deploy's files.
  const elapsed = Date.now() - start;
  if (elapsed < SETTLE_FLOOR_MS) {
    await promoteVerification.wait(SETTLE_FLOOR_MS - elapsed);
  }
  return confirmed;
}

async function ensureNotFoundSettings(
  coreClient: CoreClient,
  storageZone: StorageZoneModel,
  state: RemoteSiteState,
  deployId: string,
): Promise<void> {
  const record = state.deploys.find((d) => d.id === deployId);
  const desired = notFoundSettings(deployId, record?.notFound);
  const unchanged =
    (storageZone.Custom404FilePath ?? "") === desired.Custom404FilePath &&
    (storageZone.Rewrite404To200 ?? false) === desired.Rewrite404To200;
  if (unchanged) return;
  await coreClient.POST("/storagezone/{id}", {
    params: { path: { id: state.storageZoneId } },
    body: desired,
  });
}

export interface PromoteResult {
  confirmed: boolean;
  shadowed: ShadowedRule[];
}

export function warnAfterPromote(
  result: PromoteResult,
  deployId: string,
): void {
  for (const { name, patterns } of result.shadowed) {
    logger.warn(
      `The edge rule "${name}" routes ${patterns.join(", ")} to another origin, but the site's serve rule still matches it, so the site answers instead. Exclude it from the "${REWRITE_RULE_DESC}" rule.`,
    );
  }
  if (result.confirmed) return;
  logger.warn(
    `Couldn't confirm the edge is serving ${deployId}. Check the ${DEPLOY_HEADER} header on the live site; another storage-origin edge rule on the pull zone can keep a different deploy live.`,
  );
}

// Point production at a deploy: retarget the rewrite rule and purge; resolves to whether the edge confirmed it and which origin rules the site shadows. The rule propagates async, so purge, wait for the edge to serve it, then purge again so nothing stale survives (the header can confirm on a cached response, which is why the second purge is load-bearing).
export async function promoteDeploy(opts: {
  coreClient: CoreClient;
  state: RemoteSiteState;
  deployId: string;
}): Promise<PromoteResult> {
  const { coreClient, state, deployId } = opts;
  const purge = () =>
    coreClient.POST("/pullzone/{id}/purgeCache", {
      params: { path: { id: state.pullZoneId } },
      body: {},
    });

  const [host, storageZone] = await Promise.all([
    fetchSystemHostname(coreClient, state.pullZoneId),
    fetchStorageZone(coreClient, state.storageZoneId),
  ]);
  if (!host) {
    throw new UserError(
      "Couldn't resolve the site's hostname to publish.",
      "Re-run the command; the pull zone may still be provisioning.",
    );
  }
  // An imported zone keeps its own cache settings until it first goes live.
  if (!state.current) {
    await applySiteCacheSettings(coreClient, state.pullZoneId);
  }
  const shadowed = await ensureSiteRules({
    coreClient,
    pullZoneId: state.pullZoneId,
    storageZone,
    deployId,
  });
  await ensureNotFoundSettings(coreClient, storageZone, state, deployId);
  await purge();
  const confirmed = await waitForEdgePropagation(host, deployId);
  await purge();
  return { confirmed, shadowed };
}

// Refuse to replace version-1 state that changed since it was read. `writeRemoteState`'s own conflict merge can't cover this: it reconciles against the current format, and the file being replaced is the older one, so it would abort as unparseable rather than merge.
async function guardLegacyState(
  connection: StorageZone,
  expectedEtag: string,
): Promise<void> {
  const current = await readRawState(connection);
  if (current !== null && sha256Hex(current) === expectedEtag) return;
  throw new UserError(
    "The site's state changed while the migration was running.",
    "A deploy from an older CLI may have landed. Re-run `bunny sites migrate` to pick it up.",
  );
}

async function assertPullZoneOwnedBy(
  coreClient: CoreClient,
  pullZoneId: number,
  storageZone: StorageZoneModel,
): Promise<void> {
  const { data } = await coreClient.GET("/pullzone/{id}", {
    params: { path: { id: pullZoneId } },
  });
  if (data?.StorageZoneId === storageZone.Id) return;
  throw new UserError(
    `Pull zone ${pullZoneId} isn't the origin for storage zone "${storageZone.Name}".`,
    "The site's state file names a pull zone that has been deleted or repointed; fix it in the dashboard before migrating.",
  );
}

function routerScriptName(storageZone: StorageZoneModel): string {
  return `${storageZone.Name}-router`;
}

export interface MigrateResult {
  state: RemoteSiteState;
  detachedScriptId: number | null;
  deletedScriptId: number | null;
  scriptError?: string;
  promoted?: PromoteResult;
}
export async function migrateSite(opts: {
  coreClient: CoreClient;
  computeClient: ComputeClient;
  legacy: LegacySiteState;
  expectedEtag: string;
  storageZone: StorageZoneModel;
  connection: StorageZone;
  onStep?: (message: string) => void;
}): Promise<MigrateResult> {
  const { coreClient, computeClient, legacy, storageZone, connection } = opts;
  const step = opts.onStep ?? (() => {});
  const state = migrateLegacyState(legacy);
  const deployId = state.current ?? PLACEHOLDER_DEPLOY;

  step("Checking pull zone...");
  await assertPullZoneOwnedBy(coreClient, state.pullZoneId, storageZone);

  step("Detaching the router script...");
  const detachedScriptId = await detachMiddlewareScript(
    coreClient,
    state.pullZoneId,
  );

  step("Applying edge rules...");
  await ensureSiteRules({
    coreClient,
    pullZoneId: state.pullZoneId,
    storageZone,
    deployId,
  });
  await applySiteCacheSettings(coreClient, state.pullZoneId);

  let promoted: PromoteResult | undefined;
  if (state.current) {
    step("Publishing the current deploy...");
    promoted = await promoteDeploy({
      coreClient,
      state,
      deployId: state.current,
    });
  }

  // Committed only once every fallible remote step is done: while the file still reads as version 1, a failed run above is fully resumable.
  step("Writing site state...");
  await guardLegacyState(connection, opts.expectedEtag);
  await writeRemoteState(connection, state);

  let scriptError: string | undefined;
  let deletedScriptId: number | null = null;
  if (detachedScriptId != null) {
    step("Deleting the router script...");
    try {
      const { data: script } = await computeClient.GET("/compute/script/{id}", {
        params: { path: { id: detachedScriptId } },
      });
      if (script?.Name === routerScriptName(storageZone)) {
        await computeClient.DELETE("/compute/script/{id}", {
          params: { path: { id: detachedScriptId } },
        });
        deletedScriptId = detachedScriptId;
      }
    } catch (err) {
      scriptError = errorMessage(err);
    }
  }

  return {
    state,
    detachedScriptId,
    deletedScriptId,
    scriptError,
    promoted,
  };
}

interface TeardownResult {
  resource: "pull zone" | "storage zone";
  id: number;
  deleted: boolean;
  error?: string;
}

// Tear down a site's resources; the pull zone references the storage zone so it goes first, and each step is best-effort so a partial delete can be re-run.
export async function deleteSiteResources(opts: {
  coreClient: CoreClient;
  state: RemoteSiteState;
  keepStorage?: boolean;
  /** The storage connection; needed to tombstone the site marker with --keep-storage. */
  connection?: StorageZone;
}): Promise<TeardownResult[]> {
  const { coreClient, state } = opts;
  const results: TeardownResult[] = [];

  const attempt = async (
    resource: TeardownResult["resource"],
    id: number,
    fn: () => Promise<unknown>,
  ) => {
    try {
      await fn();
      results.push({ resource, id, deleted: true });
    } catch (err) {
      results.push({ resource, id, deleted: false, error: errorMessage(err) });
    }
  };

  await attempt("pull zone", state.pullZoneId, async () => {
    try {
      await coreClient.DELETE("/pullzone/{id}", {
        params: { path: { id: state.pullZoneId } },
      });
    } catch (err) {
      // Already gone (a re-run after a partial delete) is the goal.
      if (!(err instanceof ApiError && err.status === 404)) throw err;
    }
  });
  // The storage zone's site marker is the only way back to a pull zone that failed to delete, so keep both for the re-run.
  if (!results.every((r) => r.deleted)) return results;
  if (opts.keepStorage) {
    // The zone survives, so remove its site marker, else list/link/show rediscover a "site" whose pull zone is gone. But only once everything else deleted: the marker is what makes a re-run able to find and retry the failures.
    if (opts.connection && results.every((r) => r.deleted)) {
      try {
        await siteFiles.remove(opts.connection, REMOTE_STATE_PATH);
      } catch (err) {
        logger.warn(
          `Kept the storage zone but couldn't remove its site marker (${REMOTE_STATE_PATH}): ${errorMessage(err)}`,
        );
      }
    }
  } else {
    await attempt("storage zone", state.storageZoneId, () =>
      coreClient.DELETE("/storagezone/{id}", {
        params: { path: { id: state.storageZoneId } },
      }),
    );
  }

  return results;
}

export async function deleteDeployFiles(
  connection: StorageZone,
  deployId: string,
): Promise<void> {
  try {
    await siteFiles.remove(connection, `${deployPrefix(deployId)}/`);
  } catch (err) {
    // An absent prefix is already the goal (a fresh ID, or a re-run after a partial delete).
    if (!isNotFoundError(err)) throw err;
  }
}
