import {
  type ApiAccess,
  apiClient,
  type CredentialFailure,
  settledOnce,
} from "@bunny.net/effect-kit/api";
import { HttpClient } from "@effect/platform";
import { Context, Effect, Layer } from "effect";
import { StorageCoreApi } from "./adapters/core-api.ts";
import { coreStorageZones } from "./adapters/core-storage-zones.ts";
import { fsLocalAssets } from "./adapters/fs-local-assets.ts";
import { httpStoredAssets } from "./adapters/http-stored-assets.ts";
import { httpZoneMarker } from "./adapters/http-zone-marker.ts";
import type { StorageEndpoint } from "./domain/endpoint.ts";
import type { StorageEndpointRefused } from "./domain/failures.ts";
import { LocalAssets } from "./ports/local-assets.ts";
import { StorageZones } from "./ports/storage-zones.ts";
import { StoredAssets } from "./ports/stored-assets.ts";
import { ZoneMarker } from "./ports/zone-marker.ts";

/** The ports of the storage context that reach the storage hosts. */
export type StorageServices = StoredAssets | ZoneMarker;

/**
 * `StoredAssets` and `ZoneMarker` over the storage hosts, from one
 * endpoint. `endpoint` says where storage is reached in this run, or why
 * it may not be; a refusal is the failure of whichever operation asked, so
 * the layer itself cannot fail.
 *
 * It is asked on first use and once per run, by whichever port is used
 * first: its answer or its refusal is kept for every use of either port
 * after that, concurrent first uses ask once between them, and a first use
 * interrupted from outside keeps nothing (`settledOnce`, as the account's
 * credential is kept).
 */
export const storageLayer = <R>(
  endpoint: Effect.Effect<StorageEndpoint, StorageEndpointRefused, R>,
): Layer.Layer<StorageServices, never, R | HttpClient.HttpClient> =>
  Layer.effectContext(
    Effect.gen(function* () {
      const context = yield* Effect.context<R>();
      const http = yield* HttpClient.HttpClient;
      const asked = yield* settledOnce(Effect.provide(endpoint, context));
      return Context.make(StoredAssets, httpStoredAssets(asked, http)).pipe(
        Context.add(ZoneMarker, httpZoneMarker(asked, http)),
      );
    }),
  );

/** `LocalAssets` on this machine's file system. Its own layer: it needs no endpoint. */
export const localAssetsLayer: Layer.Layer<LocalAssets> = Layer.succeed(
  LocalAssets,
  fsLocalAssets(),
);

/**
 * `StorageZones` over the bunny.net API: the one port of the storage
 * context that speaks to the account's API and not to a storage host. A
 * layer of its own for that reason: it takes the account's access, where
 * `storageLayer` takes a storage endpoint, and neither is given the
 * other's credential. As with the other API layers, the credential is not
 * asked for until the port is first used.
 */
export const storageZonesLayer = <R>(
  access: Effect.Effect<ApiAccess, CredentialFailure, R>,
): Layer.Layer<StorageZones, never, R | HttpClient.HttpClient> =>
  Layer.effect(
    StorageZones,
    Effect.map(apiClient(StorageCoreApi, access), coreStorageZones),
  );
