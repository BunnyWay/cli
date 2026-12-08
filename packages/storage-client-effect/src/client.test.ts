import { afterAll, describe, expect, test } from "bun:test";
import {
  HttpClient,
  HttpClientError,
  HttpClientRequest,
} from "@effect/platform";
import {
  Effect,
  Either,
  Layer,
  Option,
  Redacted,
  Stream,
  Tracer,
} from "effect";
import {
  type DownloadFailure,
  LISTING_LIMIT,
  type ListFailure,
  make,
  type SegmentRefusal,
  type StorageClient,
  StorageClientAnswerUnread,
  type StorageClientFailure,
  StorageClientNotFound,
  StorageClientPathRefused,
  StorageClientRejected,
  StorageClientUnauthorized,
  StorageClientUnreachable,
  type UploadFailure,
} from "./index.ts";
import { guardedHttp } from "./testing/guarded.ts";

/**
 * The client against a listener of this file's own, on loopback, through
 * the platform's fetch client behind the loopback guard. The package
 * imports nothing of the workspace, in its tests too.
 *
 * The request shapes are held to what `@bunny.net/storage-sdk` 0.3.1 sends
 * (`dist/lib.js`), written out here by hand and not by running the SDK.
 */

const KEY = "zone-password-canary-7f3a";
const ZONE = "my-zone";

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly headers: Record<string, string>;
  readonly body: string;
}

type Answer = (request: Request, seen: Seen) => Response | Promise<Response>;

/** A listener that records what it is sent and answers as it is told. */
const listener = (answer: Answer) => {
  const seen: Seen[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url);
      const entry: Seen = {
        method: request.method,
        path: `${url.pathname}${url.search}`,
        headers: Object.fromEntries(request.headers),
        body: await request.clone().text(),
      };
      seen.push(entry);
      return answer(request, entry);
    },
  });
  return {
    seen,
    base: new URL(`http://127.0.0.1:${server.port}`),
    port: server.port,
    stop: () => server.stop(true),
  };
};

const open: Array<{ stop: () => unknown }> = [];
afterAll(() => {
  for (const one of open) one.stop();
});
const served = (answer: Answer) => {
  const one = listener(answer);
  open.push(one);
  return one;
};

const client = (base: URL, zone = ZONE) =>
  make({ base, zone, accessKey: Redacted.make(KEY) });

const run = <A, E>(
  base: URL,
  use: (
    c: Effect.Effect.Success<ReturnType<typeof client>>,
  ) => Effect.Effect<A, E>,
  zone = ZONE,
) =>
  Effect.runPromise(
    Effect.either(Effect.flatMap(client(base, zone), use)).pipe(
      Effect.provide(guardedHttp),
    ),
  );

const bytes = (text: string) => Stream.make(new TextEncoder().encode(text));
const SHA = "A".repeat(64);
const ok = () => new Response(null, { status: 201 });

describe("the requests, as the SDK sends them", () => {
  test("list: GET of the directory with a trailing slash, the key, and JSON asked for", async () => {
    const s = served(() => Response.json([]));
    await run(s.base, (c) => c.list(Option.some("a/b")));
    await run(s.base, (c) => c.list(Option.none()));
    expect(s.seen.map((seen) => [seen.method, seen.path])).toEqual([
      ["GET", `/${ZONE}/a/b/`],
      ["GET", `/${ZONE}/`],
    ]);
    for (const seen of s.seen) {
      expect(seen.headers.accesskey).toBe(KEY);
      expect(seen.headers.accept).toBe("application/json");
    }
  });

  test("upload: PUT of the path, octet-stream, the checksum as given, the body's bytes", async () => {
    const s = served(ok);
    const answered = await run(s.base, (c) =>
      c.upload("a/index.html", bytes("<p>hi</p>"), { sha256: SHA }),
    );
    expect(answered).toEqual(Either.right({ _tag: "Accepted" }));
    expect(s.seen).toHaveLength(1);
    expect(s.seen[0]).toMatchObject({
      method: "PUT",
      path: `/${ZONE}/a/index.html`,
      body: "<p>hi</p>",
    });
    expect(s.seen[0]?.headers).toMatchObject({
      accesskey: KEY,
      checksum: SHA,
      "content-type": "application/octet-stream",
    });
  });

  test("remove: DELETE of the path, with the key and no trailing slash", async () => {
    const s = served(ok);
    expect(await run(s.base, (c) => c.remove("a/old.css"))).toEqual(
      Either.right({ _tag: "Accepted" }),
    );
    expect(s.seen[0]).toMatchObject({
      method: "DELETE",
      path: `/${ZONE}/a/old.css`,
    });
    expect(s.seen[0]?.headers.accesskey).toBe(KEY);
  });

  test("download: GET of the path, with the key, no trailing slash, no body, and nothing else the client set", async () => {
    const s = served(() => new Response("held"));
    const answered = await run(s.base, (c) =>
      c.download("a/assets.json", { limit: 16 }),
    );
    expect(answered).toEqual(Either.right(new TextEncoder().encode("held")));
    // Whole: the key is the one header the client sets, and the others are the runtime's own for any request.
    expect(s.seen).toEqual([
      {
        method: "GET",
        path: `/${ZONE}/a/assets.json`,
        headers: {
          accesskey: KEY,
          accept: "*/*",
          "accept-encoding": "gzip, deflate, br, zstd",
          connection: "keep-alive",
          host: `127.0.0.1:${s.port}`,
          "user-agent": `Bun/${Bun.version}`,
        },
        body: "",
      },
    ]);
  });

  test.each([
    ["a space", "a b.txt", "a%20b.txt"],
    ["a percent sign", "100%.txt", "100%25.txt"],
    ["a plus", "a+b.txt", "a%2Bb.txt"],
    ["a hash", "a#b.txt", "a%23b.txt"],
    ["a question mark", "a?b.txt", "a%3Fb.txt"],
    ["a letter outside ASCII", "café.txt", "caf%C3%A9.txt"],
  ])("a name with %s is one encoded segment, on every operation", async (_what, name, encoded) => {
    const s = served((request) =>
      request.method === "GET" ? Response.json([]) : ok(),
    );
    await run(s.base, (c) =>
      c.upload(`d/${name}`, bytes("x"), { sha256: SHA }),
    );
    await run(s.base, (c) => c.remove(`d/${name}`));
    await run(s.base, (c) => c.list(Option.some(name)));
    await run(s.base, (c) => c.download(`d/${name}`, { limit: 16 }));
    expect(s.seen.map((seen) => [seen.method, seen.path])).toEqual([
      ["PUT", `/${ZONE}/d/${encoded}`],
      ["DELETE", `/${ZONE}/d/${encoded}`],
      ["GET", `/${ZONE}/${encoded}/`],
      ["GET", `/${ZONE}/d/${encoded}`],
    ]);
  });
});

describe("a listing", () => {
  const entry = (extra: Record<string, unknown> = {}) => ({
    Guid: "g",
    UserId: "u",
    LastChanged: "2026-01-01T00:00:00.000",
    DateCreated: "2026-01-01T00:00:00.000",
    StorageZoneName: ZONE,
    Path: `/${ZONE}/`,
    ObjectName: "index.html",
    Length: 9,
    StorageZoneId: 1,
    IsDirectory: false,
    ServerId: 1,
    Checksum: SHA,
    ReplicatedZones: null,
    ContentType: "",
    ...extra,
  });

  test("four fields of each entry are read, and what else an entry holds cannot fail it", async () => {
    const s = served(() =>
      Response.json([
        entry({ LastChanged: 12, ReplicatedZones: ["x"], Unknown: { a: 1 } }),
        entry({
          ObjectName: "img",
          IsDirectory: true,
          Checksum: null,
          Length: 0,
        }),
      ]),
    );
    expect(await run(s.base, (c) => c.list(Option.none()))).toEqual(
      Either.right([
        {
          ObjectName: "index.html",
          IsDirectory: false,
          Length: 9,
          Checksum: SHA,
        },
        { ObjectName: "img", IsDirectory: true, Length: 0, Checksum: null },
      ]),
    );
  });

  test.each([
    ["not JSON", () => new Response("<html>")],
    ["not an array", () => Response.json({ Message: "no" })],
    [
      "an entry with no name",
      () => Response.json([entry({ ObjectName: undefined })]),
    ],
    ["a length that is text", () => Response.json([entry({ Length: "9" })])],
  ])("a success that is %s is an answer that could not be read, and says nothing of what it held", async (_what, answer) => {
    const s = served(answer);
    const answered = await run(s.base, (c) => c.list(Option.none()));
    expect(answered).toEqual(Either.left(new StorageClientAnswerUnread()));
  });

  test("a listing that is valid JSON and one byte longer than the limit is not read; the same one byte shorter is", async () => {
    const padded = (length: number) => `[${" ".repeat(length - 2)}]`;
    const over = served(() => new Response(padded(LISTING_LIMIT + 1)));
    expect(await run(over.base, (c) => c.list(Option.none()))).toEqual(
      Either.left(new StorageClientAnswerUnread()),
    );
    const under = served(() => new Response(padded(LISTING_LIMIT - 1)));
    expect(await run(under.base, (c) => c.list(Option.none()))).toEqual(
      Either.right([]),
    );
  });

  test("a listing that never ends is given up on once the limit is passed, and the answer is closed", async () => {
    let sent = 0;
    let cancelled = false;
    const chunk = new Uint8Array(1024 * 1024).fill(32);
    const s = served(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull: (controller) => {
              // Bounded here too, so that a client that never stops reading fails on the count below and not on a timeout.
              if (sent >= LISTING_LIMIT * 8) {
                controller.close();
                return;
              }
              sent += chunk.length;
              controller.enqueue(chunk);
            },
            cancel: () => {
              cancelled = true;
            },
          }),
        ),
    );
    expect(await run(s.base, (c) => c.list(Option.none()))).toEqual(
      Either.left(new StorageClientAnswerUnread()),
    );
    // It stopped reading: far less than an endless body was asked for.
    expect(sent).toBeLessThan(LISTING_LIMIT * 4);
    await Bun.sleep(50);
    expect(cancelled).toBe(true);
  });

  test("a body of exactly the limit is read", async () => {
    const padding = " ".repeat(LISTING_LIMIT - 2);
    const s = served(() => new Response(`[${padding}]`));
    expect(await run(s.base, (c) => c.list(Option.none()))).toEqual(
      Either.right([]),
    );
  });
});

describe("a download", () => {
  const LIMIT = 4096;
  const filled = (length: number) => new Uint8Array(length).fill(120);

  test.each([
    ["an empty body", 0],
    ["one byte under the limit", LIMIT - 1],
    ["exactly the limit", LIMIT],
  ])("%s is read, whole", async (_what, length) => {
    const s = served(() => new Response(filled(length)));
    expect(await run(s.base, (c) => c.download("a", { limit: LIMIT }))).toEqual(
      Either.right(filled(length)),
    );
  });

  test("one byte over the limit is not read, and the failure says nothing of what the body held", async () => {
    const s = served(() => new Response(filled(LIMIT + 1)));
    expect(await run(s.base, (c) => c.download("a", { limit: LIMIT }))).toEqual(
      Either.left(new StorageClientAnswerUnread()),
    );
  });

  test("the limit is the caller's: the same body is read under one limit and not under another", async () => {
    const s = served(() => new Response(filled(10)));
    expect(await run(s.base, (c) => c.download("a", { limit: 10 }))).toEqual(
      Either.right(filled(10)),
    );
    expect(await run(s.base, (c) => c.download("a", { limit: 9 }))).toEqual(
      Either.left(new StorageClientAnswerUnread()),
    );
    expect(await run(s.base, (c) => c.download("a", { limit: 0 }))).toEqual(
      Either.left(new StorageClientAnswerUnread()),
    );
  });

  test("a limit that is not a number reads nothing", async () => {
    const s = served(() => new Response(null));
    expect(
      await run(s.base, (c) => c.download("a", { limit: Number.NaN })),
    ).toEqual(Either.left(new StorageClientAnswerUnread()));
  });

  test("a body sent in many small chunks is read in their order", async () => {
    const s = served(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start: async (controller) => {
              for (const part of ["one ", "two ", "three"]) {
                controller.enqueue(new TextEncoder().encode(part));
                await Bun.sleep(5);
              }
              controller.close();
            },
          }),
        ),
    );
    const answered = await run(s.base, (c) => c.download("a", { limit: 64 }));
    expect(answered).toEqual(
      Either.right(new TextEncoder().encode("one two three")),
    );
  });

  test("a body that never ends is given up on once the limit is passed, and the answer is closed", async () => {
    let sent = 0;
    let cancelled = false;
    const chunk = new Uint8Array(64 * 1024).fill(32);
    // Bounded here too, so that a client that never stops reading fails on the count below and not on a timeout.
    const most = 64 * 1024 * 1024;
    const s = served(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull: (controller) => {
              if (sent >= most) {
                controller.close();
                return;
              }
              sent += chunk.length;
              controller.enqueue(chunk);
            },
            cancel: () => {
              cancelled = true;
            },
          }),
        ),
    );
    expect(await run(s.base, (c) => c.download("a", { limit: LIMIT }))).toEqual(
      Either.left(new StorageClientAnswerUnread()),
    );
    // It stopped reading: far less than the listener would have sent.
    expect(sent).toBeLessThan(most / 4);
    for (let waited = 0; waited < 40 && !cancelled; waited += 1) {
      await Bun.sleep(25);
    }
    expect(cancelled).toBe(true);
  });

  test("a file that is not there is not found, as a 404 is on every operation; an empty file is not that", async () => {
    const missing = served(() => new Response("no such file", { status: 404 }));
    expect(
      await run(missing.base, (c) => c.download("a", { limit: LIMIT })),
    ).toEqual(Either.left(new StorageClientNotFound()));
    const empty = served(() => new Response(null, { status: 200 }));
    expect(
      await run(empty.base, (c) => c.download("a", { limit: LIMIT })),
    ).toEqual(Either.right(new Uint8Array(0)));
  });
});

/** The four operations against one base, their answers as one list. */
const onEach = async (
  base: URL,
): Promise<
  ReadonlyArray<Either.Either<unknown, ListFailure | DownloadFailure>>
> => [
  await run(base, (c) => c.list(Option.none())),
  await run(base, (c) => c.upload("a", bytes("x"), { sha256: SHA })),
  await run(base, (c) => c.remove("a")),
  await run(base, (c) => c.download("a", { limit: 16 })),
];

/** Every tag of the union with the status that gives it: the last test of this block holds that no status gives a tag outside it. */
const BY_STATUS: ReadonlyArray<readonly [number, StorageClientFailure]> = [
  [401, new StorageClientUnauthorized()],
  [404, new StorageClientNotFound()],
  [400, new StorageClientRejected({ status: 400 })],
  [403, new StorageClientRejected({ status: 403 })],
  [500, new StorageClientRejected({ status: 500 })],
  [503, new StorageClientRejected({ status: 503 })],
];

describe("the failures", () => {
  test.each(
    BY_STATUS,
  )("status %i, on each operation", async (status, failure) => {
    const s = served(
      () =>
        new Response(`{"Message":"${KEY} leaked by the server"}`, { status }),
    );
    expect(await run(s.base, (c) => c.list(Option.none()))).toEqual(
      Either.left(failure),
    );
    expect(
      await run(s.base, (c) => c.upload("a", bytes("x"), { sha256: SHA })),
    ).toEqual(Either.left(failure));
    expect(await run(s.base, (c) => c.remove("a"))).toEqual(
      Either.left(failure),
    );
    expect(await run(s.base, (c) => c.download("a", { limit: 16 }))).toEqual(
      Either.left(failure),
    );
  });

  test("a host that does not answer is unreachable, with a code that is a word", async () => {
    const s = served(ok);
    const base = s.base;
    s.stop();
    for (const answered of await onEach(base)) {
      expect(Either.isLeft(answered) && answered.left._tag).toBe(
        "StorageClientUnreachable",
      );
      expect(
        Either.isLeft(answered) &&
          answered.left._tag === "StorageClientUnreachable" &&
          /^[A-Z0-9_]{1,40}$/.test(answered.left.code),
      ).toBe(true);
    }
  });

  test("the key is in no failure, serialised or inspected; the control is a failure that kept the transport's cause", async () => {
    const dead = served(ok);
    dead.stop();
    const refusing = served(() => new Response(KEY, { status: 500 }));
    const failures: unknown[] = [];
    for (const base of [dead.base, refusing.base]) {
      for (const answered of await onEach(base)) {
        if (Either.isLeft(answered)) failures.push(answered.left);
      }
    }
    // A download whose body is the key itself, read whole under one limit and too long for another: only the second is a failure, and it holds nothing.
    const holding = served(() => new Response(`${KEY}${KEY}`));
    const tooLong = await run(holding.base, (c) =>
      c.download("a", { limit: KEY.length }),
    );
    expect(tooLong).toEqual(Either.left(new StorageClientAnswerUnread()));
    if (Either.isLeft(tooLong)) failures.push(tooLong.left);
    failures.push(
      ...BY_STATUS.map(([, failure]) => failure),
      new StorageClientAnswerUnread(),
      new StorageClientPathRefused({ reason: "empty" }),
      new StorageClientUnreachable({ code: "ECONNREFUSED" }),
    );
    expect(failures.length).toBeGreaterThan(10);
    const count = (value: unknown) =>
      `${JSON.stringify(value)}${Bun.inspect(value, { depth: 10 })}`.split(KEY)
        .length - 1;
    for (const failure of failures)
      expect([failure, count(failure)]).toEqual([failure, 0]);
    // What a transport error holds: the request, with its headers. A failure that kept it would be counted.
    const kept = {
      _tag: "Kept",
      cause: { request: { headers: { accesskey: KEY } } },
    };
    expect(count(kept)).toBeGreaterThan(0);
  });

  test("each of sixteen statuses that are not a success gives its own failure, whole: only 401 is unauthorized and only 404 is not found", async () => {
    for (const status of [
      400, 401, 402, 403, 404, 405, 409, 410, 418, 429, 500, 501, 502, 503, 504,
      599,
    ]) {
      const s = served(() => new Response(null, { status }));
      const expected =
        status === 401
          ? new StorageClientUnauthorized()
          : status === 404
            ? new StorageClientNotFound()
            : new StorageClientRejected({ status });
      expect([status, await run(s.base, (c) => c.remove("a"))]).toEqual([
        status,
        Either.left(expected),
      ]);
    }
  });

  test("a download answers the same sixteen statuses the same way, whole, whatever the body under them", async () => {
    for (const status of [
      400, 401, 402, 403, 404, 405, 409, 410, 418, 429, 500, 501, 502, 503, 504,
      599,
    ]) {
      const s = served(() => new Response(`${KEY} in a refusal`, { status }));
      const expected =
        status === 401
          ? new StorageClientUnauthorized()
          : status === 404
            ? new StorageClientNotFound()
            : new StorageClientRejected({ status });
      expect([
        status,
        await run(s.base, (c) => c.download("a", { limit: 4096 })),
      ]).toEqual([status, Either.left(expected)]);
    }
  });

  test("an answer whose body is not read is closed when the operation ends: a refusal with an endless body is cancelled", async () => {
    let cancelled = false;
    const chunk = new Uint8Array(64 * 1024);
    const s = served(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull: (controller) => {
              controller.enqueue(chunk);
            },
            cancel: () => {
              cancelled = true;
            },
          }),
          { status: 500 },
        ),
    );
    expect(await run(s.base, (c) => c.remove("a"))).toEqual(
      Either.left(new StorageClientRejected({ status: 500 })),
    );
    for (let waited = 0; waited < 40 && !cancelled; waited += 1) {
      await Bun.sleep(25);
    }
    expect(cancelled).toBe(true);
  });
});

describe("what is refused before any request", () => {
  const refused = (reason: SegmentRefusal) =>
    Either.left(new StorageClientPathRefused({ reason }));

  test.each<[string, SegmentRefusal]>([
    ["", "empty"],
    ["/", "empty"],
    ["a/", "empty"],
    ["/a", "empty"],
    ["a//b", "empty"],
    [".", "dot"],
    ["a/../b", "dot"],
    ["a/./b", "dot"],
    ["a\\b", "separator"],
    ["a\nb", "invisible-character"],
    [`a${String.fromCodePoint(0x202e)}b`, "invisible-character"],
    [`a${String.fromCodePoint(0x200b)}`, "invisible-character"],
    [`a${String.fromCharCode(0xd800)}b`, "ill-formed"],
    [String.fromCharCode(0xdc00), "ill-formed"],
  ])("the path %p (%s): upload, remove and download send nothing", async (path, reason) => {
    const s = served(ok);
    expect(await run(s.base, (c) => c.download(path, { limit: 16 }))).toEqual(
      refused(reason),
    );
    expect(
      await run(s.base, (c) => c.upload(path, bytes("x"), { sha256: SHA })),
    ).toEqual(refused(reason));
    expect(await run(s.base, (c) => c.remove(path))).toEqual(refused(reason));
    expect(s.seen).toEqual([]);
  });

  test.each<[string, SegmentRefusal]>([
    ["..", "dot"],
    ["", "empty"],
    ["a/b", "separator"],
    ["a\\b", "separator"],
  ])("a zone named %p is refused on every operation, and nothing is sent", async (zone, reason) => {
    const s = served(ok);
    expect(await run(s.base, (c) => c.list(Option.none()), zone)).toEqual(
      refused(reason),
    );
    expect(await run(s.base, (c) => c.remove("a"), zone)).toEqual(
      refused(reason),
    );
    expect(
      await run(s.base, (c) => c.download("a", { limit: 16 }), zone),
    ).toEqual(refused(reason));
    expect(
      await run(
        s.base,
        (c) => c.upload("a", bytes("x"), { sha256: SHA }),
        zone,
      ),
    ).toEqual(refused(reason));
    expect(s.seen).toEqual([]);
  });

  test("the root is listed with none; an empty directory name is refused", async () => {
    const s = served(() => Response.json([]));
    expect(await run(s.base, (c) => c.list(Option.some("")))).toEqual(
      refused("empty"),
    );
    expect(s.seen).toEqual([]);
  });
});

describe("a body that fails", () => {
  class LocalFileGone {
    readonly _tag = "LocalFileGone";
  }

  test("is the upload's failure, as it failed: never a storage failure", async () => {
    const s = served(ok);
    const body = Stream.concat(bytes("half"), Stream.fail(new LocalFileGone()));
    const answered = await run(s.base, (c) =>
      c.upload("a", body, { sha256: SHA }),
    );
    expect(Either.isLeft(answered) && answered.left).toBeInstanceOf(
      LocalFileGone,
    );
  });

  test("a body that dies is a defect of the upload, not storage that could not be reached", async () => {
    const s = served(ok);
    const body = Stream.concat(
      bytes("half"),
      Stream.die("a bug in the reader"),
    );
    const exit = await Effect.runPromiseExit(
      Effect.flatMap(client(s.base), (c) =>
        c.upload("a", body, { sha256: SHA }),
      ).pipe(Effect.provide(guardedHttp)),
    );
    expect(JSON.stringify(exit)).toContain('"_tag":"Die"');
    expect(JSON.stringify(exit)).toContain("a bug in the reader");
    expect(JSON.stringify(exit)).not.toContain("StorageClientUnreachable");
  });

  test("a host that answers without reading the body has answered: its answer stands", async () => {
    const s = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      // Answered at once: the body is never read.
      fetch: () => new Response(null, { status: 401 }),
    });
    open.push({ stop: () => s.stop(true) });
    const body = Stream.concat(
      bytes("half"),
      Stream.fromEffect(
        Effect.zipRight(
          Effect.sleep("50 millis"),
          Effect.fail(new LocalFileGone()),
        ),
      ),
    );
    const answered = await run(new URL(`http://127.0.0.1:${s.port}`), (c) =>
      c.upload("a", body, { sha256: SHA }),
    );
    expect(answered).toEqual(Either.left(new StorageClientUnauthorized()));
  });
});

describe("the code of a host that could not be reached", () => {
  /** A transport that fails every request with a cause the test chooses, as the platform's does for a failure to send. */
  const failing = (cause: unknown) =>
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.fail(
          new HttpClientError.RequestError({
            request,
            reason: "Transport",
            cause,
          }),
        ),
      ),
    );
  const codeFor = (cause: unknown) =>
    Effect.runPromise(
      Effect.flip(
        Effect.flatMap(client(new URL("http://127.0.0.1:1")), (c) =>
          c.remove("a"),
        ),
      ).pipe(Effect.provide(failing(cause))),
    );
  const nested = (depth: number, code: string): unknown =>
    depth === 0 ? { code } : { cause: nested(depth - 1, code) };

  test.each<[string, unknown, string]>([
    [
      "the system's code on the cause",
      { code: "ECONNREFUSED" },
      "ECONNREFUSED",
    ],
    ["a code one cause down", nested(1, "ECONNRESET"), "ECONNRESET"],
    ["a code three causes down", nested(3, "ETIMEDOUT"), "ETIMEDOUT"],
    [
      "a code four causes down, further than is looked",
      nested(4, "ETIMEDOUT"),
      "UNKNOWN",
    ],
    [
      "a code with an underscore and digits",
      { code: "ERR_HTTP2_ERROR" },
      "ERR_HTTP2_ERROR",
    ],
    ["a code in lower case", { code: "econnrefused" }, "UNKNOWN"],
    [
      "a code that is a sentence",
      { code: "connect ECONNREFUSED 127.0.0.1:1" },
      "UNKNOWN",
    ],
    ["a code of forty characters", { code: "E".repeat(40) }, "E".repeat(40)],
    ["a code of forty-one", { code: "E".repeat(41) }, "UNKNOWN"],
    ["an empty code", { code: "" }, "UNKNOWN"],
    ["a code that is not text", { code: 111 }, "UNKNOWN"],
    ["no code at all", new Error("boom"), "UNKNOWN"],
    ["nothing", undefined, "UNKNOWN"],
  ])("%s", async (_what, cause, code) => {
    expect(await codeFor(cause)).toEqual(
      new StorageClientUnreachable({ code }),
    );
  });
});

describe("the tracing span", () => {
  /** A tracer that keeps every attribute of every span it is asked for. */
  const recording = () => {
    const attributes: Array<readonly [string, unknown]> = [];
    const names: string[] = [];
    const tracer = Tracer.make({
      span: (name, parent, context, links, startTime, kind) => {
        names.push(name);
        return {
          _tag: "Span",
          name,
          spanId: `span-${names.length}`,
          traceId: "trace",
          parent,
          context,
          status: { _tag: "Started", startTime },
          attributes: new Map(),
          links,
          sampled: true,
          kind,
          end: () => {},
          attribute: (key, value) => {
            attributes.push([key, value]);
          },
          event: () => {},
          addLinks: () => {},
        };
      },
      context: (f) => f(),
    });
    return { tracer, attributes, names };
  };

  test("no span is made for a storage request, so the key is on none; the control is the same header sent without the client", async () => {
    const s = served((request) =>
      request.method === "GET" ? Response.json([]) : ok(),
    );
    const mine = recording();
    await Effect.runPromise(
      Effect.flatMap(client(s.base), (c) =>
        Effect.all([
          c.list(Option.none()),
          c.upload("a", bytes("x"), { sha256: SHA }),
          c.remove("a"),
          c.download("a", { limit: 16 }),
        ]),
      ).pipe(Effect.withTracer(mine.tracer), Effect.provide(guardedHttp)),
    );
    expect(s.seen).toHaveLength(4);
    expect(mine.names).toEqual([]);
    expect(JSON.stringify(mine.attributes)).not.toContain(KEY);

    // The control: the platform's client, asked directly with the same header, records it in clear.
    const control = recording();
    await Effect.runPromise(
      Effect.flatMap(HttpClient.HttpClient, (http) =>
        http.execute(
          HttpClientRequest.get(`${s.base.origin}/x`).pipe(
            HttpClientRequest.setHeader("AccessKey", KEY),
          ),
        ),
      ).pipe(
        Effect.scoped,
        Effect.withTracer(control.tracer),
        Effect.provide(guardedHttp),
      ),
    );
    expect(control.names.length).toBeGreaterThan(0);
    expect(JSON.stringify(control.attributes)).toContain(KEY);
  });
});

describe("what each operation can fail with, as types", () => {
  test("only a listing and a download can answer that the body was not read", () => {
    type FailureOf<Operation> = Operation extends (
      ...args: never[]
    ) => Effect.Effect<unknown, infer E>
      ? E
      : never;
    type Has<Union, Tag> = Tag extends (
      Union extends { _tag: infer T }
        ? T
        : never
    )
      ? true
      : false;
    const list: Has<
      FailureOf<StorageClient["list"]>,
      "StorageClientAnswerUnread"
    > = true;
    const remove: Has<
      FailureOf<StorageClient["remove"]>,
      "StorageClientAnswerUnread"
    > = false;
    const upload: Has<UploadFailure, "StorageClientAnswerUnread"> = false;
    const download: Has<
      FailureOf<StorageClient["download"]>,
      "StorageClientAnswerUnread"
    > = true;
    // A download answers its bytes, and its failures are the listing's: no tag of its own.
    const bytesOf: Effect.Effect.Success<
      ReturnType<StorageClient["download"]>
    > extends Uint8Array
      ? true
      : false = true;
    const same: [DownloadFailure] extends [ListFailure]
      ? [ListFailure] extends [DownloadFailure]
        ? true
        : false
      : false = true;
    expect([list, remove, upload, download, bytesOf, same]).toEqual([
      true,
      false,
      false,
      true,
      true,
      true,
    ]);
  });
});
