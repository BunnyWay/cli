import { settledOnce } from "@bunny.net/effect-kit/api";
import { HttpClient } from "@effect/platform";
import { Effect, Layer } from "effect";
import { fsLocalAssets } from "./adapters/fs-local-assets.ts";
import { httpStoredAssets } from "./adapters/http-stored-assets.ts";
import type { StorageEndpoint } from "./domain/endpoint.ts";
import type { StorageEndpointRefused } from "./domain/failures.ts";
import { LocalAssets } from "./ports/local-assets.ts";
import { StoredAssets } from "./ports/stored-assets.ts";

/** The port of the storage context that reaches the storage hosts. */
export type StorageServices = StoredAssets;

/**
 * `StoredAssets` over the storage hosts. `endpoint` says where storage is
 * reached in this run, or why it may not be; a refusal is the failure of
 * whichever operation asked, so the layer itself cannot fail.
 *
 * It is asked on first use and once per run: its answer or its refusal is
 * kept for every use after that, concurrent first uses ask once between
 * them, and a first use interrupted from outside keeps nothing
 * (`settledOnce`, as the account's credential is kept).
 */
export const storageLayer = <R>(
  endpoint: Effect.Effect<StorageEndpoint, StorageEndpointRefused, R>,
): Layer.Layer<StorageServices, never, R | HttpClient.HttpClient> =>
  Layer.effect(
    StoredAssets,
    Effect.gen(function* () {
      const context = yield* Effect.context<R>();
      const http = yield* HttpClient.HttpClient;
      const asked = yield* settledOnce(Effect.provide(endpoint, context));
      return httpStoredAssets(asked, http);
    }),
  );

/** `LocalAssets` on this machine's file system. Its own layer: it needs no endpoint. */
export const localAssetsLayer: Layer.Layer<LocalAssets> = Layer.succeed(
  LocalAssets,
  fsLocalAssets(),
);
