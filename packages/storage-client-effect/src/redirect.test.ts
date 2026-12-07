import { afterAll, describe, expect, test } from "bun:test";
import { Effect, Either, Option, Redacted, Stream } from "effect";
import { make } from "./index.ts";
import { guardedHttp } from "./testing/guarded.ts";

/**
 * What the transport does with a redirect, measured: the client follows
 * as the transport does (the owner's ruling, 2026-12-03) and adds nothing.
 * These rows are facts about the platform's fetch client under Bun, kept
 * so that a change of either is seen. Every `Location` is a loopback
 * address: the loopback guard sees a request's first hop only.
 */

const KEY = "zone-password-canary-9b1e";
const SHA = "A".repeat(64);

interface Hop {
  readonly method: string;
  readonly key: string | null;
  readonly body: string;
}

const open: Array<{ stop: (force: boolean) => unknown }> = [];
afterAll(() => {
  for (const one of open) one.stop(true);
});

/** Two listeners: the first answers `status` with a `Location` on the second, the second answers 200. Each records what it received. */
const pair = (status: number) => {
  const first: Hop[] = [];
  const second: Hop[] = [];
  const record = (into: Hop[]) => async (request: Request) => {
    into.push({
      method: request.method,
      key: request.headers.get("accesskey"),
      body: await request.text(),
    });
  };
  const target = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      await record(second)(request);
      return request.method === "GET"
        ? Response.json([])
        : new Response(null, { status: 200 });
    },
  });
  const origin = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      await record(first)(request);
      const { pathname } = new URL(request.url);
      return new Response(null, {
        status,
        headers: { Location: `http://127.0.0.1:${target.port}${pathname}` },
      });
    },
  });
  open.push(target, origin);
  return { first, second, base: new URL(`http://127.0.0.1:${origin.port}`) };
};

const run = <A, E>(
  base: URL,
  use: (
    client: Effect.Effect.Success<ReturnType<typeof make>>,
  ) => Effect.Effect<A, E>,
) =>
  Effect.runPromise(
    Effect.either(
      Effect.flatMap(
        make({ base, zone: "z", accessKey: Redacted.make(KEY) }),
        use,
      ),
    ).pipe(Effect.provide(guardedHttp)),
  );

const streamed = () =>
  Stream.fromIterable([
    new TextEncoder().encode("first "),
    new TextEncoder().encode("second"),
  ]);

describe("a streamed upload answered with a redirect", () => {
  test.each([
    301, 302, 307, 308,
  ])("%i: the upload fails as unreachable; the first host had the key and the whole body, the second nothing", async (status) => {
    const p = pair(status);
    const answered = await run(p.base, (c) =>
      c.upload("a.txt", streamed(), { sha256: SHA }),
    );
    expect(Either.isLeft(answered) && answered.left).toMatchObject({
      _tag: "StorageClientUnreachable",
    });
    expect(p.first).toEqual([
      { method: "PUT", key: KEY, body: "first second" },
    ]);
    expect(p.second).toEqual([]);
  });

  test("303: the upload becomes a GET to the second host, with the key, and that host's success is the answer. Nothing was uploaded there", async () => {
    const p = pair(303);
    const answered = await run(p.base, (c) =>
      c.upload("a.txt", streamed(), { sha256: SHA }),
    );
    // "Accepted" is all the client says, which is why nothing counts as uploaded until a listing shows it.
    expect(answered).toEqual(Either.right({ _tag: "Accepted" }));
    expect(p.first).toEqual([
      { method: "PUT", key: KEY, body: "first second" },
    ]);
    expect(p.second).toEqual([{ method: "GET", key: KEY, body: "" }]);
  });
});

describe("a listing and a deletion answered with a redirect", () => {
  test.each([
    301, 302, 303, 307, 308,
  ])("%i: both are followed, and the key goes to the second host", async (status) => {
    const listing = pair(status);
    expect(await run(listing.base, (c) => c.list(Option.none()))).toEqual(
      Either.right([]),
    );
    expect(listing.second).toEqual([{ method: "GET", key: KEY, body: "" }]);

    const removal = pair(status);
    expect(await run(removal.base, (c) => c.remove("a.txt"))).toEqual(
      Either.right({ _tag: "Accepted" }),
    );
    // Measured: only 303 turns the DELETE into a GET; 301, 302, 307 and 308 keep it, so the second host is asked to delete.
    expect(removal.second).toEqual([
      { method: status === 303 ? "GET" : "DELETE", key: KEY, body: "" },
    ]);
  });
});

describe("a download answered with a redirect", () => {
  test.each([
    301, 302, 303, 307, 308,
  ])("%i: it is followed as a GET, the key goes to the second host, and that host's body is the answer", async (status) => {
    const p = pair(status);
    const answered = await run(p.base, (c) =>
      c.download("a.txt", { limit: 16 }),
    );
    // The second listener answers every GET with an empty JSON array: those two bytes are what the download hands back.
    expect(answered).toEqual(Either.right(new TextEncoder().encode("[]")));
    expect(p.first).toEqual([{ method: "GET", key: KEY, body: "" }]);
    expect(p.second).toEqual([{ method: "GET", key: KEY, body: "" }]);
  });

  test("the limit is applied to the body of the host that answered last", async () => {
    const p = pair(302);
    expect(
      await run(p.base, (c) => c.download("a.txt", { limit: 1 })),
    ).toMatchObject(Either.left({ _tag: "StorageClientAnswerUnread" }));
    expect(p.second).toEqual([{ method: "GET", key: KEY, body: "" }]);
  });
});

describe("redirects that go round", () => {
  test("end as unreachable, after a bounded number of requests that each carried the key", async () => {
    const seen: Array<string | null> = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        seen.push(request.headers.get("accesskey"));
        return new Response(null, {
          status: 302,
          headers: { Location: request.url },
        });
      },
    });
    open.push(server);
    const answered = await run(
      new URL(`http://127.0.0.1:${server.port}`),
      (c) => c.list(Option.none()),
    );
    expect(Either.isLeft(answered) && answered.left).toMatchObject({
      _tag: "StorageClientUnreachable",
    });
    expect(seen.length).toBeGreaterThan(1);
    expect(seen.length).toBeLessThan(200);
    expect(new Set(seen)).toEqual(new Set([KEY]));
  });

  test("end a download the same way", async () => {
    const seen: Array<string | null> = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        seen.push(request.headers.get("accesskey"));
        return new Response(null, {
          status: 302,
          headers: { Location: request.url },
        });
      },
    });
    open.push(server);
    const answered = await run(
      new URL(`http://127.0.0.1:${server.port}`),
      (c) => c.download("a.txt", { limit: 16 }),
    );
    expect(Either.isLeft(answered) && answered.left).toMatchObject({
      _tag: "StorageClientUnreachable",
    });
    expect(seen.length).toBeGreaterThan(1);
    expect(seen.length).toBeLessThan(200);
    expect(new Set(seen)).toEqual(new Set([KEY]));
  });
});
