/**
 * `sites deploy`: upload a directory as a deploy and make it live, reading
 * `Git` (the commit as its id) and `Probe` (the edge serving it). Making a
 * deploy live (`goLive`) is also all `sites deployments publish` does.
 */
import { CommandInputError, Files, run } from "@bunny.net/catalogue";
import { DateTime, Effect, Option, Ref, Schedule, Schema } from "effect";
import type { SitesDeployInput } from "../../generated/inputs.ts";
import { stoppedAt } from "../../kernel/errors.ts";
import type { StorageZoneId } from "../../kernel/ids.ts";
import { Git, hashFile, localPath, Planning, Probe, sha256, uploadBody, Workspace } from "../../kernel/ports/index.ts";
import { waitFor } from "../../kernel/wait.ts";
import * as Storage from "../../storage/index.ts";
import {
  CACHE_SETTINGS,
  DEPLOY_HEADER,
  deployPrefix,
  notFoundSettings,
  promoteProbeUrl,
  type StateWire,
  servedDeploy,
  siteFromResources,
  siteRules,
  systemHostname,
} from "../mapping.ts";
import {
  contentHashInput,
  DeployResult,
  deployIdentity,
  deployTarget,
  EDGE_WAIT,
  notFoundMode,
  promoted,
  ships,
} from "../model/deploy.ts";
import type { NotFound } from "../model/site.ts";
import { runBuild } from "./builds.ts";
import { facts, type Parts, readParts, writeState } from "./state.ts";

const UPLOAD_CONCURRENCY = 8;

const uploadRetry = { schedule: Schedule.exponential("250 millis"), times: 2 };

/**
 * Wait until the edge serves `deployId`: probe the site's own hostname (the
 * custom domain may not point here yet) until the rewrite rule's header names
 * it. Not seeing it isn't a failure: the deploy is live as far as bunny.net
 * is concerned, so the result says `unconfirmed`, as the real CLI warns.
 */
const waitForEdge = (host: string | undefined, deployId: string) =>
  Effect.gen(function* () {
    if (!host) return "unconfirmed" as const;
    const probe = yield* Probe;
    const served = yield* waitFor({
      what: `the edge to serve deploy ${deployId}`,
      // An edge that doesn't answer yet (DNS, warm-up) is "not yet", like one serving the old deploy.
      poll: (attempt) =>
        probe.get(promoteProbeUrl(host, deployId, attempt - 1)).pipe(
          Effect.map((answer) => servedDeploy(answer.headers)),
          Effect.orElseSucceed(() => undefined),
        ),
      until: (deploy) => deploy === deployId,
      describe: (deploy) =>
        deploy === undefined ? "no answer" : deploy === null ? `no ${DEPLOY_HEADER} header` : `deploy ${deploy}`,
      ...EDGE_WAIT,
    }).pipe(Effect.catchTag("WaitTimedOut", () => Effect.succeed(undefined)));

    return served === undefined ? ("unconfirmed" as const) : ("serving" as const);
  });

/**
 * Make a deploy that's already uploaded and recorded the live one: point the
 * edge rules at it, set what a missing path gets, purge, record it as live,
 * then (unless told not to wait) wait until the edge serves it and purge
 * again, so nothing a lagging node cached from the old deploy survives. What
 * `sites deploy` ends with, and all `sites deployments publish` does.
 */
export const goLive = (
  parts: Parts,
  state: StateWire,
  deployId: string,
  notFound: NotFound | null,
  wait: boolean,
  done: Record<string, unknown> = {},
) =>
  Effect.gen(function* () {
    const { zone, pullZone, pullZoneId } = parts;
    const where = Storage.zoneAddress(zone);
    const live = state.current ?? null;
    const purge = run("pullzones.purge", { params: { id: pullZoneId }, body: {} });
    const promote = Effect.gen(function* () {
      // A first deploy also takes the site's cache settings (an imported zone keeps its own until then).
      if (!state.current) yield* run("pullzones.update", { params: { id: pullZoneId }, body: CACHE_SETTINGS });
      for (const rule of siteRules(zone, deployId, pullZone)) {
        yield* run("pullzones.edge-rules.upsert", { params: { pullZoneId }, body: rule });
      }
      yield* run("storage.zones.update", { params: { id: zone.id }, body: notFoundSettings(deployId, notFound) });
      yield* purge;
    });
    yield* promote.pipe(Effect.mapError(stoppedAt(`Making deploy ${deployId} live`, { ...done, live })));
    const next = promoted(live, state.previous ?? null, deployId);
    const { previous: _, ...rest } = state;
    const final: StateWire = {
      ...rest,
      current: next.live,
      ...(next.previous !== null ? { previous: next.previous } : {}),
    };
    // Recorded as live before waiting: the rules already route to it, whatever the edge says yet.
    yield* writeState(where, final).pipe(
      Effect.mapError(stoppedAt(`Recording deploy ${deployId} as live`, { live: deployId, onEdge: true })),
    );

    const edge = wait ? yield* waitForEdge(systemHostname(pullZone), deployId) : ("not-checked" as const);
    if (wait) {
      yield* purge.pipe(
        Effect.mapError(
          stoppedAt("Purging the cache after the edge took the deploy", { live: deployId, recorded: true }),
        ),
      );
    }

    return { final, edge };
  });

/**
 * Upload a directory as a deploy and make it live:
 *
 * 1. Hash every file. The deploy's id is the commit's short sha when the
 *    directory is in a clean git repository, else a hash of the paths and
 *    hashes (both the real CLI's, so either recognises a deploy), unless one
 *    is given.
 * 2. Upload to `deploys/<id>/`, unless those exact bytes are already there.
 * 3. Record the deploy in the state file.
 * 4. Point the edge rules at it, set what a missing path gets, and purge.
 * 5. Record it as live.
 * 6. Unless told not to wait: wait until the edge serves it, then purge
 *    again, so nothing a lagging node cached from the old deploy survives.
 */
export const deploySite = (id: StorageZoneId, request: SitesDeployInput) =>
  Effect.gen(function* () {
    const building = request.build || request.buildCommand !== undefined;
    const nothing = new CommandInputError({
      message: `Nothing to deploy: ${request.dir.path} is empty or doesn't exist (dotfiles and node_modules stay behind)`,
    });
    // Without a build, an empty directory fails before anything is read.
    if (!building && !request.dir.files.some((file) => ships(file.path))) return yield* nothing;
    const parts = yield* readParts(id);
    const { zone, state, pullZone } = parts;
    const where = Storage.zoneAddress(zone);
    // A build writes the directory after the CLI listed it, so it's listed again, through the workspace.
    const built = building ? yield* runBuild(request.buildCommand) : undefined;
    const given = built ? yield* Workspace.use((workspace) => workspace.files(request.dir.path)) : request.dir;
    const link = (given.links ?? []).find(ships);
    if (link !== undefined) {
      return yield* new CommandInputError({
        message: `${request.dir.path}/${link} is a symbolic link: replace it with a copy of what it points at, or move it out`,
      });
    }
    const shipped = given.files.filter((file) => ships(file.path));
    // A dry run planned the build, so its output may not be there: the plan goes on without it.
    if (shipped.length === 0 && (yield* Planning) === undefined) return yield* nothing;
    const notFound = notFoundMode(
      shipped.map((file) => file.path),
      request.spa,
    );
    if (notFound !== null && typeof notFound === "object")
      return yield* new CommandInputError({ message: notFound.problem });

    // Each file hashed as it's read (the deploy's id comes from them), never held: the upload reads it again.
    const hashed = yield* Effect.forEach(
      shipped,
      (file) => {
        const from = localPath(request.dir.path, file.path);
        return Effect.map(hashFile(from), (hash) => ({ ...file, from, sha256: hash }));
      },
      { concurrency: UPLOAD_CONCURRENCY },
    );
    const contentHash = (yield* sha256(contentHashInput(hashed))).slice(0, 12);
    const repository = yield* (yield* Git).repository(request.dir.path);
    const identity = deployIdentity(contentHash, request.deployId, Option.getOrUndefined(repository));
    const live = state.current ?? null;
    const target = deployTarget(state.deploys, identity, contentHash, live, state.previous ?? null);
    if ("problem" in target) return yield* new CommandInputError({ message: target.problem });
    const deployId = target.id;
    const already = target.reuse ? state.deploys.find((deploy) => deploy.id === deployId) : undefined;

    const uploaded = yield* Ref.make(0);
    if (!already) {
      const files = yield* Files;
      yield* Effect.forEach(
        hashed,
        (file) =>
          // Read when its turn comes (and again on a retry), so at most UPLOAD_CONCURRENCY files are in flight.
          Effect.flatMap(uploadBody(file.from, file.size), (body) =>
            files.put(where, `${deployPrefix(deployId)}/${file.path}`, body, file.sha256),
          ).pipe(Effect.retry(uploadRetry), Effect.andThen(Ref.update(uploaded, (n) => n + 1))),
        { concurrency: UPLOAD_CONCURRENCY, discard: true },
      ).pipe(
        Effect.catch((error) =>
          Effect.flatMap(Ref.get(uploaded), (count) =>
            Effect.fail(
              stoppedAt(`Uploading deploy ${deployId}`, { uploaded: `${count} of ${hashed.length} files`, live })(
                error,
              ),
            ),
          ),
        ),
      );
    }

    const record = already ?? {
      id: deployId,
      createdAt: DateTime.formatIso(yield* DateTime.now),
      ...(notFound ? { notFound } : {}),
      source: identity.source,
      ...(identity.gitSha !== undefined ? { gitSha: identity.gitSha } : {}),
      ...(identity.dirty !== undefined ? { dirty: identity.dirty } : {}),
      contentHash,
      files: hashed.length,
      bytes: hashed.reduce((sum, file) => sum + file.size, 0),
    };
    // A rebuild at the same commit replaces that deploy's record, as its files were.
    const recorded: StateWire = already
      ? state
      : { ...state, deploys: [record, ...state.deploys.filter((deploy) => deploy.id !== deployId)] };
    yield* writeState(where, recorded).pipe(
      Effect.mapError(stoppedAt(`Recording deploy ${deployId}`, { uploaded: deployId, live })),
    );

    const { final, edge } = yield* goLive(parts, recorded, deployId, record.notFound ?? null, request.wait, {
      uploaded: deployId,
      recorded: true,
    });
    const next = { previous: final.previous ?? null };
    const site = yield* siteFromResources(facts(zone), pullZone, final);
    const result: typeof DeployResult.Encoded = {
      site: { id: site.id, name: site.name },
      deploy: {
        id: record.id,
        source: record.source,
        createdAt: record.createdAt,
        files: record.files,
        bytes: record.bytes,
        notFound: record.notFound ?? null,
      },
      uploaded: yield* Ref.get(uploaded),
      url: site.url,
      previous: next.previous,
      edge,
      ...(built ? { build: built } : {}),
    };

    return yield* Schema.decodeUnknownEffect(DeployResult)(result).pipe(Effect.orDie);
  });
