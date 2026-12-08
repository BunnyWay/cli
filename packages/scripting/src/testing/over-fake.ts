import {
  Account,
  type AccountService,
  accountLayer,
  apiClient,
  type TraceEvent,
} from "@bunny.net/effect-kit/api";
import { type FakeApiMount, fakeApi } from "@bunny.net/effect-kit/testing";
import { Context, Effect, Layer, Redacted, type Scope } from "effect";
import { type ScriptingServices, scriptingLayer } from "../live.ts";
import { CoreApi, type CoreApiService } from "../pullzone/adapters/core-api.ts";
import { type PullZoneServices, pullZoneLayer } from "../pullzone/live.ts";
import {
  PullZones,
  type PullZonesService,
} from "../pullzone/ports/pull-zones.ts";
import {
  StorageCoreApi,
  type StorageCoreApiService,
} from "../storage/adapters/core-api.ts";
import { fsLocalAssets } from "../storage/adapters/fs-local-assets.ts";
import { storageZonesLayer } from "../storage/live.ts";
import { LocalAssets } from "../storage/ports/local-assets.ts";
import {
  StorageZones,
  type StorageZonesService,
} from "../storage/ports/storage-zones.ts";
import { StoredAssets } from "../storage/ports/stored-assets.ts";
import { ZoneMarker } from "../storage/ports/zone-marker.ts";
import { createFakeApi, type FakeApi } from "./fake-api/handler.ts";
import { createFakeStorage, type FakeStorage } from "./fake-api/storage.ts";
import { memoryStoredAssets } from "./memory/stored-assets.ts";
import { zoneMarkerOverListener } from "./storage.ts";

/** The key the fake accepts in these tests. */
export const TEST_KEY = "test-key-not-a-real-one";

export interface ScriptingOverFake {
  /** The fake itself: its state, its request log, its faults. */
  readonly fake: FakeApi;
  /**
   * The fake storage host of the same account: its store, and over a
   * loopback socket its request log and its faults. In memory nothing
   * listens: its store is what `StoredAssets` and `ZoneMarker` read and
   * write.
   */
  readonly storage: FakeStorage;
  /**
   * The ports of the three contexts. Scripting, pull zones (their
   * hostnames, and `PullZones`) and `StorageZones` over the real
   * transport and the fake API, on both mounts: `StorageZones` is the
   * storage context's one port that speaks to the account's API.
   * `StoredAssets` and `ZoneMarker` over the fake storage: in memory the in-memory ports over its one store, with no
   * listener and no HTTP adapter; over a loopback socket the HTTP
   * adapters over a second listener, both from one storage layer, its
   * endpoint made by `storageEndpointFrom`. `LocalAssets` is the file
   * system's on both: it reaches the machine, and no fake.
   */
  readonly services: Context.Context<
    | ScriptingServices
    | PullZoneServices
    | StorageZones
    | StoredAssets
    | ZoneMarker
    | LocalAssets
  >;
}

export type Mount = "in memory" | "over a loopback socket";

/**
 * The ports of the three contexts over a fresh fake API and a fresh fake
 * storage host of the same account. The adapters that speak to the
 * account's API (scripting's, pull zones' and `StorageZones`) go to the
 * fake API, mounted one of two ways; `key` is the credential they send,
 * and the fake accepts `TEST_KEY` only. `StoredAssets` and `ZoneMarker` go
 * to the fake storage host, which is another host with another
 * credential: it is never sent `key`, and the API never a zone's password.
 * The two fakes are one account: a storage zone the fake API creates is in
 * the fake storage host's store, with its password.
 */
export const scriptingOverFake = (
  mount: Mount,
  key: string = TEST_KEY,
): Effect.Effect<ScriptingOverFake, never, Scope.Scope> =>
  Effect.gen(function* () {
    const storage = createFakeStorage();
    const fake = createFakeApi({
      validKeys: [TEST_KEY],
      storage: storage.state,
    });
    const fakeMounts = fakeApi(fake.handle);
    const mounted: FakeApiMount = yield* mount === "in memory"
      ? fakeMounts.inMemory
      : fakeMounts.served;
    const access = Effect.succeed({
      credential: Redacted.make(key),
      baseUrl: mounted.baseUrl,
    });
    const api = yield* Layer.build(
      Layer.provide(
        Layer.mergeAll(
          scriptingLayer(access),
          pullZoneLayer(access),
          storageZonesLayer(access),
        ),
        mounted.http,
      ),
    );
    const { assets, marker } =
      mount === "in memory"
        ? memoryStoredAssets(storage.state)
        : yield* zoneMarkerOverListener(storage);
    const services = api.pipe(
      Context.add(StoredAssets, assets),
      Context.add(ZoneMarker, marker),
      Context.add(LocalAssets, fsLocalAssets()),
    );
    return { fake, storage, services };
  });

export interface StorageZonesOverFake {
  /** The fake API: its state, its request log, its faults. */
  readonly fake: FakeApi;
  /** The fake storage host of the same account: a zone the fake API creates is in its store. */
  readonly storage: FakeStorage;
  /** The mount's address, as a traced request line shows it. */
  readonly baseUrl: string;
  /** Every event the transport traced, in order, as `--verbose` would be told them. */
  readonly events: ReadonlyArray<TraceEvent>;
  /** The adapter of `StorageZones`, from the context's own layer. */
  readonly zones: StorageZonesService;
  /**
   * The generated operations the adapter calls, over the same transport
   * and with nothing around them: no `untracedBodies`, no failure mapped.
   * For a control: what a trace and a failure hold when nothing covers
   * them.
   */
  readonly bare: Effect.Effect<StorageCoreApiService>;
}

/**
 * The adapter of `StorageZones` over a fresh fake API, mounted one of two
 * ways, on a transport that reports every exchange: for the adapter's own
 * test, which looks at what a trace holds. The test builds no transport
 * and no layer of its own: this is where both are built, on the kit's
 * mount of the fake, whose address is the only one a request goes to.
 */
export const storageZonesOverFake = (
  mount: Mount,
): Effect.Effect<StorageZonesOverFake, never, Scope.Scope> =>
  Effect.gen(function* () {
    const storage = createFakeStorage();
    const fake = createFakeApi({
      validKeys: [TEST_KEY],
      storage: storage.state,
    });
    const events: TraceEvent[] = [];
    const fakeMounts = fakeApi(fake.handle, {
      trace: (event) => events.push(event),
    });
    const mounted: FakeApiMount = yield* mount === "in memory"
      ? fakeMounts.inMemory
      : fakeMounts.served;
    const access = Effect.succeed({
      credential: Redacted.make(TEST_KEY),
      baseUrl: mounted.baseUrl,
    });
    const services = yield* Layer.build(
      Layer.provide(storageZonesLayer(access), mounted.http),
    );
    const bare = yield* Effect.provide(
      apiClient(StorageCoreApi, access),
      mounted.http,
    );
    return {
      fake,
      storage,
      baseUrl: mounted.baseUrl,
      events,
      zones: Context.get(services, StorageZones),
      bare,
    };
  });

export interface PullZonesOverFake {
  /** The fake API: its state, its request log, its faults. */
  readonly fake: FakeApi;
  /** The mount's address, as a traced request line shows it. */
  readonly baseUrl: string;
  /** Every event the transport traced, in order, as `--verbose` would be told them. */
  readonly events: ReadonlyArray<TraceEvent>;
  /** The adapter of `PullZones`, from the context's own layer. */
  readonly zones: PullZonesService;
  /**
   * The context's core client, over the same transport and with nothing
   * around its operations: no `untracedBodies`, no failure mapped. For a
   * control: what a trace and a failure hold when nothing covers them.
   */
  readonly bare: Effect.Effect<CoreApiService>;
}

/**
 * The adapter of `PullZones` over a fresh fake API, mounted one of two
 * ways, on a transport that reports every exchange: for the adapter's own
 * test, which looks at what a trace holds. The test builds no transport
 * and no layer of its own: this is where both are built, on the kit's
 * mount of the fake, whose address is the only one a request goes to.
 */
export const pullZonesOverFake = (
  mount: Mount,
): Effect.Effect<PullZonesOverFake, never, Scope.Scope> =>
  Effect.gen(function* () {
    const fake = createFakeApi({ validKeys: [TEST_KEY] });
    const events: TraceEvent[] = [];
    const fakeMounts = fakeApi(fake.handle, {
      trace: (event) => events.push(event),
    });
    const mounted: FakeApiMount = yield* mount === "in memory"
      ? fakeMounts.inMemory
      : fakeMounts.served;
    const access = Effect.succeed({
      credential: Redacted.make(TEST_KEY),
      baseUrl: mounted.baseUrl,
    });
    const services = yield* Layer.build(
      Layer.provide(pullZoneLayer(access), mounted.http),
    );
    const bare = yield* Effect.provide(
      apiClient(CoreApi, access),
      mounted.http,
    );
    return {
      fake,
      baseUrl: mounted.baseUrl,
      events,
      zones: Context.get(services, PullZones),
      bare,
    };
  });

export interface AccountOverFake {
  /** The fake API: its state, its request log, its faults, the keys it accepts. */
  readonly fake: FakeApi;
  /** Every event the transport traced, in order, as `--verbose` would be told them. */
  readonly events: ReadonlyArray<TraceEvent>;
  /** The kit's live `Account`, asking the fake. */
  readonly account: AccountService;
}

/**
 * The kit's live `Account` over a fresh fake API, mounted one of two
 * ways, on a transport that reports every exchange. This is what holds
 * the fake's `GET /user` to the kit's hand-declared operation: the
 * route's answer is typed by hand, and no generated schema decodes it.
 * `key` is the credential sent; the fake accepts `TEST_KEY` only.
 */
export const accountOverFake = (
  mount: Mount,
  key: string = TEST_KEY,
): Effect.Effect<AccountOverFake, never, Scope.Scope> =>
  Effect.gen(function* () {
    const fake = createFakeApi({ validKeys: [TEST_KEY] });
    const events: TraceEvent[] = [];
    const fakeMounts = fakeApi(fake.handle, {
      trace: (event) => events.push(event),
    });
    const mounted: FakeApiMount = yield* mount === "in memory"
      ? fakeMounts.inMemory
      : fakeMounts.served;
    const services = yield* Layer.build(
      Layer.provide(
        accountLayer(
          Effect.succeed({
            credential: Redacted.make(key),
            baseUrl: mounted.baseUrl,
          }),
        ),
        mounted.http,
      ),
    );
    return { fake, events, account: Context.get(services, Account) };
  });

export const MOUNTS: ReadonlyArray<Mount> = [
  "in memory",
  "over a loopback socket",
];
