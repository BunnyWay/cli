import { afterEach, beforeEach, describe, expect, spyOn } from "bun:test";
import { effectTest } from "@bunny.net/effect-kit/testing";
import { Effect } from "effect";
import { logger } from "@/core/logger.ts";
import { VERSION } from "@/core/version.ts";
import { Account } from "./account.ts";
import { accountAccess, BUNNY_API_URL } from "./credential.ts";
import { edgeLayer } from "./layer.ts";

/**
 * `edgeLayer` as a command gets it: that `Account` asks with the run's own
 * credential, at the run's own address and through the run's own
 * transport, and that the configuration is resolved once between them.
 *
 * The one request of this file goes to a listener of its own on
 * 127.0.0.1, named by `BUNNYNET_API_URL` as a run names another API
 * address. The test reads the address the edge resolved, and stops unless
 * it is the listener's, before it lets `Account` send anything.
 */
const NAMES = [
  "BUNNYNET_API_KEY",
  "BUNNYNET_API_URL",
  "BUNNY_API_KEY",
] as const;
let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]));
  for (const name of NAMES) delete process.env[name];
});

afterEach(() => {
  for (const name of NAMES) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

/** An invented key and an invented account id. */
const KEY = "edge-layer-test-key-not-a-real-one";
const ACCOUNT_ID = "edge-layer-test-account";
const EMAIL = "CANARY-someone@example.com";

interface Received {
  readonly method: string;
  readonly path: string;
  readonly accessKey: string | null;
  readonly userAgent: string | null;
}

describe("edgeLayer", () => {
  effectTest(
    "Account asks GET /user where the credential says, with its key, through the edge's transport, once; the configuration is resolved once for both",
    () =>
      Effect.gen(function* () {
        const received: Received[] = [];
        const listener = yield* Effect.acquireRelease(
          Effect.sync(() =>
            Bun.serve({
              hostname: "127.0.0.1",
              port: 0,
              fetch: (request) => {
                received.push({
                  method: request.method,
                  path: new URL(request.url).pathname,
                  accessKey: request.headers.get("AccessKey"),
                  userAgent: request.headers.get("User-Agent"),
                });
                return Response.json({ AccountId: ACCOUNT_ID, Email: EMAIL });
              },
            }),
          ),
          (server) => Effect.promise(() => server.stop(true)),
        );
        const address = `http://127.0.0.1:${listener.port}`;
        process.env.BUNNYNET_API_URL = address;
        const debug = spyOn(logger, "debug").mockImplementation(() => {});
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => debug.mockRestore()),
        );

        const ids = yield* Effect.gen(function* () {
          // Building the edge resolved nothing and sent nothing.
          expect(debug).toHaveBeenCalledTimes(0);
          const access = yield* accountAccess(BUNNY_API_URL);
          // Nothing is sent unless the edge resolved the listener's address.
          if (access.baseUrl !== address) {
            return yield* Effect.die(
              `the edge resolved ${access.baseUrl}, not the test's listener`,
            );
          }
          expect(received).toEqual([]);
          const account = yield* Account;
          const first: string = yield* account.id;
          const second: string = yield* account.id;
          return [first, second];
        }).pipe(
          Effect.provide(
            edgeLayer({
              profile: "default",
              apiKey: KEY,
              verbose: true,
              output: "text",
            }),
          ),
        );

        expect(ids).toEqual([ACCOUNT_ID, ACCOUNT_ID]);
        expect(received).toEqual([
          {
            method: "GET",
            path: "/user",
            accessKey: KEY,
            userAgent: `bunny-cli/${VERSION}`,
          },
        ]);
        const lines = debug.mock.calls.map(([message]) => message);
        // One line for the key, then the transport's lines for the one request: its answer's body is not shown.
        expect(lines).toEqual([
          "API key loaded from --api-key flag",
          `→ GET ${address}/user`,
          "← 200 OK",
          "← Body: not shown",
        ]);
        expect(lines.join("\n")).not.toContain("CANARY");
      }),
  );
});
