import { describe, expect, test } from "bun:test";
import type { TraceEvent } from "@bunny.net/effect-kit/api";
import { effectTest } from "@bunny.net/effect-kit/testing";
import { HttpClient } from "@effect/platform";
import { Effect, Either, Layer, Option, Redacted } from "effect";
import { assetsDirectoryForTest } from "../../testing/assets-directory.ts";
import {
  createFakeStorage,
  type FakeStorage,
  sha256Of,
} from "../../testing/fake-api/storage.ts";
import {
  MemoryAssetTree,
  memoryLocalAssets,
} from "../../testing/memory/local-assets.ts";
import {
  guardedStorage,
  storageEndpointAt,
  storageListener,
  tracedStorageHttp,
  zoneMarkerOverListener,
} from "../../testing/storage.ts";
import {
  regionCodeFrom,
  type StorageAccess,
  zoneNameFrom,
  zonePasswordFrom,
} from "../domain/access.ts";
import { ownsName } from "../domain/asset.ts";
import {
  StorageEndpointRefused,
  type StorageFailure,
  StorageRefused,
  ZoneMarkedForAnother,
  ZoneMarkerUnreadable,
  ZonePasswordRefused,
} from "../domain/failures.ts";
import {
  MARKER_LIMIT,
  MARKER_PATH,
  markedScriptFrom,
  markerBytes,
} from "../domain/marker.ts";
import { LocalAssets } from "../ports/local-assets.ts";
import { StoredAssets } from "../ports/stored-assets.ts";
import { ZoneMarker } from "../ports/zone-marker.ts";
import { carryOutSync } from "../usecases/carry-out-sync.ts";
import { planZoneSync } from "../usecases/plan-zone-sync.ts";

/**
 * The HTTP adapter of `ZoneMarker`, over the fake storage host's own
 * listener and the CLI's transport behind the loopback guard, both built
 * by the helper (`testing/storage.ts`). What the port promises is in its
 * contract; here is what is the adapter's alone: the request it sends,
 * what each status becomes, and that nothing of the marker's file is in a
 * trace or in a failure.
 */

const ZONE = "assets";
const PASSWORD = createFakeStorage().state.zones.get(ZONE)?.password ?? "";
const AT = `/${ZONE}/${MARKER_PATH}`;

const ACCESS: StorageAccess = {
  region: Option.getOrThrow(regionCodeFrom("DE")),
  zone: Either.getOrThrow(zoneNameFrom(ZONE)),
  password: zonePasswordFrom(Redacted.make(PASSWORD)),
};

/** Invented ids. */
const SCRIPT = Option.getOrThrow(markedScriptFrom(1001));

const bytesOf = (content: string) => new TextEncoder().encode(content);

/** Puts bytes at the marker's path of the fake's zone, past the port. */
const plant = (fake: FakeStorage, bytes: Uint8Array): void => {
  fake.state.zones
    .get(ZONE)
    ?.files.set(MARKER_PATH, { bytes, checksum: sha256Of(bytes) });
};

describe("the requests the adapter sends", () => {
  effectTest(
    "a read is one GET of the marker's path, with the zone's password and no body",
    () =>
      Effect.gen(function* () {
        const { fake, marker } = yield* zoneMarkerOverListener();
        yield* marker.read(ACCESS);
        expect(fake.log).toHaveLength(1);
        expect(fake.log[0]).toMatchObject({
          method: "GET",
          raw: "/assets/.bunny/assets.json",
          accessKey: PASSWORD,
          bytes: 0,
          status: 200,
          handled: true,
        });
      }),
  );

  effectTest(
    "a write is one PUT to the marker's path, with the bytes, their checksum and the zone's password",
    () =>
      Effect.gen(function* () {
        const { fake, marker } = yield* zoneMarkerOverListener();
        const bytes = markerBytes(SCRIPT);
        yield* marker.write(ACCESS, bytes);
        expect(fake.log).toHaveLength(1);
        expect(fake.log[0]).toMatchObject({
          method: "PUT",
          raw: "/assets/.bunny/assets.json",
          accessKey: PASSWORD,
          checksum: sha256Of(bytes),
          contentType: "application/octet-stream",
          bytes: bytes.length,
          status: 201,
        });
        expect(
          fake.state.zones.get(ZONE)?.files.get(MARKER_PATH)?.bytes,
        ).toEqual(bytes);
      }),
  );

  effectTest(
    "both ports of one storage layer ask for the endpoint once between them",
    () =>
      Effect.gen(function* () {
        const fake = createFakeStorage();
        const { baseUrl } = yield* storageListener(fake);
        let asked = 0;
        const services = yield* guardedStorage(
          Effect.sync(() => {
            asked += 1;
            return storageEndpointAt(baseUrl);
          }),
        );
        yield* Effect.provide(
          Effect.gen(function* () {
            yield* (yield* ZoneMarker).read(ACCESS);
            yield* (yield* StoredAssets).list(ACCESS, ownsName);
            yield* (yield* ZoneMarker).write(ACCESS, markerBytes(SCRIPT));
          }),
          services,
        );
        expect(asked).toBe(1);
        expect(fake.log.length).toBeGreaterThan(2);
      }),
  );

  effectTest(
    "an endpoint that is refused is the failure of the read and of the write, and nothing is sent",
    () =>
      Effect.gen(function* () {
        const refused = new StorageEndpointRefused({
          reason: { kind: "api-elsewhere", by: "variable" },
        });
        const services = yield* guardedStorage(Effect.fail(refused));
        const marker = yield* Effect.provide(ZoneMarker, services);
        expect(yield* Effect.flip(marker.read(ACCESS))).toEqual(refused);
        expect(
          yield* Effect.flip(marker.write(ACCESS, markerBytes(SCRIPT))),
        ).toEqual(refused);
      }),
  );
});

describe("the adapter's mapping, over the storage listener: what each status becomes, compared whole", () => {
  const refusedPassword = new ZonePasswordRefused({ zone: ACCESS.zone });
  const rows: ReadonlyArray<
    readonly [status: number, becomes: StorageFailure]
  > = [
    [401, refusedPassword],
    [403, refusedPassword],
    [400, new StorageRefused({ status: 400 })],
    [429, new StorageRefused({ status: 429 })],
    [500, new StorageRefused({ status: 500 })],
    [503, new StorageRefused({ status: 503 })],
  ];

  for (const [status, becomes] of rows) {
    effectTest(`a read answered ${status}, and a write`, () =>
      Effect.gen(function* () {
        const { fake, marker } = yield* zoneMarkerOverListener();
        // The answer's body holds the password: nothing of it may be kept.
        const body = `{"Message":"${PASSWORD}"}`;
        fake.faults.push({ method: "GET", path: AT, status, body });
        fake.faults.push({ method: "PUT", path: AT, status, body });
        expect(yield* Effect.flip(marker.read(ACCESS))).toEqual(becomes);
        expect(
          yield* Effect.flip(marker.write(ACCESS, markerBytes(SCRIPT))),
        ).toEqual(becomes);
      }),
    );
  }

  effectTest(
    "a read answered 404 is none: the zone has no marker; a write answered 404 is storage's refusal",
    () =>
      Effect.gen(function* () {
        const { fake, marker } = yield* zoneMarkerOverListener();
        fake.faults.push({ method: "GET", path: AT, status: 404 });
        fake.faults.push({ method: "PUT", path: AT, status: 404 });
        expect(yield* marker.read(ACCESS)).toEqual(Option.none());
        expect(
          yield* Effect.flip(marker.write(ACCESS, markerBytes(SCRIPT))),
        ).toEqual(new StorageRefused({ status: 404 }));
      }),
  );

  effectTest(
    "a read stops at the limit: an answer that is longer is ZoneMarkerUnreadable, whatever it says its type is",
    () =>
      Effect.gen(function* () {
        const { fake, marker } = yield* zoneMarkerOverListener();
        fake.faults.push({
          method: "GET",
          path: AT,
          status: 200,
          body: `{"version":1,"script":1001}${" ".repeat(MARKER_LIMIT)}`,
          contentType: "application/json",
        });
        expect(yield* Effect.flip(marker.read(ACCESS))).toEqual(
          new ZoneMarkerUnreadable({ zone: ACCESS.zone }),
        );
      }),
  );
});

/** A text no marker holds: looked for in every trace and every failure below. */
const CANARY = "CANARY-marker-content-do-not-print";

describe("the marker's bytes are in no trace", () => {
  /** The host answers the marker as JSON, which is what a trace prints whole. */
  const asJson = (fake: FakeStorage, body: string): void => {
    fake.faults.push({
      method: "GET",
      path: AT,
      status: 200,
      body,
      contentType: "application/json",
    });
  };
  const BODY = `{"version":1,"script":1001,"note":"${CANARY}"}`;

  effectTest(
    "a read is traced as a request line, a status line and a body that is not shown",
    () =>
      Effect.gen(function* () {
        const events: TraceEvent[] = [];
        const { fake, marker } = yield* zoneMarkerOverListener(
          undefined,
          (event) => events.push(event),
        );
        asJson(fake, BODY);
        expect(
          Option.map(yield* marker.read(ACCESS), (bytes) =>
            new TextDecoder().decode(bytes),
          ),
        ).toEqual(Option.some(BODY));
        expect(events.map((event) => event.kind)).toEqual([
          "request",
          "response",
          "body-not-shown",
        ]);
        expect(JSON.stringify(events)).not.toContain(CANARY);
        expect(JSON.stringify(events)).not.toContain(PASSWORD);
      }),
  );

  effectTest(
    "the control: the same answer to a request the adapter did not send is traced with its body",
    () =>
      Effect.gen(function* () {
        const events: TraceEvent[] = [];
        const fake = createFakeStorage();
        const { baseUrl } = yield* storageListener(fake);
        asJson(fake, BODY);
        const response = yield* Effect.flatMap(HttpClient.HttpClient, (http) =>
          http.get(`${baseUrl}${AT}`, { headers: { AccessKey: PASSWORD } }),
        ).pipe(
          Effect.provide(tracedStorageHttp((event) => events.push(event))),
        );
        expect(response.status).toBe(200);
        expect(JSON.stringify(events)).toContain(CANARY);
      }),
  );

  effectTest(
    "a write's bytes are not in the trace either, and a read beside it stays unshown",
    () =>
      Effect.gen(function* () {
        const events: TraceEvent[] = [];
        const { marker } = yield* zoneMarkerOverListener(undefined, (event) =>
          events.push(event),
        );
        yield* marker.write(ACCESS, bytesOf(`{"note":"${CANARY}"}`));
        yield* marker.read(ACCESS);
        expect(events.filter((event) => event.kind === "request")).toHaveLength(
          2,
        );
        expect(JSON.stringify(events)).not.toContain(CANARY);
      }),
  );

  effectTest(
    "a listing is traced without its body: no name of a stored file is in the trace, and the control shows one",
    () =>
      Effect.gen(function* () {
        const events: TraceEvent[] = [];
        const { fake, assets, baseUrl } = yield* zoneMarkerOverListener(
          undefined,
          (event) => events.push(event),
        );
        const secret = bytesOf("x");
        fake.state.zones.get(ZONE)?.files.set(`${CANARY}.txt`, {
          bytes: secret,
          checksum: sha256Of(secret),
        });
        const listed = yield* assets.list(ACCESS, ownsName);
        expect(listed.map((asset) => `${asset.path}`)).toContain(
          `${CANARY}.txt`,
        );
        expect(events.map((event) => event.kind)).toContain("body-not-shown");
        expect(JSON.stringify(events)).not.toContain(CANARY);
        // The control: the same listing asked for outside the adapter.
        const control: TraceEvent[] = [];
        yield* Effect.flatMap(HttpClient.HttpClient, (http) =>
          http.get(`${baseUrl}/${ZONE}/`, { headers: { AccessKey: PASSWORD } }),
        ).pipe(
          Effect.provide(tracedStorageHttp((event) => control.push(event))),
        );
        expect(JSON.stringify(control)).toContain(CANARY);
      }),
  );
});

describe("the marker's bytes are in no failure", () => {
  /** How often the canary is in a failure, however it is printed. */
  const count = (failure: unknown): number =>
    [JSON.stringify(failure), Bun.inspect(failure), String(failure)].filter(
      (text) => text.includes(CANARY) || text.includes("424242"),
    ).length;

  /** The plan of a sync over the listener's ports and a tree held in memory. */
  const planned = (fake: FakeStorage) =>
    Effect.gen(function* () {
      const { marker, assets } = yield* zoneMarkerOverListener(fake);
      const tree = new MemoryAssetTree();
      tree.plantFile("/work/assets/index.html", "a page");
      const layer = Layer.mergeAll(
        Layer.succeed(ZoneMarker, marker),
        Layer.succeed(StoredAssets, assets),
        Layer.succeed(LocalAssets, memoryLocalAssets(tree)),
      );
      return {
        layer,
        plan: Effect.provide(
          planZoneSync(
            ACCESS,
            assetsDirectoryForTest("/work", "assets"),
            SCRIPT,
          ),
          layer,
        ),
      };
    });

  const rows: ReadonlyArray<
    readonly [
      what: string,
      bytes: Uint8Array,
      becomes: ZoneMarkerUnreadable | ZoneMarkedForAnother,
    ]
  > = [
    [
      "a file that is no marker",
      bytesOf(`{"version":1,"script":"${CANARY}"}`),
      new ZoneMarkerUnreadable({ zone: ACCESS.zone }),
    ],
    [
      "a file longer than a marker is read",
      bytesOf(CANARY.repeat(200)),
      new ZoneMarkerUnreadable({ zone: ACCESS.zone }),
    ],
    [
      "a marker of another script",
      bytesOf('{"version":1,"script":424242}\n'),
      new ZoneMarkedForAnother({ zone: ACCESS.zone, script: SCRIPT }),
    ],
  ];

  for (const [what, bytes, becomes] of rows) {
    effectTest(`${what}: the refusal holds nothing of it`, () =>
      Effect.gen(function* () {
        const fake = createFakeStorage();
        plant(fake, bytes);
        const { plan } = yield* planned(fake);
        const failure = yield* Effect.flip(plan);
        expect(failure).toEqual(becomes);
        expect(count(failure)).toBe(0);
        // One request, the marker's: the zone was not listed.
        expect(fake.log.map((entry) => entry.method)).toEqual(["GET"]);
      }),
    );
  }

  effectTest(
    "a marker's write that fails, with the marker's bytes in the answer: SyncStopped holds nothing of them",
    () =>
      Effect.gen(function* () {
        const fake = createFakeStorage();
        fake.state.zones.get(ZONE)?.files.clear();
        const { layer, plan } = yield* planned(fake);
        fake.faults.push({
          method: "PUT",
          path: AT,
          status: 500,
          body: CANARY,
        });
        const failure = yield* Effect.flip(
          Effect.provide(
            carryOutSync(yield* plan, { consented: false }),
            layer,
          ),
        );
        expect(failure).toMatchObject({ _tag: "SyncStopped", accepted: [] });
        expect(count(failure)).toBe(0);
      }),
  );

  test("the control: a failure that kept the file is counted, however it is printed", () => {
    const kept = Object.assign(
      new ZoneMarkerUnreadable({ zone: ACCESS.zone }),
      { content: `{"note":"${CANARY}"}` },
    );
    expect(count(kept)).toBeGreaterThan(0);
    expect(count({ _tag: "ZoneMarkedForAnother", other: 424242 })).toBe(2);
  });
});
