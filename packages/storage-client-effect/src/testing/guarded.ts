import { FetchHttpClient, type HttpClient } from "@effect/platform";
import { Layer } from "effect";

/** The hosts a test may send a request to: loopback literals, and nothing that has to be resolved. */
const LOOPBACK = new Set(["127.0.0.1", "[::1]"]);

/** Whether a request's first hop is to a loopback literal. A redirect is followed inside the native `fetch` and is not seen here: a test's redirects name loopback themselves. */
export const isLoopback = (url: string): boolean => {
  try {
    return LOOPBACK.has(new URL(url).hostname);
  } catch {
    return false;
  }
};

/** What was refused, kept so that a test can assert that nothing was. */
export class NotLoopback extends Error {
  constructor(readonly host: string) {
    super(`A test sent a request to ${host}, which is not a loopback address.`);
  }
}

const guardedFetch: typeof fetch = Object.assign(
  (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    if (!isLoopback(url)) {
      let host = "an address that is not a URL";
      try {
        host = new URL(url).host;
      } catch {
        // Kept as it is.
      }
      throw new NotLoopback(host);
    }
    return fetch(input, init);
  },
  { preconnect: fetch.preconnect },
);

/**
 * The transport of every test that builds a storage client: the platform's
 * fetch client, behind a guard that fails a request to any host but a
 * loopback literal. The client's own table is nine production hosts, so a
 * test that forgot to hand it a loopback base would otherwise send a
 * password out.
 */
export const guardedHttp: Layer.Layer<HttpClient.HttpClient> =
  FetchHttpClient.layer.pipe(
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, guardedFetch)),
  );
