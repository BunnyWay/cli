import { describe } from "bun:test";
import { effectTest, runContract } from "@bunny.net/effect-kit/testing";
import { Effect, Either, Option, Redacted, type Scope } from "effect";
import {
  createFakeStorage,
  type FakeStorage,
  type FakeStorageZone,
  UNSUPPORTED_REGION,
} from "../../testing/fake-api/storage.ts";
import { memoryStoredAssets } from "../../testing/memory/stored-assets.ts";
import { storedAssetsOverListener } from "../../testing/storage.ts";
import {
  regionCodeFrom,
  type StorageAccess,
  zoneNameFrom,
  zonePasswordFrom,
} from "../domain/access.ts";
import {
  type StoredAssetsSubject,
  storedAssetsBounds,
  storedAssetsContract,
} from "./stored-assets.contract.ts";

/**
 * `StoredAssets` in memory and on its HTTP adapter. The adapter runs over
 * the fake storage host's own listener, and over nothing else: a storage
 * host is not the API, so there is no second mount to run it on.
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
): Pick<
  StoredAssetsSubject,
  "plant" | "plantDirectory" | "held" | "bytesAt"
> => ({
  plant: (path, file) =>
    Effect.sync(() => {
      zone.files.set(path, file);
    }),
  plantDirectory: (path) =>
    Effect.sync(() => {
      zone.directories.add(path);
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

const inMemory: Effect.Effect<StoredAssetsSubject> = Effect.sync(() => {
  const fake = createFakeStorage();
  const { zone, ...accesses } = world(fake);
  const memory = memoryStoredAssets(fake.state);
  return {
    assets: memory.assets,
    ...accesses,
    ...store(zone),
    received: Effect.sync(() => memory.requests.length),
    slowly: Effect.sync(() => {
      memory.hold = () => Effect.sleep("2 millis");
    }),
    mostInFlight: Effect.sync(() => memory.mostInFlight()),
  };
});

const overTheListener: Effect.Effect<StoredAssetsSubject, never, Scope.Scope> =
  Effect.map(storedAssetsOverListener(), ({ fake, assets }) => {
    const { zone, ...accesses } = world(fake);
    return {
      assets,
      ...accesses,
      ...store(zone),
      received: Effect.sync(() => fake.log.length),
      slowly: Effect.sync(() => {
        fake.hold = () => new Promise((resolve) => setTimeout(resolve, 2));
      }),
      mostInFlight: Effect.sync(() => fake.mostInFlight()),
    };
  });

const IMPLEMENTATIONS = {
  "in memory": inMemory,
  "over the storage listener": overTheListener,
};

runContract(storedAssetsContract, {
  "in memory": inMemory,
  "over the storage listener": overTheListener,
});

// The bounds plant thousands of entries and, over the listener, make a thousand requests: a timeout of their own.
const BOUNDS_TIMEOUT = 120_000;

for (const [implementation, subject] of Object.entries(IMPLEMENTATIONS)) {
  describe(`StoredAssets contract, the bounds: ${implementation}`, () => {
    for (const [name, run] of Object.entries(storedAssetsBounds)) {
      effectTest(name, () => Effect.flatMap(subject, run), BOUNDS_TIMEOUT);
    }
  });
}
