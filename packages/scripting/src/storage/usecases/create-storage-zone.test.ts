import { describe, expect } from "bun:test";
import { ApiRejected, ApiUnreachable } from "@bunny.net/effect-kit/api";
import { effectTest } from "@bunny.net/effect-kit/testing";
import { Effect, Either, Equal, Layer, Option, Redacted } from "effect";
import { assetsDirectoryForTest } from "../../testing/assets-directory.ts";
import { ZONE_PASSWORD_FORM } from "../../testing/fake-api/seed.ts";
import { createFakeStorage } from "../../testing/fake-api/storage.ts";
import {
  MemoryAssetTree,
  memoryLocalAssets,
} from "../../testing/memory/local-assets.ts";
import { memoryStorageZones } from "../../testing/memory/storage-zones.ts";
import { memoryStoredAssets } from "../../testing/memory/stored-assets.ts";
import {
  regionCodeFrom,
  zoneNameFrom,
  zonePasswordFrom,
} from "../domain/access.ts";
import { MARKER_PATH, markedScriptFrom } from "../domain/marker.ts";
import {
  accessTo,
  StorageZoneUnread,
  storageZoneIdFrom,
} from "../domain/storage-zone.ts";
import { LocalAssets } from "../ports/local-assets.ts";
import { StorageZones } from "../ports/storage-zones.ts";
import { StoredAssets } from "../ports/stored-assets.ts";
import { ZoneMarker } from "../ports/zone-marker.ts";
import { carryOutSync } from "./carry-out-sync.ts";
import {
  createStorageZone,
  StorageZoneCreatedUnread,
} from "./create-storage-zone.ts";
import { planZoneSync } from "./plan-zone-sync.ts";

/**
 * `createStorageZone` on the in-memory port, over the fake storage host's
 * store with nothing listening: the same store the in-memory files and
 * marker ports read and write.
 */

const NAME = Either.getOrThrow(zoneNameFrom("sz-0a1b2c3d-my-script"));
const REGION = Option.getOrThrow(regionCodeFrom("DE"));
/** The script the sync of this file is for. An invented id. */
const SCRIPT = Option.getOrThrow(markedScriptFrom(1001));

const world = () => {
  const storage = createFakeStorage();
  const memory = memoryStorageZones(storage.state);
  return {
    storage,
    memory,
    layer: Layer.succeed(StorageZones, memory.zones),
  };
};

describe("createStorageZone", () => {
  effectTest(
    "adds the zone, then reads it by the id the add answered: the zone answered is the one the store holds",
    () =>
      Effect.gen(function* () {
        const { storage, memory, layer } = world();
        const zone = yield* Effect.provide(
          createStorageZone(NAME, REGION),
          layer,
        );
        expect(memory.calls).toEqual(["add", "byId"]);
        const held = storage.state.zones.get(NAME);
        expect({ id: zone.id, name: zone.name, region: zone.region }).toEqual({
          id: Option.getOrThrow(storageZoneIdFrom(held?.id ?? 0)),
          name: NAME,
          region: REGION,
        });
        expect(held).toMatchObject({ region: "DE", deleted: false });
        expect(
          Equal.equals(
            zone.password,
            zonePasswordFrom(Redacted.make(held?.password ?? "")),
          ),
        ).toBe(true);
        // A created zone's password is in the fake's one form.
        expect(held?.password).toMatch(ZONE_PASSWORD_FORM);
      }),
  );

  effectTest(
    "a zone created in memory can be synced to: the files and the marker ports open it with the password answered",
    () =>
      Effect.gen(function* () {
        const { storage, layer } = world();
        const stored = memoryStoredAssets(storage.state);
        const tree = new MemoryAssetTree();
        tree.plantFile("/work/assets/index.html", "<p>a page</p>");
        const ports = Layer.mergeAll(
          layer,
          Layer.succeed(StoredAssets, stored.assets),
          Layer.succeed(ZoneMarker, stored.marker),
          Layer.succeed(LocalAssets, memoryLocalAssets(tree)),
        );
        const outcome = yield* Effect.provide(
          Effect.gen(function* () {
            const zone = yield* createStorageZone(NAME, REGION);
            const planned = yield* planZoneSync(
              accessTo(zone),
              assetsDirectoryForTest("/work", "assets"),
              SCRIPT,
            );
            // A zone just created holds nothing: nothing of its sync needs a yes.
            expect(planned.consent).toEqual([]);
            return yield* carryOutSync(planned, { consented: false });
          }),
          ports,
        );
        expect(outcome.uploaded.map((path) => `${path}`)).toEqual([
          "index.html",
        ]);
        expect([
          ...(storage.state.zones.get(NAME)?.files.keys() ?? []),
        ]).toEqual([MARKER_PATH, "index.html"]);
      }),
  );

  effectTest(
    "an add the API refuses is the refusal as it is: no zone, and nothing is read",
    () =>
      Effect.gen(function* () {
        const { storage, memory, layer } = world();
        const taken = Either.getOrThrow(zoneNameFrom("assets"));
        const failure = yield* Effect.flip(
          Effect.provide(createStorageZone(taken, REGION), layer),
        );
        expect(failure).toMatchObject({ _tag: "ApiRejected", status: 400 });
        expect(memory.calls).toEqual(["add"]);
        expect([...storage.state.zones.keys()]).toEqual(["assets"]);
      }),
  );

  effectTest(
    "an add that fails with no answer is that failure as it is, and nothing is read",
    () =>
      Effect.gen(function* () {
        const { memory, layer } = world();
        const unreachable = new ApiUnreachable({
          operation: "POST /storagezone",
          code: "ECONNREFUSED",
        });
        memory.faults.push({ operation: "add", failure: unreachable });
        expect(
          yield* Effect.flip(
            Effect.provide(createStorageZone(NAME, REGION), layer),
          ),
        ).toBe(unreachable);
        expect(memory.calls).toEqual(["add"]);
      }),
  );

  effectTest(
    "an add answered with success and no id is StorageZoneCreatedUnread with no id and no cause, and nothing is read",
    () =>
      Effect.gen(function* () {
        const { memory, layer } = world();
        memory.faults.push({
          operation: "add",
          failure: new StorageZoneUnread({
            zone: Option.some(NAME),
            missing: "id",
          }),
        });
        expect(
          yield* Effect.flip(
            Effect.provide(createStorageZone(NAME, REGION), layer),
          ),
        ).toEqual(
          new StorageZoneCreatedUnread({
            zone: NAME,
            id: Option.none(),
            cause: Option.none(),
          }),
        );
        expect(memory.calls).toEqual(["add"]);
      }),
  );

  for (const [what, failure] of [
    [
      "the API refuses",
      new ApiRejected({
        operation: "storageZonePublicIndex",
        status: 500,
        message: "Internal server error.",
      }),
    ],
    [
      "answers a zone with no password",
      new StorageZoneUnread({ zone: Option.none(), missing: "password" }),
    ],
  ] as const) {
    effectTest(
      `a read that ${what} after the add is StorageZoneCreatedUnread with the new zone's id and that failure: the zone exists`,
      () =>
        Effect.gen(function* () {
          const { storage, memory, layer } = world();
          memory.faults.push({ operation: "byId", failure });
          const unread = yield* Effect.flip(
            Effect.provide(createStorageZone(NAME, REGION), layer),
          );
          const held = storage.state.zones.get(NAME);
          expect(held).toBeDefined();
          expect(unread).toEqual(
            new StorageZoneCreatedUnread({
              zone: NAME,
              id: storageZoneIdFrom(held?.id ?? 0),
              cause: Option.some(failure),
            }),
          );
          expect(memory.calls).toEqual(["add", "byId"]);
        }),
    );
  }
});
