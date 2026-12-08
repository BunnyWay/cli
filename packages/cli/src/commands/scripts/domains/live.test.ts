import { describe, expect } from "bun:test";
import { effectTest } from "@bunny.net/effect-kit/testing";
import { Effect } from "effect";
import { TlsProbe } from "@/core/effect/tls-probe.ts";
import { TlsProbeLive } from "./live.ts";

/**
 * The live probe, on loopback. These hold the wrapper and two of the old
 * function's three answers; they do not hold every wording it matches, and
 * the second depends on what this Bun says when a TLS handshake meets a
 * plain HTTP server (measured on Bun 1.4.4: `EPROTO`).
 */

const probe = (hostname: string) =>
  Effect.flatMap(TlsProbe, (tls) => tls.probe(hostname)).pipe(
    Effect.provide(TlsProbeLive),
  );

describe("the live TLS probe", () => {
  effectTest("a port nothing listens on is unreachable", () =>
    Effect.gen(function* () {
      const server = Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch: () => new Response(""),
      });
      const port = server.port;
      yield* Effect.promise(() => server.stop(true));
      expect(yield* probe(`127.0.0.1:${port}`)).toBe("unreachable");
    }),
  );

  effectTest("a server that does not speak TLS is a bad certificate", () =>
    Effect.gen(function* () {
      const server = yield* Effect.acquireRelease(
        Effect.sync(() =>
          Bun.serve({
            port: 0,
            hostname: "127.0.0.1",
            fetch: () => new Response("plain"),
          }),
        ),
        (running) => Effect.promise(() => running.stop(true)),
      );
      expect(yield* probe(`127.0.0.1:${server.port}`)).toBe("bad-certificate");
    }),
  );
});
