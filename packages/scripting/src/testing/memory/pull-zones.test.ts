import { describe, expect } from "bun:test";
import { ApiRejected } from "@bunny.net/effect-kit/api";
import { effectTest } from "@bunny.net/effect-kit/testing";
import { Effect, Option } from "effect";
import { PullZoneId } from "../../pullzone/domain/hostname.ts";
import {
  pullZoneNameFrom,
  storageOriginIdFrom,
} from "../../pullzone/domain/pull-zone.ts";
import { ruleScriptFrom } from "../../pullzone/domain/script-rule.ts";
import {
  SEEDED_ZONES,
  seededAccount,
  seededPullZones,
  seededZoneSettings,
} from "../account.ts";
import { IDS } from "../fake-api/seed.ts";
import { createFakeStorage } from "../fake-api/storage.ts";
import { memoryStore } from "./account.ts";
import { memoryPullZones } from "./pull-zone-hostnames.ts";
import { memoryPullZonesPort } from "./pull-zones.ts";
import { memoryScriptRepository } from "./script-repository.ts";

/**
 * What the port's contract cannot see from one port: that the in-memory
 * `PullZones` and the in-memory ports beside it are one account, and what
 * a fault and a refusal leave of the store.
 */

const SCRIPT = Option.getOrThrow(ruleScriptFrom(IDS.alpha, "alpha-standalone"));
const STORAGE = Option.getOrThrow(storageOriginIdFrom(IDS.storageZone));
const FRESH = Option.getOrThrow(pullZoneNameFrom("fresh-pull-zone"));

const world = () => {
  const store = memoryStore(
    seededAccount(),
    seededPullZones(),
    seededZoneSettings(),
  );
  return {
    store,
    memory: memoryPullZonesPort(store, createFakeStorage().state),
  };
};

describe("one store for the ports of the account", () => {
  effectTest(
    "a zone added through PullZones is a zone the hostnames port lists, under the system hostname PullZones answers",
    () =>
      Effect.gen(function* () {
        const { store, memory } = world();
        const hostnames = memoryPullZones(store).hostnames;
        yield* memory.zones.add({ name: FRESH, storageZoneId: STORAGE });
        const [zone] = yield* memory.zones.byName(FRESH, SCRIPT);
        if (zone === undefined) throw new Error("the zone was not found");
        expect(yield* hostnames.list(zone.id)).toEqual([zone.hostname]);
        // An id no zone and no hostname of the store had.
        expect(seededPullZones().has(zone.id)).toBe(false);
        expect(zone.hostname.id).not.toBe(zone.id);
      }),
  );

  effectTest(
    "the zone a script's creation makes is read by PullZones by its id and found by its name, with no storage origin and no rule",
    () =>
      Effect.gen(function* () {
        const { store, memory } = world();
        const created = yield* memoryScriptRepository(store).create({
          name: "made-here",
          kind: "standalone",
          pullZone: Option.some({ name: Option.none() }),
        });
        const [linked] = created.pullZones;
        if (linked === undefined) throw new Error("no zone was linked");
        const zone = yield* memory.zones.byId(
          PullZoneId.make(linked.id),
          SCRIPT,
        );
        expect(zone).toMatchObject({
          name: "made-here-zone",
          origin: { kind: "other" },
          hostname: { name: "made-here-zone.b-cdn.test", system: true },
          rules: [],
          otherRules: 0,
        });
        expect(
          yield* memory.zones.byName(
            Option.getOrThrow(pullZoneNameFrom("made-here-zone")),
            SCRIPT,
          ),
        ).toEqual([zone]);
      }),
  );

  effectTest(
    "a zone the store holds hostnames for and nothing else is a zone with no name: PullZoneUnread",
    () =>
      Effect.gen(function* () {
        const store = memoryStore(seededAccount(), seededPullZones());
        const memory = memoryPullZonesPort(store, createFakeStorage().state);
        expect(
          yield* Effect.flip(memory.zones.byId(SEEDED_ZONES.alpha, SCRIPT)),
        ).toMatchObject({ _tag: "PullZoneUnread", missing: "name" });
      }),
  );
});

describe("faults and refusals", () => {
  const failure = new ApiRejected({
    operation: "refused by the test",
    status: 500,
    message: "Refused by the test.",
  });

  effectTest(
    "a fault fails the call it matches with the failure chosen, as many times as it says, and leaves the store as it was",
    () =>
      Effect.gen(function* () {
        const { store, memory } = world();
        const before = { zones: store.zones, settings: store.zoneSettings };
        memory.faults.push(
          { operation: "serveFrom", failure, times: 1 },
          { operation: "putRule", failure, after: 1 },
        );
        const step = { action: "add", kind: "404", script: SCRIPT } as const;
        expect(
          yield* Effect.flip(
            memory.zones.serveFrom(SEEDED_ZONES.alpha, STORAGE),
          ),
        ).toBe(failure);
        expect({ zones: store.zones, settings: store.zoneSettings }).toEqual(
          before,
        );
        // The fault is spent: the second call does its work.
        yield* memory.zones.serveFrom(SEEDED_ZONES.alpha, STORAGE);
        yield* memory.zones.putRule(SEEDED_ZONES.alpha, step);
        expect(
          yield* Effect.flip(memory.zones.putRule(SEEDED_ZONES.alpha, step)),
        ).toBe(failure);
        expect(memory.calls).toEqual([
          "serveFrom",
          "serveFrom",
          "putRule",
          "putRule",
        ]);
        expect(
          (yield* memory.zones.byId(SEEDED_ZONES.alpha, SCRIPT)).rules,
        ).toHaveLength(1);
      }),
  );

  effectTest(
    "what the port refuses of its own leaves the store as it was: a name in use, a storage zone that is not there, a zone that is not there",
    () =>
      Effect.gen(function* () {
        const { store, memory } = world();
        const before = { zones: store.zones, settings: store.zoneSettings };
        const elsewhere = Option.getOrThrow(
          storageOriginIdFrom(IDS.storageZone + 900),
        );
        for (const refused of [
          memory.zones.add({
            name: Option.getOrThrow(pullZoneNameFrom("alpha-zone")),
            storageZoneId: STORAGE,
          }),
          memory.zones.add({ name: FRESH, storageZoneId: elsewhere }),
          memory.zones.serveFrom(SEEDED_ZONES.alpha, elsewhere),
          memory.zones.serveFrom(SEEDED_ZONES.missing, STORAGE),
          memory.zones.putRule(SEEDED_ZONES.missing, {
            action: "add",
            kind: "404",
            script: SCRIPT,
          }),
        ]) {
          expect((yield* Effect.flip(refused))._tag).toBe("ApiRejected");
        }
        expect(store.zones).toBe(before.zones);
        expect(store.zoneSettings).toBe(before.settings);
      }),
  );
});
