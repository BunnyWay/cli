import type { components } from "@bunny.net/openapi-client/generated/magic-containers.d.ts";
import { Effect } from "effect";
import { call } from "@/catalogue/operation.ts";

export type Endpoint = components["schemas"]["EndpointListItem"];

/** The endpoints of a sandbox's app, through the catalogue's Magic Containers client. */
export const listEndpoints = (appId: string) =>
  Effect.map(
    call("sandbox.endpoints.list", { path: { appId } }),
    (answer) =>
      (answer as components["schemas"]["ListEndpointsResponse"]).items ?? [],
  );
