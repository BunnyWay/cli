import {
  BunnyCore,
  type BunnyCoreService,
} from "@bunny.net/api-client-effect-core";
import type {
  BunnyCredentials,
  ClientOptions,
} from "@bunny.net/api-client-effect-runtime";
import type { HttpClient } from "@effect/platform";
import { Effect } from "effect";

/** The generated operations the storage context calls, by the name the client gives them and a failure reports them under. */
export const OPERATIONS = {
  listZones: "storageZonePublicIndexAll",
  readZone: "storageZonePublicIndex",
  addZone: "storageZonePublicAdd",
} as const satisfies Record<string, keyof BunnyCoreService>;

/**
 * The core client as the storage context uses it: the three operations on
 * storage zones as the generated client has them, under the names the
 * adapter knows them by, and none it does not call. The context's own:
 * the pull-zone context builds another reduced client, of its own
 * operations, and neither imports the other's.
 */
export type StorageCoreApiService = {
  readonly [K in keyof typeof OPERATIONS]: BunnyCoreService[(typeof OPERATIONS)[K]];
};

/** Builds the service for one host, the way a generated client does. */
export const StorageCoreApi = {
  make: (
    options: ClientOptions = {},
  ): Effect.Effect<
    StorageCoreApiService,
    never,
    HttpClient.HttpClient | BunnyCredentials
  > =>
    Effect.map(BunnyCore.make(options), (generated) => ({
      listZones: generated[OPERATIONS.listZones],
      readZone: generated[OPERATIONS.readZone],
      addZone: generated[OPERATIONS.addZone],
    })),
};
