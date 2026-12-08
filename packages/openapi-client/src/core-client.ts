import createClient from "openapi-fetch";
import type { paths } from "./generated/core.d.ts";
import {
  authMiddleware,
  type ClientOptions,
  resolveBaseUrl,
} from "./middleware.ts";

/**
 * Undocumented endpoints not present in the generated OpenAPI spec.
 * Intersected with `paths` so the typed client can call them.
 */
type CustomPaths = {
  /** Public. The coordinates of the edge POP that served the request, and the caller's country by IP. */
  "/tools/latlng": {
    get: {
      responses: {
        200: {
          content: {
            "application/json": {
              lat: number;
              lng: number;
              pop?: string;
              country?: string;
            };
          };
        };
      };
    };
  };
  "/user": {
    get: {
      responses: {
        200: {
          content: {
            "application/json": {
              Id: string;
              AccountId: string;
              Email: string;
              FirstName: string;
              LastName: string;
              Roles: string[];
            };
          };
        };
      };
    };
  };
};

/** Create a type-safe client for the bunny.net Core API (CDN, DNS, storage zones, billing). */
export function createCoreClient(options: ClientOptions) {
  const client = createClient<paths & CustomPaths>({
    baseUrl: resolveBaseUrl(options),
  });
  client.use(authMiddleware(options));
  return client;
}
