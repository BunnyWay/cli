/**
 * Recorded answers from the real API, and an `Api` adapter that serves them.
 *
 * `pnpm record` writes one cassette per GET it sends (secrets scrubbed) to
 * `packages/catalogue/test/recordings`. Tests replay them through the
 * generated clients, so the shapes a test sees are the API's, not ones a
 * test invented.
 */
import { Effect, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { apiLive } from "../api.ts";
import { clientLayer } from "../operation.ts";

export interface Cassette {
  /** Catalogue command id: `pullzones.get`. */
  readonly command: string;
  readonly operationId: string;
  readonly client: "core" | "compute" | "database";
  readonly request: {
    readonly method: "GET";
    /** URL path, as sent: `/pullzone/123`. */
    readonly path: string;
    readonly query?: Readonly<Record<string, string>>;
  };
  readonly response: {
    readonly status: number;
    /** A JSON value, or the text when the API answered with something else. */
    readonly body: unknown;
    readonly json: boolean;
  };
  /** Day of recording, `YYYY-MM-DD`. */
  readonly recordedAt: string;
  /** A long list was cut to its first few items: where, and how many there were. */
  readonly truncated?: { readonly at: string; readonly from: number };
}

const sameQuery = (a: Readonly<Record<string, string>> | undefined, b: Readonly<Record<string, string>>) => {
  const left = Object.entries(a ?? {}).sort();
  const right = Object.entries(b).sort();

  return JSON.stringify(left) === JSON.stringify(right);
};

/**
 * The cassette for a request: the same method and path, and the same query
 * when one recorded for that path has it. Otherwise the first for the path.
 */
export const findCassette = (
  cassettes: ReadonlyArray<Cassette>,
  method: string,
  path: string,
  query: Readonly<Record<string, string>> = {},
): Cassette | undefined => {
  const candidates = cassettes.filter(
    (cassette) => cassette.request.method === method && cassette.request.path === path,
  );

  return candidates.find((cassette) => sameQuery(cassette.request.query, query)) ?? candidates[0];
};

/** A cassette's answer as a web `Response`. */
export const cassetteResponse = (cassette: Cassette) => {
  const { status, body, json } = cassette.response;
  const empty = status === 204 || body === undefined || body === null;

  return new Response(empty ? null : json ? JSON.stringify(body) : String(body), {
    status,
    headers: { "content-type": json ? "application/json" : "text/plain" },
  });
};

/** An HTTP transport that answers from cassettes. A request no cassette covers is a defect, never a network call. */
export const replayTransport = (cassettes: ReadonlyArray<Cassette>): Layer.Layer<HttpClient.HttpClient> =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request, url) => {
      const cassette = findCassette(cassettes, request.method, url.pathname, Object.fromEntries(url.searchParams));
      if (!cassette) {
        return Effect.die(new Error(`No recording for ${request.method} ${url.pathname}. Run \`pnpm record\`.`));
      }

      return Effect.succeed(HttpClientResponse.fromWeb(request, cassetteResponse(cassette)));
    }),
  );

/** The `Api` port over the generated clients, answered from cassettes. Responses are decoded as in a real run. */
export const apiReplay = (cassettes: ReadonlyArray<Cassette>) =>
  Layer.provideMerge(apiLive, clientLayer("replay", { http: replayTransport(cassettes) }));
