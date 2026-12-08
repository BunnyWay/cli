import type { HttpClient } from "@effect/platform";
import type { Effect } from "effect";
import type { StorageEndpoint } from "../domain/endpoint.ts";
import type { StorageEndpointRefused } from "../domain/failures.ts";
import type { ZoneMarkerService } from "../ports/zone-marker.ts";
import { markerRead, markerWrite } from "./http-stored-assets.ts";

/**
 * `ZoneMarker` over the storage hosts. It imports no storage client: the
 * client is behind `http-stored-assets.ts`, which hands this file the
 * marker's read and write, built over its one client. So the marker goes
 * to the address the files go to, chosen by the same `baseFor`, and
 * swapping the client changes one file.
 */
export const httpZoneMarker = (
  endpoint: Effect.Effect<StorageEndpoint, StorageEndpointRefused>,
  http: HttpClient.HttpClient,
): ZoneMarkerService => ({
  read: markerRead(endpoint, http),
  write: markerWrite(endpoint, http),
});
