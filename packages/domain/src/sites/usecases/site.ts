/**
 * Reading, listing, creating and deleting sites, through the `Api` and
 * `Files` ports. Beside it: deploying (`deploy.ts`), the deploys a site
 * keeps (`deployments.ts`), custom domains (`domains.ts`), builds and CI
 * (`builds.ts`), and the state file every one starts from (`state.ts`).
 *
 * A site reuses the storage zone object rather than repeating it: creating
 * one is `Storage.createStorageZone` (the zone, the pull zone serving it,
 * a custom domain) followed by what makes it a site. Reading one starts
 * from `Storage.readStorageZone`, whose connection opens the zone's files.
 *
 * Changes take several calls, each only if the one before worked. A failure
 * part-way is `Incomplete`, saying what exists and what's live.
 */
import { type ApiFailure, CommandInputError, Files, read, run, type ZoneAddress } from "@bunny.net/catalogue";
import { Effect, Option, Random, Schedule } from "effect";
import type { SitesCreateInput, SitesDeleteInput } from "../../generated/inputs.ts";
import { Incomplete, isNotFound, stoppedAt } from "../../kernel/errors.ts";
import { idFrom, StorageZoneId } from "../../kernel/ids.ts";
import * as Storage from "../../storage/index.ts";
import {
  CACHE_SETTINGS,
  PLACEHOLDER_DEPLOY,
  STATE_PATH,
  STATE_VERSION,
  type StateWire,
  servesStorage,
  siteFromResources,
  siteRules,
  summaryFromResources,
  systemHostname,
} from "../mapping.ts";
import { type SiteDeleted, SUFFIX_ALPHABET, SUFFIX_LENGTH, siteRegion, zoneName } from "../model/site.ts";
import { facts, readParts, stateOf, writeState } from "./state.ts";

const READ_CONCURRENCY = 8;

export const readSite = (id: StorageZoneId) =>
  Effect.flatMap(readParts(id), ({ zone, state, pullZone }) => siteFromResources(facts(zone), pullZone, state));

/** A listing's rows, whether it answered with an array or a page. */
const rows = <A>(value: ReadonlyArray<A> | { readonly Items?: ReadonlyArray<A> | null | undefined }) =>
  Array.isArray(value)
    ? (value as ReadonlyArray<A>)
    : ((value as { readonly Items?: ReadonlyArray<A> | null }).Items ?? []);

/**
 * Every site: each pull zone with a storage zone behind it, whose zone's
 * state file names that pull zone back (another pull zone on the same
 * storage isn't the site). A zone that can't be read is left out.
 */
export const listSites = Effect.gen(function* () {
  const [pullZones, zones] = yield* Effect.all(
    [
      Effect.map(read("pullzones.list", { params: { perPage: 1000 } }), rows),
      Effect.map(read("storage.zones.list", { params: { perPage: 1000 } }), rows),
    ],
    { concurrency: 2 },
  );
  const byId = new Map(zones.map((zone) => [zone.Id, zone]));
  const found = yield* Effect.forEach(
    pullZones.filter(servesStorage),
    (pullZone) =>
      Effect.gen(function* () {
        const zoneId = Option.getOrThrow(idFrom(StorageZoneId, pullZone.StorageZoneId));
        const listed = byId.get(zoneId);
        const where: ZoneAddress = listed?.Password
          ? {
              hostname: listed.StorageHostname ?? "storage.bunnycdn.com",
              zone: listed.Name ?? "",
              password: listed.Password,
            }
          : Storage.zoneAddress(yield* Storage.readStorageZone(zoneId));
        const state = yield* stateOf(zoneId, where);
        if (Option.isNone(state) || state.value.pullZoneId !== pullZone.Id) return [];
        return [yield* summaryFromResources(zoneId, pullZone, state.value)];
      }).pipe(Effect.orElseSucceed(() => [])),
    { concurrency: READ_CONCURRENCY },
  );

  return found.flat().sort((a, b) => a.name.localeCompare(b.name));
});

/** Sites to pick from when the id is left out. */
export const siteChoices = Effect.map(listSites, (sites) =>
  sites.map((site) => ({ title: `${site.name} (${site.id})`, value: site.id })),
);

const suffix = Effect.gen(function* () {
  let out = "";
  for (let i = 0; i < SUFFIX_LENGTH; i++)
    out += SUFFIX_ALPHABET[Math.floor((yield* Random.next) * SUFFIX_ALPHABET.length)];
  return out;
});

/** A fresh zone's password takes a few seconds to work: retry a refused write briefly. */
const whileRefused = {
  schedule: Schedule.spaced("2 seconds"),
  times: 5,
  while: (error: ApiFailure) => error._tag === "ApiRejected" && error.status === 401,
};

export const createSite = (request: SitesCreateInput) =>
  Effect.gen(function* () {
    const taken = (yield* listSites).find((site) => site.name === request.name);
    if (taken) {
      return yield* new CommandInputError({ message: `A site named "${request.name}" already exists (${taken.id})` });
    }
    const name = zoneName(request.name, yield* suffix);
    const created = yield* Storage.createStorageZone({
      name,
      region: siteRegion(request.region),
      tier: request.tier,
      pullZone: true,
      ...(request.domain ? { domain: request.domain } : {}),
    });
    const served = created.pullZones[0];
    const done: Record<string, unknown> = {
      storageZone: { id: created.id, name: created.name },
      pullZone: served ? { id: served.id, name: served.name } : null,
      ...(request.domain ? { domain: request.domain } : {}),
    };
    const stop = (step: string) => stoppedAt(step, done);
    if (!served)
      return yield* new Incomplete({ step: "Creating the pull zone", reason: "none was made", completed: done });

    const pullZone = yield* read("pullzones.get", { params: { id: served.id } }).pipe(
      Effect.mapError(stop("Reading the new pull zone")),
    );
    // Rules and cache settings before anything else: a pull zone without them serves the raw storage zone.
    yield* run("pullzones.update", { params: { id: served.id }, body: CACHE_SETTINGS }).pipe(
      Effect.mapError(stop("Setting the pull zone's caching")),
    );
    for (const rule of siteRules(created, PLACEHOLDER_DEPLOY, pullZone)) {
      yield* run("pullzones.edge-rules.upsert", { params: { pullZoneId: served.id }, body: rule }).pipe(
        Effect.mapError(stop(`Adding the edge rule "${rule.Description}"`)),
      );
    }
    const host = systemHostname(pullZone);
    if (host) {
      // HTTPS on <name>.b-cdn.net already has a certificate, so this only redirects plain HTTP. Nice to have.
      yield* run("pullzones.hostnames.force-ssl", {
        params: { id: served.id },
        body: { Hostname: host, ForceSSL: true },
      }).pipe(Effect.ignore);
    }
    // The create answer may leave out the password the state file needs, so read the zone again.
    const zone = yield* Storage.readStorageZone(created.id).pipe(Effect.mapError(stop("Reading the new storage zone")));
    const state: StateWire = {
      version: STATE_VERSION,
      name: request.name,
      storageZoneId: zone.id,
      pullZoneId: served.id,
      ...(request.domain ? { domain: request.domain } : {}),
      keep: 0,
      deploys: [],
    };
    yield* writeState(Storage.zoneAddress(zone), state).pipe(
      Effect.retry(whileRefused),
      Effect.mapError(stop(`Writing ${STATE_PATH}`)),
    );

    return yield* siteFromResources(facts(zone), pullZone, state);
  });

// Deleting a site ---------------------------------------------------------------

/**
 * Delete a site: its pull zone first, then its storage zone with every
 * deploy, or with `keepStorage` only the zone's state file, so it stops
 * being a site. Already gone counts as deleted, so a re-run finishes. While
 * the pull zone can't go, the storage zone stays: its state file is how a
 * re-run finds the site.
 */
export const deleteSite = (id: StorageZoneId, input: SitesDeleteInput) =>
  Effect.gen(function* () {
    const parts = yield* readParts(id);
    const { pullZoneId, state } = parts;
    yield* run("pullzones.delete", { params: { id: pullZoneId } }).pipe(Effect.catchIf(isNotFound, () => Effect.void));
    const stopped = (step: string) => stoppedAt(step, { pullZone: `${pullZoneId} deleted` });
    if (input.keepStorage) {
      yield* Files.use((files) => files.remove(Storage.zoneAddress(parts.zone), STATE_PATH)).pipe(
        Effect.mapError(stopped(`Removing ${STATE_PATH} from the storage zone`)),
      );
    } else {
      yield* run("storage.zones.delete", { params: { id } }).pipe(
        Effect.catchIf(isNotFound, () => Effect.void),
        Effect.mapError(stopped(`Deleting storage zone ${id}`)),
      );
    }
    const deleted: SiteDeleted = {
      id,
      name: state.name,
      pullZone: pullZoneId,
      storageZone: input.keepStorage ? "kept" : "deleted",
    };
    return deleted;
  });
