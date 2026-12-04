import createClient from "openapi-fetch";
import type { paths } from "./generated/shield.d.ts";
import {
  authMiddleware,
  type ClientOptions,
  resolveBaseUrl,
} from "./middleware.ts";

/** Create a type-safe client for the Bunny Shield API (WAF, DDoS, rate limiting, bot detection). */
export function createShieldClient(options: ClientOptions) {
  const client = createClient<paths>({
    baseUrl: resolveBaseUrl(options),
  });
  client.use(authMiddleware(options));
  return client;
}
