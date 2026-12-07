import { runContract } from "@bunny.net/effect-kit/testing";
import { Context, Effect, Either, Option, Redacted } from "effect";
import { CANARY, IDS } from "../../testing/fake-api/seed.ts";
import {
  createFakeStorage,
  type FakeStorageState,
  type FakeStorageZone,
} from "../../testing/fake-api/storage.ts";
import { memoryStorageZones } from "../../testing/memory/storage-zones.ts";
import { MOUNTS, scriptingOverFake } from "../../testing/over-fake.ts";
import {
  regionCodeFrom,
  zoneNameFrom,
  zonePasswordFrom,
} from "../domain/access.ts";
import { type StorageZone, storageZoneIdFrom } from "../domain/storage-zone.ts";
import {
  type StorageZonesSubject,
  storageZonesContract,
} from "./storage-zones.contract.ts";
import { StorageZones } from "./storage-zones.ts";

/**
 * `StorageZones` in memory and on its adapter. The adapter speaks to the
 * account's API, so it runs over the fake API on its two mounts, as the
 * script and pull-zone adapters do; the in-memory port runs over the fake
 * storage host's store, which is where a zone the fake API creates lands
 * too. Both start from the seeded account's one storage zone.
 */

const ZONE = "assets";

/** The seeded zone, as the port is to answer it, and an id the seed has no zone under. */
const world = (): Pick<StorageZonesSubject, "existing" | "missing"> => {
  const existing: StorageZone = {
    id: Option.getOrThrow(storageZoneIdFrom(IDS.storageZone)),
    name: Either.getOrThrow(zoneNameFrom(ZONE)),
    region: Option.getOrThrow(regionCodeFrom("DE")),
    password: zonePasswordFrom(Redacted.make(CANARY.zonePassword)),
  };
  return {
    existing,
    missing: Option.getOrThrow(storageZoneIdFrom(IDS.storageZone + 900)),
  };
};

/** The password the storage host's store holds for a zone. */
const storedPassword =
  (state: FakeStorageState): StorageZonesSubject["storedPassword"] =>
  (name) =>
    Effect.sync(() =>
      Option.map(
        Option.fromNullable(state.zones.get(name)),
        (zone) => zone.password,
      ),
    );

/** Replaces the seeded zone of the storage host's store by a changed copy: its fields are read-only. */
const change = (
  state: FakeStorageState,
  changed: Partial<Pick<FakeStorageZone, "deleted" | "password">>,
): void => {
  const zone = state.zones.get(ZONE);
  if (zone === undefined) throw new Error("the seed holds no such zone");
  state.zones.set(ZONE, { ...zone, ...changed });
};

runContract(storageZonesContract, {
  "in memory": Effect.sync((): StorageZonesSubject => {
    const memory = memoryStorageZones(createFakeStorage().state);
    return {
      zones: memory.zones,
      ...world(),
      markDeleted: Effect.sync(() => change(memory.state, { deleted: true })),
      withoutPassword: Effect.sync(() =>
        change(memory.state, { password: "" }),
      ),
      storedPassword: storedPassword(memory.state),
    };
  }),
  ...Object.fromEntries(
    MOUNTS.map((mount) => [
      `the core API, ${mount}`,
      Effect.map(
        scriptingOverFake(mount),
        ({ fake, storage, services }): StorageZonesSubject => {
          /** The seeded zone as the fake API holds it. */
          const seeded = () => {
            const zone = fake.state.storageZones.find(
              (one) => one.Name === ZONE,
            );
            if (zone === undefined) {
              throw new Error("the seed holds no such zone");
            }
            return zone;
          };
          return {
            zones: Context.get(services, StorageZones),
            ...world(),
            markDeleted: Effect.sync(() => {
              seeded().Deleted = true;
            }),
            withoutPassword: Effect.sync(() => {
              seeded().Password = "";
            }),
            storedPassword: storedPassword(storage.state),
          };
        },
      ),
    ]),
  ),
});
