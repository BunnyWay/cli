import { expect } from "bun:test";
import { defineContract } from "@bunny.net/effect-kit/testing";
import { Effect, Option } from "effect";
import type { StorageAccess } from "../domain/access.ts";
import {
  StorageRegionUnsupported,
  ZoneMarkerUnreadable,
  ZonePasswordRefused,
} from "../domain/failures.ts";
import { MARKER_LIMIT, MARKER_PATH } from "../domain/marker.ts";
import type { ZoneMarkerService } from "./zone-marker.ts";

/** What a `ZoneMarker` contract case is handed. */
export interface ZoneMarkerSubject {
  readonly marker: ZoneMarkerService;
  /** A zone that exists and holds nothing, with its password. */
  readonly access: StorageAccess;
  /** The same zone, with a password that is not its own. */
  readonly wrongPassword: StorageAccess;
  /** The same zone and password, in a region that has no storage host. */
  readonly unsupported: StorageAccess;
  /** Puts bytes at a path of the zone, past the port. */
  readonly plant: (path: string, bytes: Uint8Array) => Effect.Effect<void>;
  /** The paths the zone holds, as they are. */
  readonly held: Effect.Effect<ReadonlyArray<string>>;
  /** The bytes the zone holds at a path. */
  readonly bytesAt: (path: string) => Effect.Effect<Option.Option<Uint8Array>>;
  /** How many requests the storage has received. */
  readonly received: Effect.Effect<number>;
}

const bytesOf = (content: string): Uint8Array =>
  new TextEncoder().encode(content);

/** A text no marker holds, to look for in what a failure keeps. */
const CANARY = "CANARY-marker-content-do-not-keep";

export const zoneMarkerContract = defineContract<ZoneMarkerSubject>(
  "ZoneMarker",
  {
    "a zone with nothing at the marker's path reads as none, whatever else it holds":
      (s) =>
        Effect.gen(function* () {
          expect(yield* s.marker.read(s.access)).toEqual(Option.none());
          yield* s.plant("index.html", bytesOf("<p>a page</p>"));
          yield* s.plant(".bunny/other.json", bytesOf("{}"));
          yield* s.plant("assets.json", bytesOf("{}"));
          expect(yield* s.marker.read(s.access)).toEqual(Option.none());
        }),

    "a write, then a read, gives the bytes back as they are; they are at the marker's path and nowhere else":
      (s) =>
        Effect.gen(function* () {
          yield* s.plant("index.html", bytesOf("<p>a page</p>"));
          // Not text: the port moves bytes.
          const bytes = new Uint8Array([123, 0, 255, 10, 13, 125]);
          yield* s.marker.write(s.access, bytes);
          expect(yield* s.marker.read(s.access)).toEqual(Option.some(bytes));
          expect(yield* s.bytesAt(MARKER_PATH)).toEqual(Option.some(bytes));
          expect([...(yield* s.held)].sort()).toEqual([
            ".bunny/assets.json",
            "index.html",
          ]);
        }),

    "a second write replaces the first": (s) =>
      Effect.gen(function* () {
        yield* s.marker.write(s.access, bytesOf("the first, and longer"));
        yield* s.marker.write(s.access, bytesOf("second"));
        expect(yield* s.marker.read(s.access)).toEqual(
          Option.some(bytesOf("second")),
        );
      }),

    "what is at the marker's path is read as it is: the port reads no meaning into it":
      (s) =>
        Effect.gen(function* () {
          for (const content of ["", "not a marker", '{"version":9}']) {
            yield* s.plant(MARKER_PATH, bytesOf(content));
            expect(yield* s.marker.read(s.access)).toEqual(
              Option.some(bytesOf(content)),
            );
          }
        }),

    "a file of exactly the limit is read whole, and one byte more is ZoneMarkerUnreadable, which holds nothing of it":
      (s) =>
        Effect.gen(function* () {
          const atTheLimit = bytesOf(
            CANARY.padEnd(MARKER_LIMIT, "x").slice(0, MARKER_LIMIT),
          );
          expect(atTheLimit.length).toBe(MARKER_LIMIT);
          yield* s.plant(MARKER_PATH, atTheLimit);
          expect(yield* s.marker.read(s.access)).toEqual(
            Option.some(atTheLimit),
          );
          yield* s.plant(
            MARKER_PATH,
            bytesOf(`${CANARY.padEnd(MARKER_LIMIT, "x")}y`),
          );
          const failure = yield* Effect.flip(s.marker.read(s.access));
          expect(failure).toEqual(
            new ZoneMarkerUnreadable({ zone: s.access.zone }),
          );
          expect(JSON.stringify(failure)).not.toContain(CANARY);
        }),

    "a password that is not the zone's is ZonePasswordRefused on the read and on the write, naming the zone, and nothing changes":
      (s) =>
        Effect.gen(function* () {
          yield* s.plant(MARKER_PATH, bytesOf("as it was"));
          const refused = new ZonePasswordRefused({ zone: s.access.zone });
          expect(yield* Effect.flip(s.marker.read(s.wrongPassword))).toEqual(
            refused,
          );
          expect(
            yield* Effect.flip(
              s.marker.write(s.wrongPassword, bytesOf("another")),
            ),
          ).toEqual(refused);
          expect(yield* s.bytesAt(MARKER_PATH)).toEqual(
            Option.some(bytesOf("as it was")),
          );
        }),

    "a region with no storage host is refused on the read and on the write, and nothing is sent":
      (s) =>
        Effect.gen(function* () {
          const before = yield* s.received;
          const refused = new StorageRegionUnsupported({
            region: s.unsupported.region,
          });
          expect(yield* Effect.flip(s.marker.read(s.unsupported))).toEqual(
            refused,
          );
          expect(
            yield* Effect.flip(s.marker.write(s.unsupported, bytesOf("x"))),
          ).toEqual(refused);
          expect(yield* s.received).toBe(before);
          expect(yield* s.held).toEqual([]);
        }),
  },
);
