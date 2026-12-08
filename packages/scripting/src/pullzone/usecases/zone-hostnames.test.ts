import { describe, expect } from "bun:test";
import { ApiRejected } from "@bunny.net/effect-kit/api";
import { effectTest } from "@bunny.net/effect-kit/testing";
import { Effect, Layer } from "effect";
import { SEEDED_ZONES, seededPullZones } from "../../testing/account.ts";
import { memoryPullZoneHostnames } from "../../testing/memory/pull-zone-hostnames.ts";
import { PullZoneHostnames } from "../ports/pull-zone-hostnames.ts";
import { hostnamesOfZones } from "./zone-hostnames.ts";

const zones = Layer.succeed(
  PullZoneHostnames,
  memoryPullZoneHostnames(seededPullZones()),
);

describe("hostnamesOfZones", () => {
  effectTest(
    "lists zone by zone in the order given, each zone's system hostname first",
    () =>
      Effect.gen(function* () {
        const read = yield* hostnamesOfZones([
          SEEDED_ZONES.betaB,
          SEEDED_ZONES.alpha,
        ]);
        expect(read.unreadable).toEqual([]);
        expect(read.hostnames.map((hostname) => hostname.name)).toEqual([
          "beta-zone-b.b-cdn.test",
          "custom.example.net",
          "alpha-zone.b-cdn.test",
          "plain.example.org",
          "shop.example.com",
        ]);
      }).pipe(Effect.provide(zones)),
  );

  effectTest("no zone is nothing read and nothing unreadable", () =>
    Effect.gen(function* () {
      expect(yield* hostnamesOfZones([])).toEqual({
        hostnames: [],
        unreadable: [],
      });
    }).pipe(Effect.provide(zones)),
  );

  effectTest(
    "a zone that cannot be read is handed back with its failure, and the others are still read",
    () =>
      Effect.gen(function* () {
        const down = new ApiRejected({
          operation: "pullZonePublicIndex",
          status: 500,
          message: "Internal server error.",
        });
        const memory = memoryPullZoneHostnames(seededPullZones());
        const read = yield* hostnamesOfZones([
          SEEDED_ZONES.missing,
          SEEDED_ZONES.betaA,
          SEEDED_ZONES.alpha,
        ]).pipe(
          Effect.provideService(PullZoneHostnames, {
            ...memory,
            list: (zone) =>
              zone === SEEDED_ZONES.alpha
                ? Effect.fail(down)
                : memory.list(zone),
          }),
        );
        expect(read.hostnames.map((hostname) => hostname.name)).toEqual([
          "beta-zone-a.b-cdn.test",
          "http01.example.net",
        ]);
        expect(
          read.unreadable.map(({ zone, failure }) => [zone, failure._tag]),
        ).toEqual([
          [SEEDED_ZONES.missing, "PullZoneNotFound"],
          [SEEDED_ZONES.alpha, "ApiRejected"],
        ]);
      }),
  );
});
