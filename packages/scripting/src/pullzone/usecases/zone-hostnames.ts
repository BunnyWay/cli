import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Effect, Either } from "effect";
import type {
  PullZoneId,
  PullZoneNotFound,
  ZoneHostname,
} from "../domain/hostname.ts";
import { PullZoneHostnames } from "../ports/pull-zone-hostnames.ts";

/** A zone whose hostnames could not be read, and why. */
export interface UnreadableZone {
  readonly zone: PullZoneId;
  readonly failure: PullZoneNotFound | RemoteFailure;
}

export interface ZonesHostnames {
  /** Zone by zone, in the order the zones were given; within a zone, the system hostname first. */
  readonly hostnames: ReadonlyArray<ZoneHostname>;
  readonly unreadable: ReadonlyArray<UnreadableZone>;
}

/**
 * The hostnames of several pull zones, read side by side. A zone that
 * cannot be read does not fail the others: it is handed back with its
 * failure, for the caller to say so.
 */
export const hostnamesOfZones = (
  zones: ReadonlyArray<PullZoneId>,
): Effect.Effect<ZonesHostnames, never, PullZoneHostnames> =>
  Effect.gen(function* () {
    const port = yield* PullZoneHostnames;
    const read = yield* Effect.forEach(
      zones,
      (zone) => Effect.either(port.list(zone)),
      { concurrency: "unbounded" },
    );
    return {
      hostnames: read.flatMap((result) =>
        Either.isRight(result) ? result.right : [],
      ),
      unreadable: read.flatMap((result, index): UnreadableZone[] => {
        const zone = zones[index];
        return Either.isLeft(result) && zone !== undefined
          ? [{ zone, failure: result.left }]
          : [];
      }),
    };
  });
