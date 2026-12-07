import { runContract } from "@bunny.net/effect-kit/testing";
import { Context, Effect, Option } from "effect";
import {
  SEEDED_ZONES,
  seededAccount,
  seededPullZones,
  seededZoneSettings,
} from "../../testing/account.ts";
import type { FakePullZone } from "../../testing/fake-api/seed.ts";
import { IDS } from "../../testing/fake-api/seed.ts";
import { createFakeStorage } from "../../testing/fake-api/storage.ts";
import { memoryStore } from "../../testing/memory/account.ts";
import { memoryPullZonesPort } from "../../testing/memory/pull-zones.ts";
import { MOUNTS, scriptingOverFake } from "../../testing/over-fake.ts";
import { pullZoneNameFrom, storageOriginIdFrom } from "../domain/pull-zone.ts";
import { ruleScriptFrom, type StatedRule } from "../domain/script-rule.ts";
import {
  type PullZonesSubject,
  pullZonesContract,
} from "./pull-zones.contract.ts";
import { PullZones } from "./pull-zones.ts";

/**
 * `PullZones` in memory and on its adapter. The adapter speaks to the
 * account's API, so it runs over the fake API on its two mounts; the
 * in-memory port runs over the store the in-memory hostnames port reads,
 * seeded as the fake is, and over the fake storage host's store for the
 * storage zones a pull zone can be pointed at. Both start from the seeded
 * account's zones and its one storage zone.
 */

const ZONE = SEEDED_ZONES.alpha;

/** The seeded zone as the port is to answer it, and what else a case is handed that is the same on every run. */
const world = (): Omit<
  PullZonesSubject,
  | "zones"
  | "withoutSystemHostname"
  | "plantOtherRule"
  | "plantUnreadableRule"
  | "markRulesReadOnly"
> => {
  const hostname = (seededPullZones().get(ZONE) ?? []).find(
    (one) => one.system,
  );
  if (hostname === undefined) throw new Error("the seed holds no such zone");
  return {
    existing: {
      id: ZONE,
      name: Option.getOrThrow(pullZoneNameFrom("alpha-zone")),
      hostname,
    },
    missing: SEEDED_ZONES.missing,
    storageZone: Option.getOrThrow(storageOriginIdFrom(IDS.storageZone)),
    missingStorageZone: Option.getOrThrow(
      storageOriginIdFrom(IDS.storageZone + 900),
    ),
    script: Option.getOrThrow(ruleScriptFrom(IDS.alpha, "alpha-standalone")),
    otherScript: Option.getOrThrow(ruleScriptFrom(IDS.beta, "beta-middleware")),
  };
};

/** A rule that is not ours in kind, and one that is and has no UUID for its `Guid`. Invented. */
const OTHER_RULE = {
  Guid: "00000000-0000-4000-8000-0000000000aa",
  ActionType: 15,
  Triggers: [{ Type: 0, PatternMatches: ["/static/*"] }],
  Enabled: true,
} as const satisfies StatedRule;

const UNREADABLE_RULE = {
  Guid: "not-a-uuid",
  ActionType: 21,
  ActionParameter1: String(IDS.alpha),
  ActionParameter2: "alpha-standalone",
  Triggers: [{ Type: 8, PatternMatches: ["404"] }],
  Enabled: true,
} as const satisfies StatedRule;

runContract(pullZonesContract, {
  "in memory": Effect.sync((): PullZonesSubject => {
    const store = memoryStore(
      seededAccount(),
      seededPullZones(),
      seededZoneSettings(),
    );
    const memory = memoryPullZonesPort(store, createFakeStorage().state);
    /** Replaces what the seeded zone states by a changed copy: the store's values are read-only. */
    const rules = (change: (held: ReadonlyArray<StatedRule>) => StatedRule[]) =>
      Effect.sync(() => {
        const settings = store.zoneSettings.get(ZONE);
        if (settings === undefined) throw new Error("the seed holds no zone");
        store.zoneSettings = new Map(store.zoneSettings).set(ZONE, {
          ...settings,
          rules: change(settings.rules),
        });
      });
    return {
      zones: memory.zones,
      ...world(),
      withoutSystemHostname: Effect.sync(() => {
        store.zones = new Map(store.zones).set(
          ZONE,
          (store.zones.get(ZONE) ?? []).filter((one) => !one.system),
        );
      }),
      plantOtherRule: rules((held) => [...held, OTHER_RULE]),
      plantUnreadableRule: rules((held) => [...held, UNREADABLE_RULE]),
      markRulesReadOnly: rules((held) =>
        held.map((rule) => ({ ...rule, ReadOnly: true })),
      ),
    };
  }),
  ...Object.fromEntries(
    MOUNTS.map((mount) => [
      `the core API, ${mount}`,
      Effect.map(
        scriptingOverFake(mount),
        ({ fake, services }): PullZonesSubject => {
          /** The seeded zone as the fake API holds it. */
          const seeded = (): FakePullZone => {
            const zone = fake.state.pullZones.get(ZONE);
            if (zone === undefined) throw new Error("the seed holds no zone");
            return zone;
          };
          return {
            zones: Context.get(services, PullZones),
            ...world(),
            withoutSystemHostname: Effect.sync(() => {
              const zone = seeded();
              zone.Hostnames = zone.Hostnames.filter(
                (one) => !one.IsSystemHostname,
              );
            }),
            plantOtherRule: Effect.sync(() => {
              const zone = seeded();
              zone.EdgeRules = [...(zone.EdgeRules ?? []), OTHER_RULE];
            }),
            plantUnreadableRule: Effect.sync(() => {
              const zone = seeded();
              zone.EdgeRules = [...(zone.EdgeRules ?? []), UNREADABLE_RULE];
            }),
            markRulesReadOnly: Effect.sync(() => {
              const zone = seeded();
              zone.EdgeRules = (zone.EdgeRules ?? []).map((rule) => ({
                ...rule,
                ReadOnly: true,
              }));
            }),
          };
        },
      ),
    ]),
  ),
});
