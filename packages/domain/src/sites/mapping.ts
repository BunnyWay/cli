/**
 * From the API's resources (and the site's state file) to a site: the
 * anti-corruption layer. Every wire shape the site touches is here:
 *
 * - `_bunny/site.json`: the state file, version 2, as the real CLI writes it.
 *   Version 1 (sites served by a router script) isn't read: the real CLI's
 *   `sites migrate` moves it on.
 * - The pull zone's edge rules: found again by their descriptions, so the
 *   descriptions are frozen (they're the real CLI's too).
 * - The pull zone's and storage zone's settings a site sets.
 * - The live API reports "no storage origin" as 0 or -1, not null.
 */
import type { PullZoneModel } from "@bunny.net/api-client-effect-v4-core";
import { Effect, Schema } from "effect";
import { decodeObject, InvalidObject } from "../kernel/errors.ts";
import { type Deploy, type NotFound, Site, SiteSummary, type SiteTier } from "./model/site.ts";

const OBJECT = "Site";

// The state file ------------------------------------------------------------

export const STATE_PATH = "_bunny/site.json";
export const STATE_VERSION = 2;
export const DEPLOYS_DIR = "deploys";
/** The rewrite rule's target before the first deploy: nothing lives there, so a new site answers 404. */
export const PLACEHOLDER_DEPLOY = "_placeholder";

const DeployRecord = Schema.Struct({
  id: Schema.String,
  createdAt: Schema.String,
  notFound: Schema.optionalKey(Schema.Literals(["spa", "404"])),
  source: Schema.Literals(["git", "content", "custom"]),
  gitSha: Schema.optionalKey(Schema.String),
  dirty: Schema.optionalKey(Schema.Boolean),
  contentHash: Schema.String,
  files: Schema.Int,
  bytes: Schema.Int,
});
export type DeployRecord = typeof DeployRecord.Type;

export const StateWire = Schema.Struct({
  version: Schema.Literal(STATE_VERSION),
  name: Schema.String,
  storageZoneId: Schema.Int,
  pullZoneId: Schema.Int,
  domain: Schema.optionalKey(Schema.String),
  current: Schema.optionalKey(Schema.String),
  previous: Schema.optionalKey(Schema.String),
  keep: Schema.optionalKey(Schema.Union([Schema.Int, Schema.Literal("all")])),
  deploys: Schema.Array(DeployRecord),
});
export type StateWire = typeof StateWire.Type;

/** The state file's bytes, read back; a zone with a file that isn't version-2 state doesn't fit the model. */
export const stateFromBytes = (id: number, bytes: Uint8Array) =>
  Effect.try({
    try: () => JSON.parse(new TextDecoder().decode(bytes)) as unknown,
    catch: () => new InvalidObject({ object: OBJECT, id, issue: `${STATE_PATH} isn't JSON` }),
  }).pipe(
    Effect.flatMap((raw) =>
      (raw as { readonly version?: unknown } | null)?.version === 1
        ? Effect.fail(
            new InvalidObject({
              object: OBJECT,
              id,
              issue: `${STATE_PATH} is version 1, from an older CLI: run \`bunny sites migrate\` with it first`,
            }),
          )
        : decodeObject(StateWire, OBJECT, id)(raw),
    ),
  );

export const stateBytes = (state: StateWire) => new TextEncoder().encode(`${JSON.stringify(state, null, 2)}\n`);

export const deployPrefix = (deployId: string) => `${DEPLOYS_DIR}/${deployId}`;

// The resources -------------------------------------------------------------

/** The parts of a pull zone a site reads, as `pullzones.get` and `pullzones.list` answer. */
export type PullZoneWire = Pick<PullZoneModel, "Id" | "Name" | "StorageZoneId" | "Hostnames" | "EdgeRules">;

/** A pull zone with a storage zone behind it. */
export const servesStorage = (zone: PullZoneWire) => (zone.StorageZoneId ?? 0) > 0;

export const systemHostname = (zone: PullZoneWire) =>
  zone.Hostnames?.find((host) => host.IsSystemHostname === true)?.Value ?? undefined;

const urlOf = (state: StateWire, zone: PullZoneWire) => {
  const host = state.domain ?? systemHostname(zone);
  return host ? `https://${host}` : null;
};

const deployOf = (record: DeployRecord): Deploy => ({
  id: record.id,
  source: record.source,
  createdAt: record.createdAt,
  files: record.files,
  bytes: record.bytes,
  notFound: record.notFound ?? null,
});

const newestFirst = (deploys: ReadonlyArray<DeployRecord>) =>
  [...deploys].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

/** The storage zone as the storage business object already read it. */
export interface ZoneFacts {
  readonly id: number;
  readonly name: string;
  readonly region: string;
  readonly tier: SiteTier;
}

export const siteFromResources = (zone: ZoneFacts, pullZone: PullZoneWire, state: StateWire) => {
  const encoded: typeof Site.Encoded = {
    id: zone.id,
    name: state.name,
    url: urlOf(state, pullZone),
    domain: state.domain ?? null,
    storageZone: zone,
    pullZone: { id: pullZone.Id ?? state.pullZoneId, name: pullZone.Name ?? "" },
    hostnames: (pullZone.Hostnames ?? []).flatMap((host) =>
      host.Value
        ? [{ hostname: host.Value, system: host.IsSystemHostname === true, certificate: host.HasCertificate === true }]
        : [],
    ),
    live: state.current ?? null,
    previous: state.previous ?? null,
    deploys: newestFirst(state.deploys).map(deployOf),
  };

  return decodeObject(Site, OBJECT, zone.id)(encoded);
};

export const summaryFromResources = (zoneId: number, pullZone: PullZoneWire, state: StateWire) =>
  decodeObject(
    SiteSummary,
    OBJECT,
    zoneId,
  )({
    id: zoneId,
    name: state.name,
    url: urlOf(state, pullZone),
    live: state.current ?? null,
    deploys: state.deploys.length,
  });

// What a site sets on its resources ---------------------------------------------

/** The edge caches everything for 30 days (purged on each deploy); browsers revalidate, except assets (below). */
export const CACHE_SETTINGS = { CacheControlMaxAgeOverride: 2_592_000, CacheControlPublicMaxAgeOverride: 0 };

const DEPLOYS_PATTERN = `*/${DEPLOYS_DIR}/*`;
const ASSET_GROUPS = [
  ["css", "js", "mjs", "woff2", "svg"],
  ["png", "jpg", "jpeg", "webp", "ico"],
  ["wasm", "onnx", "woff", "ttf", "otf"],
];

export const RULES = {
  gate: "bunny sites: block direct deploy access",
  state: "bunny sites: block site state access",
  assets: "bunny sites: browser-cache static assets",
  rewrite: "bunny sites: serve the published deploy",
} as const;

const urlTrigger = (patterns: ReadonlyArray<string>, matching: "MatchAny" | "MatchNone") => ({
  Type: "Url",
  PatternMatches: patterns,
  PatternMatchingType: matching,
});

/**
 * The edge rules that make a pull zone a site, as `pullzones.edge-rules.upsert`
 * bodies. Each keeps the `Guid` of the rule with its description, so a
 * re-run updates in place. The rewrite rule comes last: a failure before it
 * never switches routing early.
 */
export const siteRules = (
  zone: { readonly id: number; readonly name: string },
  deployId: string,
  pullZone: PullZoneWire,
) => {
  const guids = new Map((pullZone.EdgeRules ?? []).map((rule) => [rule.Description ?? "", rule.Guid ?? undefined]));
  const withGuid = (rule: Record<string, unknown> & { readonly Description: string }) => {
    const guid = guids.get(rule.Description);
    return guid ? { Guid: guid, ...rule } : rule;
  };

  return [
    { Description: RULES.gate, ActionType: "BlockRequest", Triggers: [urlTrigger([DEPLOYS_PATTERN], "MatchAny")] },
    { Description: RULES.state, ActionType: "BlockRequest", Triggers: [urlTrigger(["*/_bunny/*"], "MatchAny")] },
    ...ASSET_GROUPS.map((extensions, index) => ({
      Description: `${RULES.assets} (${index + 1})`,
      ActionType: "OverrideBrowserCacheTime",
      ActionParameter1: "86400",
      Triggers: [{ Type: "UrlExtension", PatternMatches: extensions, PatternMatchingType: "MatchAny" }],
    })),
    {
      Description: RULES.rewrite,
      ActionType: "OriginStorage",
      ActionParameter1: String(zone.id),
      ActionParameter2: zone.name,
      ActionParameter3: `/${deployPrefix(deployId)}/`,
      ExtraActions: [{ ActionType: "SetResponseHeader", ActionParameter1: DEPLOY_HEADER, ActionParameter2: deployId }],
      Triggers: [urlTrigger([DEPLOYS_PATTERN], "MatchNone")],
    },
  ].map((rule) => withGuid({ Enabled: true, TriggerMatchingType: "MatchAny", ...rule }));
};

// What the edge answers with -------------------------------------------------

/** The header the rewrite rule adds to every answer: the deploy that served it. */
export const DEPLOY_HEADER = "X-Bunny-Deploy";

/** The deploy an edge answer came from: its `X-Bunny-Deploy`, or null without one. */
export const servedDeploy = (headers: Readonly<Record<string, string>>) => headers[DEPLOY_HEADER.toLowerCase()] ?? null;

/**
 * Where to ask the edge which deploy it serves: a path no deploy has, new on
 * every try (the zone ignores query strings), so no cached answer can stand in
 * for the rule's. The real CLI's path, numbered from 0.
 */
export const promoteProbeUrl = (host: string, deployId: string, attempt: number) =>
  `https://${host}/__bunny_promote/${deployId}-${attempt}`;

/** The storage zone's not-found settings for a deploy. The API ignores null: only an empty path clears it. */
export const notFoundSettings = (deployId: string, mode: NotFound | null) =>
  mode === "spa"
    ? { Custom404FilePath: `/${deployPrefix(deployId)}/index.html`, Rewrite404To200: true }
    : mode === "404"
      ? { Custom404FilePath: `/${deployPrefix(deployId)}/404.html`, Rewrite404To200: false }
      : { Custom404FilePath: "", Rewrite404To200: false };
