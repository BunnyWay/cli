import type { HttpClient } from "@effect/platform";
import { Effect, type Layer, type Scope } from "effect";
import { bunnyHttpClient, type TraceEvent } from "../api/transport.ts";

/** A fake API: it reads the request it is sent, body included, and answers. */
export type FakeApiHandler = (request: Request) => Response | Promise<Response>;

export interface FakeApiMount {
  /** The base URL to give each client. */
  readonly baseUrl: string;
  /** The kit's own transport, pointed at the fake. */
  readonly http: Layer.Layer<HttpClient.HttpClient>;
}

export interface FakeApiOptions {
  readonly userAgent?: string;
  readonly trace?: (event: TraceEvent) => void;
}

export interface FakeApi {
  /** The handler called directly: no socket, same transport layer. */
  readonly inMemory: Effect.Effect<FakeApiMount>;
  /** The handler behind a loopback socket, closed with the scope. */
  readonly served: Effect.Effect<FakeApiMount, never, Scope.Scope>;
}

const TEST_USER_AGENT = "effect-kit-test/0.0.0";

/**
 * Mount one handler two ways, so an adapter's contract runs through the
 * real transport both without a socket and over one.
 */
export const fakeApi = (
  handler: FakeApiHandler,
  options: FakeApiOptions = {},
): FakeApi => {
  const userAgent = options.userAgent ?? TEST_USER_AGENT;
  return {
    inMemory: Effect.sync(() => ({
      // A reserved name: nothing resolves it, and nothing is asked to.
      baseUrl: "http://fake-api.test",
      http: bunnyHttpClient({
        userAgent,
        trace: options.trace,
        fetch: async (request) => handler(request),
      }),
    })),
    served: Effect.map(
      Effect.acquireRelease(
        Effect.sync(() =>
          Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handler }),
        ),
        (server) => Effect.promise(() => server.stop(true)),
      ),
      (server) => ({
        baseUrl: `http://127.0.0.1:${server.port}`,
        http: bunnyHttpClient({ userAgent, trace: options.trace }),
      }),
    ),
  };
};
