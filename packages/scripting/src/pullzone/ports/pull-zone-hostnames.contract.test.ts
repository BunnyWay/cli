import { runContract } from "@bunny.net/effect-kit/testing";
import { Context, Effect } from "effect";
import { SEEDED_ZONES, seededPullZones } from "../../testing/account.ts";
import { memoryPullZoneHostnames } from "../../testing/memory/pull-zone-hostnames.ts";
import { MOUNTS, scriptingOverFake } from "../../testing/over-fake.ts";
import {
  type PullZoneHostnamesSubject,
  pullZoneHostnamesContract,
} from "./pull-zone-hostnames.contract.ts";
import { PullZoneHostnames } from "./pull-zone-hostnames.ts";

const world = (): Omit<PullZoneHostnamesSubject, "hostnames"> => ({
  zone: {
    id: SEEDED_ZONES.alpha,
    stored: seededPullZones().get(SEEDED_ZONES.alpha) ?? [],
  },
  missing: SEEDED_ZONES.missing,
});

runContract(pullZoneHostnamesContract, {
  "in memory": Effect.sync(
    (): PullZoneHostnamesSubject => ({
      hostnames: memoryPullZoneHostnames(seededPullZones()),
      ...world(),
    }),
  ),
  ...Object.fromEntries(
    MOUNTS.map((mount) => [
      `the core API, ${mount}`,
      Effect.map(
        scriptingOverFake(mount),
        ({ services }): PullZoneHostnamesSubject => ({
          hostnames: Context.get(services, PullZoneHostnames),
          ...world(),
        }),
      ),
    ]),
  ),
});
