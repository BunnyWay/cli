import { runContract } from "@bunny.net/effect-kit/testing";
import { Effect, Either, Option, Redacted, type Scope } from "effect";
import {
  createFakeStorage,
  type FakeStorage,
  type FakeStorageZone,
  sha256Of,
  UNSUPPORTED_REGION,
} from "../../testing/fake-api/storage.ts";
import { memoryStoredAssets } from "../../testing/memory/stored-assets.ts";
import { zoneMarkerOverListener } from "../../testing/storage.ts";
import {
  regionCodeFrom,
  type StorageAccess,
  zoneNameFrom,
  zonePasswordFrom,
} from "../domain/access.ts";
import {
  type ZoneMarkerSubject,
  zoneMarkerContract,
} from "./zone-marker.contract.ts";

/**
 * `ZoneMarker` in memory and on its HTTP adapter. The adapter runs over
 * the fake storage host's own listener, and over nothing else: a storage
 * host is not the API, so there is no second mount to run it on. The
 * in-memory port is the in-memory storage's, over the same store its
 * `StoredAssets` reads and writes.
 */

const ZONE = "assets";

/** The seeded zone, emptied, and the accesses a case is handed for it. */
const world = (fake: FakeStorage) => {
  const zone: FakeStorageZone | undefined = fake.state.zones.get(ZONE);
  if (zone === undefined) throw new Error("the seed holds no such zone");
  zone.files.clear();
  zone.directories.clear();
  const access: StorageAccess = {
    region: Option.getOrThrow(regionCodeFrom("DE")),
    zone: Either.getOrThrow(zoneNameFrom(ZONE)),
    password: zonePasswordFrom(Redacted.make(zone.password)),
  };
  return {
    zone,
    access,
    wrongPassword: {
      ...access,
      password: zonePasswordFrom(Redacted.make("not-the-zone's-password")),
    },
    unsupported: {
      ...access,
      region: Option.getOrThrow(regionCodeFrom(UNSUPPORTED_REGION)),
    },
  };
};

/** What both subjects do to the store itself, past the port. */
const store = (
  zone: FakeStorageZone,
): Pick<ZoneMarkerSubject, "plant" | "held" | "bytesAt"> => ({
  plant: (path, bytes) =>
    Effect.sync(() => {
      zone.files.set(path, { bytes, checksum: sha256Of(bytes) });
    }),
  held: Effect.sync(() => [...zone.files.keys()]),
  bytesAt: (path) =>
    Effect.sync(() =>
      Option.map(
        Option.fromNullable(zone.files.get(path)),
        ({ bytes }) => bytes,
      ),
    ),
});

const inMemory: Effect.Effect<ZoneMarkerSubject> = Effect.sync(() => {
  const fake = createFakeStorage();
  const { zone, ...accesses } = world(fake);
  const memory = memoryStoredAssets(fake.state);
  return {
    marker: memory.marker,
    ...accesses,
    ...store(zone),
    received: Effect.sync(() => memory.requests.length),
  };
});

const overTheListener: Effect.Effect<ZoneMarkerSubject, never, Scope.Scope> =
  Effect.map(zoneMarkerOverListener(), ({ fake, marker }) => {
    const { zone, ...accesses } = world(fake);
    return {
      marker,
      ...accesses,
      ...store(zone),
      received: Effect.sync(() => fake.log.length),
    };
  });

runContract(zoneMarkerContract, {
  "in memory": inMemory,
  "over the storage listener": overTheListener,
});
