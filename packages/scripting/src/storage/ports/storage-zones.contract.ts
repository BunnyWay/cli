import { expect } from "bun:test";
import { defineContract } from "@bunny.net/effect-kit/testing";
import { Effect, Either, Equal, Option, Redacted } from "effect";
import {
  type RegionCode,
  regionCodeFrom,
  type ZoneName,
  zoneNameFrom,
  zonePasswordFrom,
} from "../domain/access.ts";
import {
  type StorageZone,
  type StorageZoneId,
  StorageZoneUnread,
} from "../domain/storage-zone.ts";
import type { StorageZonesService } from "./storage-zones.ts";

/** What a `StorageZones` contract case is handed. */
export interface StorageZonesSubject {
  readonly zones: StorageZonesService;
  /** A zone the account has, as the port is to answer it. Its name is longer than one letter. */
  readonly existing: StorageZone;
  /** An id the account has no zone under. */
  readonly missing: StorageZoneId;
  /** Marks the existing zone deleted, past the port: it stays in the account, as the API keeps one. */
  readonly markDeleted: Effect.Effect<void>;
  /** Takes the existing zone's password away, past the port. */
  readonly withoutPassword: Effect.Effect<void>;
  /** The password the storage host holds for the zone of a name; none when it has no such zone. */
  readonly storedPassword: (
    name: ZoneName,
  ) => Effect.Effect<Option.Option<string>>;
}

const zoneNamed = (text: string): ZoneName =>
  Either.getOrThrow(zoneNameFrom(text));

const REGION: RegionCode = Option.getOrThrow(regionCodeFrom("DE"));

/** A zone as a test compares it: a redacted password is opaque to `toEqual`, so it is compared apart, by `sameZone`. */
const shown = (zone: StorageZone) => ({
  id: zone.id,
  name: zone.name,
  region: zone.region,
});

/** Whether two zones are one, password included. */
const sameZone = (a: StorageZone, b: StorageZone): boolean =>
  a.id === b.id &&
  a.name === b.name &&
  a.region === b.region &&
  Equal.equals(a.password, b.password);

export const storageZonesContract = defineContract<StorageZonesSubject>(
  "StorageZones",
  {
    "a zone is found by its whole name, and is the zone its id reads": (s) =>
      Effect.gen(function* () {
        const found = Option.getOrThrow(yield* s.zones.byName(s.existing.name));
        expect(shown(found)).toEqual(shown(s.existing));
        expect(sameZone(found, s.existing)).toBe(true);
        const read = yield* s.zones.byId(s.existing.id);
        expect(shown(read)).toEqual(shown(s.existing));
        expect(sameZone(read, s.existing)).toBe(true);
      }),

    "the start of a name, a longer name and the name in other letter case are not found":
      (s) =>
        Effect.gen(function* () {
          const name = s.existing.name;
          for (const other of [
            name.slice(0, -1),
            name.slice(1),
            `${name}s`,
            `x${name}`,
            name.toUpperCase(),
          ]) {
            expect(other).not.toBe(name);
            expect(yield* s.zones.byName(zoneNamed(other))).toEqual(
              Option.none(),
            );
          }
        }),

    "a zone marked deleted is no match for its name, and read by its id it is StorageZoneUnread":
      (s) =>
        Effect.gen(function* () {
          yield* s.markDeleted;
          expect(yield* s.zones.byName(s.existing.name)).toEqual(Option.none());
          expect(yield* Effect.flip(s.zones.byId(s.existing.id))).toEqual(
            new StorageZoneUnread({
              zone: Option.some(s.existing.name),
              missing: "deleted",
            }),
          );
        }),

    "a zone with no password is StorageZoneUnread, found by its name or read by its id":
      (s) =>
        Effect.gen(function* () {
          yield* s.withoutPassword;
          const unread = new StorageZoneUnread({
            zone: Option.some(s.existing.name),
            missing: "password",
          });
          expect(yield* Effect.flip(s.zones.byName(s.existing.name))).toEqual(
            unread,
          );
          expect(yield* Effect.flip(s.zones.byId(s.existing.id))).toEqual(
            unread,
          );
        }),

    "an id the account has no zone under is the API's refusal, a 404": (s) =>
      Effect.gen(function* () {
        const failure = yield* Effect.flip(s.zones.byId(s.missing));
        expect(failure).toMatchObject({ _tag: "ApiRejected", status: 404 });
      }),

    "a zone added is read by the id answered and found by its name, with the password the storage host holds for it":
      (s) =>
        Effect.gen(function* () {
          const name = zoneNamed("fresh-zone");
          expect(yield* s.zones.byName(name)).toEqual(Option.none());
          expect(yield* s.storedPassword(name)).toEqual(Option.none());
          const id = yield* s.zones.add(name, REGION);
          expect(id).not.toBe(s.existing.id);
          const read = yield* s.zones.byId(id);
          expect(shown(read)).toEqual({ id, name, region: REGION });
          const stored = Option.getOrThrow(yield* s.storedPassword(name));
          expect(stored).not.toBe("");
          expect(
            Equal.equals(
              read.password,
              zonePasswordFrom(Redacted.make(stored)),
            ),
          ).toBe(true);
          // Not the existing zone's password under another name.
          expect(Equal.equals(read.password, s.existing.password)).toBe(false);
          const found = Option.getOrThrow(yield* s.zones.byName(name));
          expect(sameZone(found, read)).toBe(true);
          // The zone that was there is as it was.
          expect(sameZone(yield* s.zones.byId(s.existing.id), s.existing)).toBe(
            true,
          );
        }),

    "a name in use is the API's refusal, a 400, and nothing is added; a zone marked deleted still holds its name":
      (s) =>
        Effect.gen(function* () {
          const before = yield* s.storedPassword(s.existing.name);
          expect(
            yield* Effect.flip(s.zones.add(s.existing.name, REGION)),
          ).toMatchObject({ _tag: "ApiRejected", status: 400 });
          expect(yield* s.storedPassword(s.existing.name)).toEqual(before);
          expect(sameZone(yield* s.zones.byId(s.existing.id), s.existing)).toBe(
            true,
          );
          yield* s.markDeleted;
          expect(
            yield* Effect.flip(s.zones.add(s.existing.name, REGION)),
          ).toMatchObject({ _tag: "ApiRejected", status: 400 });
          expect(yield* s.zones.byName(s.existing.name)).toEqual(Option.none());
        }),
  },
);
