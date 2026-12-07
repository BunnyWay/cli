import { bunnyHttpClient } from "@bunny.net/effect-kit/api";
import { fakeApi } from "@bunny.net/effect-kit/testing";
import {
  isLoopback,
  NotLoopback,
} from "@bunny.net/storage-client-effect/testing";
import type { HttpClient } from "@effect/platform";
import { Context, Effect, Either, Layer, Option, type Scope } from "effect";
import {
  type StorageEndpoint,
  storageEndpointFrom,
} from "../storage/domain/endpoint.ts";
import type { StorageEndpointRefused } from "../storage/domain/failures.ts";
import { storageLayer } from "../storage/live.ts";
import {
  StoredAssets,
  type StoredAssetsService,
} from "../storage/ports/stored-assets.ts";
import { createFakeStorage, type FakeStorage } from "./fake-api/storage.ts";

/**
 * **The loopback helper of the storage context's tests.** A test that
 * builds the HTTP adapter, the storage layer or a storage client builds it
 * through this file: the client's table of hosts is production's, and only
 * a transport behind the guard refuses them. The boundary test fails a
 * storage test that builds one without it.
 */

// What the guard refuses with, handed on so that a test of this helper need not import the client.
export { NotLoopback };

const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return "an address that is not a URL";
  }
};

/**
 * The CLI's own transport (`bunnyHttpClient`, which rebuilds each request
 * it sends), behind a guard that fails a request to any host but a
 * loopback literal before anything is sent. The guard sees a request's
 * first hop: a redirect is followed inside the native `fetch`, so a test's
 * redirects name loopback themselves.
 */
export const guardedStorageHttp: Layer.Layer<HttpClient.HttpClient> =
  bunnyHttpClient({
    userAgent: "scripting-storage-test/0.0.0",
    fetch: (request) =>
      isLoopback(request.url)
        ? globalThis.fetch(request)
        : Promise.reject(new NotLoopback(hostOf(request.url))),
  });

/** The fake storage host behind a listener on the loopback literal, started as the fake API's is and closed with the scope. */
export const storageListener = (
  fake: FakeStorage,
): Effect.Effect<{ readonly baseUrl: string }, never, Scope.Scope> =>
  Effect.map(fakeApi(fake.handle).served, ({ baseUrl }) => ({ baseUrl }));

/**
 * The endpoint that puts a loopback address in place of every region's
 * host, made by the context's own constructor: as a run of the CLI has it
 * with `BUNNYNET_STORAGE_URL` set beside `BUNNYNET_API_URL`.
 */
export const storageEndpointAt = (baseUrl: string): StorageEndpoint =>
  Either.getOrThrow(
    storageEndpointFrom({
      override: Option.some(baseUrl),
      apiElsewhere: Option.some("variable"),
    }),
  );

/** `StoredAssets` over the HTTP adapter and the guarded transport, with the endpoint a test hands in: the storage layer, as a command would build it. */
export const guardedStoredAssets = <R>(
  endpoint: Effect.Effect<StorageEndpoint, StorageEndpointRefused, R>,
): Effect.Effect<StoredAssetsService, never, R | Scope.Scope> =>
  Effect.map(
    Layer.build(Layer.provide(storageLayer(endpoint), guardedStorageHttp)),
    (services) => Context.get(services, StoredAssets),
  );

export interface StoredAssetsOverListener {
  /** The fake storage host: its store, its request log, its faults. */
  readonly fake: FakeStorage;
  /** The HTTP adapter, over the guarded transport and the fake's listener. */
  readonly assets: StoredAssetsService;
  /** The listener's address. */
  readonly baseUrl: string;
}

/** The HTTP adapter over a fake storage host on its own loopback listener: the host given, or a fresh one each time the effect is run. */
export const storedAssetsOverListener = (
  given?: FakeStorage,
): Effect.Effect<StoredAssetsOverListener, never, Scope.Scope> =>
  Effect.gen(function* () {
    const fake = given ?? createFakeStorage();
    const { baseUrl } = yield* storageListener(fake);
    const assets = yield* guardedStoredAssets(
      Effect.succeed(storageEndpointAt(baseUrl)),
    );
    return { fake, assets, baseUrl };
  });
