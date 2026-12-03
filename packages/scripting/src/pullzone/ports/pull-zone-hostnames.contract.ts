import { expect } from "bun:test";
import { defineContract } from "@bunny.net/effect-kit/testing";
import { Effect } from "effect";
import type { PullZoneId, ZoneHostname } from "../domain/hostname.ts";
import type { PullZoneHostnamesService } from "./pull-zone-hostnames.ts";

/** What a `PullZoneHostnames` contract case is handed. */
export interface PullZoneHostnamesSubject {
  readonly hostnames: PullZoneHostnamesService;
  /**
   * A zone and its hostnames as the account stores them, which is not the
   * order they are listed in: its system hostname is not stored first, and
   * its custom ones are not stored by name.
   */
  readonly zone: {
    readonly id: PullZoneId;
    readonly stored: ReadonlyArray<ZoneHostname>;
  };
  /** An id no pull zone has. */
  readonly missing: PullZoneId;
}

export const pullZoneHostnamesContract =
  defineContract<PullZoneHostnamesSubject>("PullZoneHostnames", {
    "list returns a zone's hostnames, the system hostname first and then by name":
      (s) =>
        Effect.gen(function* () {
          const { stored } = s.zone;
          const customs = stored.filter((hostname) => !hostname.system);
          const byName = [...customs].sort((a, b) =>
            a.name.localeCompare(b.name),
          );
          // The subject must tell the orders apart, or this holds of an adapter that sorts nothing.
          expect(stored[0]?.system).toBe(false);
          expect(customs.length).toBeGreaterThan(1);
          expect(customs).not.toEqual(byName);
          expect(yield* s.hostnames.list(s.zone.id)).toEqual([
            ...stored.filter((hostname) => hostname.system),
            ...byName,
          ]);
        }),
    "a hostname holds whether it has a certificate and of what sort, and nothing of the certificate":
      (s) =>
        Effect.gen(function* () {
          for (const hostname of yield* s.hostnames.list(s.zone.id)) {
            expect(Object.keys(hostname).sort()).toEqual([
              "certified",
              "forceSsl",
              "id",
              "key",
              "managed",
              "name",
              "provision",
              "system",
            ]);
          }
        }),
    "list fails with PullZoneNotFound, naming the zone, when no zone has the id":
      (s) =>
        Effect.gen(function* () {
          const failure = yield* Effect.flip(s.hostnames.list(s.missing));
          expect(failure._tag).toBe("PullZoneNotFound");
          expect(failure).toMatchObject({ zone: s.missing });
        }),
  });
