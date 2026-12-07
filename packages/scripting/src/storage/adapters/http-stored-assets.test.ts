import { describe, expect, test } from "bun:test";
import { effectTest, runEffect } from "@bunny.net/effect-kit/testing";
import {
  type Accepted,
  type ListFailure,
  type RemoveFailure,
  type StorageClient,
  StorageClientAnswerUnread,
  StorageClientNotFound,
  StorageClientPathRefused,
  StorageClientRejected,
  StorageClientUnauthorized,
  StorageClientUnreachable,
  segmentRefusal,
  segmentsOf,
  type UploadFailure,
} from "@bunny.net/storage-client-effect";
import {
  Cause,
  Data,
  Deferred,
  Effect,
  Either,
  Exit,
  Fiber,
  Option,
  Redacted,
  Stream,
} from "effect";
import {
  createFakeStorage,
  type FakeStorage,
  sha256Of,
} from "../../testing/fake-api/storage.ts";
import {
  guardedStoredAssets,
  storageEndpointAt,
  storageListener,
  storedAssetsOverListener,
} from "../../testing/storage.ts";
import {
  regionCodeFrom,
  type StorageAccess,
  zoneNameFrom,
  zonePasswordFrom,
} from "../domain/access.ts";
import { type LocalAsset, ownsName } from "../domain/asset.ts";
import {
  type AssetPath,
  assetPathFrom,
  assetSegmentFrom,
} from "../domain/asset-path.ts";
import {
  type StorageEndpoint,
  storageEndpointFrom,
} from "../domain/endpoint.ts";
import {
  StorageAnswerUnread,
  StorageEndpointRefused,
  type StorageFailure,
  StorageRefused,
  StorageUnreachable,
  ZonePasswordRefused,
} from "../domain/failures.ts";
import { sha256From } from "../domain/sha256.ts";
import type { StoredAssetsService } from "../ports/stored-assets.ts";
import { storedAssetsOver } from "./http-stored-assets.ts";

/**
 * The HTTP adapter of `StoredAssets`, over the fake storage host's own
 * listener and the CLI's transport behind the loopback guard, both built
 * by the helper (`testing/storage.ts`). What the port promises is in its
 * contract; here is what is the adapter's alone: how it maps what the
 * client answers, what the transport does with a redirect, and how the
 * layer asks for its endpoint.
 */

const ZONE = "assets";
const PASSWORD = createFakeStorage().state.zones.get(ZONE)?.password ?? "";

const ACCESS: StorageAccess = {
  region: Option.getOrThrow(regionCodeFrom("DE")),
  zone: Either.getOrThrow(zoneNameFrom(ZONE)),
  password: zonePasswordFrom(Redacted.make(PASSWORD)),
};

const path = (text: string): AssetPath =>
  Either.getOrThrow(assetPathFrom(text));

const bytesOf = (content: string) => new TextEncoder().encode(content);

const assetOf = (text: string, content: string): LocalAsset => ({
  path: path(text),
  length: bytesOf(content).length,
  sha256: Option.getOrThrow(sha256From(sha256Of(bytesOf(content)))),
});

const upload = (assets: StoredAssetsService, text: string, content: string) =>
  assets.upload(ACCESS, assetOf(text, content), Stream.make(bytesOf(content)));

type Operation = "list" | "upload" | "remove";

/** The three operations, each as an effect that answers what the port answers. */
const operations = (
  assets: StoredAssetsService,
): Record<Operation, Effect.Effect<unknown, StorageFailure>> => ({
  list: Effect.map(assets.list(ACCESS, ownsName), (found) =>
    found.map((asset) => `${asset.path}`),
  ),
  upload: upload(assets, "new.txt", "new"),
  remove: assets.remove(ACCESS, path("index.html")),
});

const OPERATIONS: ReadonlyArray<Operation> = ["list", "upload", "remove"];

/** What a fault on the host is put on, for each operation. */
const faultOn = (
  fake: FakeStorage,
  operation: Operation | "list below",
  status: number,
): void => {
  const at = {
    list: { method: "GET", path: `/${ZONE}/` },
    "list below": { method: "GET", path: `/${ZONE}/img/` },
    upload: { method: "PUT", path: `/${ZONE}/new.txt` },
    remove: { method: "DELETE", path: `/${ZONE}/index.html` },
  }[operation];
  fake.faults.push({ ...at, status, body: `{"Message":"${PASSWORD}"}` });
};

const refusedPassword = new ZonePasswordRefused({ zone: ACCESS.zone });

describe("the adapter's mapping, over the storage listener: what each status becomes, compared whole", () => {
  const rows: ReadonlyArray<
    readonly [status: number, becomes: StorageFailure]
  > = [
    [401, refusedPassword],
    [403, refusedPassword],
    [400, new StorageRefused({ status: 400 })],
    [402, new StorageRefused({ status: 402 })],
    [429, new StorageRefused({ status: 429 })],
    [500, new StorageRefused({ status: 500 })],
    [503, new StorageRefused({ status: 503 })],
  ];

  for (const [status, becomes] of rows) {
    for (const operation of [...OPERATIONS, "list below"] as const) {
      effectTest(`${status} on ${operation}`, () =>
        Effect.gen(function* () {
          const { fake, assets } = yield* storedAssetsOverListener();
          faultOn(fake, operation, status);
          const failure = yield* Effect.flip(
            operations(assets)[operation === "list below" ? "list" : operation],
          );
          // Whole: a failure that carried a cause, a body or a header would not be equal.
          expect(failure).toEqual(becomes);
          expect(Object.keys(failure).sort()).toEqual(
            Object.keys(becomes).sort(),
          );
          expect(JSON.stringify(failure)).not.toContain(PASSWORD);
        }),
      );
    }
  }

  effectTest(
    "404 on a listing of the root is StorageRefused: a zone always has a root",
    () =>
      Effect.gen(function* () {
        const { fake, assets } = yield* storedAssetsOverListener();
        faultOn(fake, "list", 404);
        expect(yield* Effect.flip(operations(assets).list)).toEqual(
          new StorageRefused({ status: 404 }),
        );
      }),
  );

  effectTest(
    "404 on a listing below the root is a directory that holds nothing: the listing goes on",
    () =>
      Effect.gen(function* () {
        const { fake, assets } = yield* storedAssetsOverListener();
        faultOn(fake, "list below", 404);
        // The seed's files, without the one in the directory that answered 404.
        expect(yield* operations(assets).list).toEqual([
          "index.html",
          "legacy.txt",
        ]);
        expect(fake.log.map((entry) => [entry.path, entry.status])).toEqual([
          [`/${ZONE}/`, 200],
          [`/${ZONE}/img/`, 404],
          [`/${ZONE}/empty/`, 200],
        ]);
      }),
  );

  effectTest("404 on an upload is StorageRefused", () =>
    Effect.gen(function* () {
      const { fake, assets } = yield* storedAssetsOverListener();
      faultOn(fake, "upload", 404);
      expect(yield* Effect.flip(operations(assets).upload)).toEqual(
        new StorageRefused({ status: 404 }),
      );
    }),
  );

  effectTest("404 on a removal is false: nothing was there", () =>
    Effect.gen(function* () {
      const { fake, assets } = yield* storedAssetsOverListener();
      faultOn(fake, "remove", 404);
      expect(yield* operations(assets).remove).toBe(false);
    }),
  );

  for (const [what, body, contentType] of [
    ["a page", "<html>", "text/html"],
    ["JSON that is no listing", '{"Message":"no"}', "application/json"],
    ["an entry with no name", '[{"IsDirectory":false}]', "application/json"],
  ] as const) {
    effectTest(
      `a listing answered with success and ${what} is StorageAnswerUnread`,
      () =>
        Effect.gen(function* () {
          const { fake, assets } = yield* storedAssetsOverListener();
          fake.faults.push({
            method: "GET",
            path: `/${ZONE}/`,
            status: 200,
            body,
            contentType,
          });
          expect(yield* Effect.flip(operations(assets).list)).toEqual(
            new StorageAnswerUnread(),
          );
        }),
    );
  }

  for (const operation of OPERATIONS) {
    effectTest(
      `a host that does not answer is StorageUnreachable on ${operation}, with a code that is a word`,
      () =>
        Effect.gen(function* () {
          // A listener that was there and is gone: its address answers nothing.
          const { baseUrl } = yield* Effect.scoped(
            storageListener(createFakeStorage()),
          );
          const assets = yield* guardedStoredAssets(
            Effect.succeed(storageEndpointAt(baseUrl)),
          );
          const failure = yield* Effect.flip(operations(assets)[operation]);
          expect(failure._tag).toBe("StorageUnreachable");
          expect(
            failure._tag === "StorageUnreachable" &&
              /^[A-Z0-9_]{1,40}$/.test(failure.code),
          ).toBe(true);
          expect(Object.keys(failure).sort()).toEqual(["_tag", "code"]);
        }),
    );
  }
});

describe("the adapter's mapping, on a planted client: one row per cell of the table", () => {
  /** A storage client that answers each operation with what it is told. */
  const answering = (answer: {
    readonly list: Effect.Effect<never, ListFailure>;
    readonly upload: Effect.Effect<Accepted, UploadFailure>;
    readonly remove: Effect.Effect<Accepted, RemoveFailure>;
  }): StorageClient => ({
    list: () => answer.list,
    upload: () => answer.upload,
    remove: () => answer.remove,
    // No operation of this port downloads: a call here is a defect of the test.
    download: () => Effect.die("download is not used by StoredAssets"),
  });

  const over = (client: StorageClient) =>
    operations(storedAssetsOver(() => Effect.succeed(client)));

  const all = <F extends UploadFailure>(failure: F) =>
    over(
      answering({
        list: Effect.fail(failure),
        upload: Effect.fail(failure),
        remove: Effect.fail(failure),
      }),
    );

  const cells: ReadonlyArray<
    readonly [
      answer: UploadFailure,
      list: StorageFailure,
      upload: StorageFailure,
      remove: StorageFailure | false,
    ]
  > = [
    [
      new StorageClientUnauthorized(),
      refusedPassword,
      refusedPassword,
      refusedPassword,
    ],
    [
      new StorageClientRejected({ status: 403 }),
      refusedPassword,
      refusedPassword,
      refusedPassword,
    ],
    [
      new StorageClientNotFound(),
      new StorageRefused({ status: 404 }),
      new StorageRefused({ status: 404 }),
      false,
    ],
    [
      new StorageClientRejected({ status: 500 }),
      new StorageRefused({ status: 500 }),
      new StorageRefused({ status: 500 }),
      new StorageRefused({ status: 500 }),
    ],
    [
      new StorageClientRejected({ status: 401 }),
      new StorageRefused({ status: 401 }),
      new StorageRefused({ status: 401 }),
      new StorageRefused({ status: 401 }),
    ],
    [
      new StorageClientUnreachable({ code: "ECONNRESET" }),
      new StorageUnreachable({ code: "ECONNRESET" }),
      new StorageUnreachable({ code: "ECONNRESET" }),
      new StorageUnreachable({ code: "ECONNRESET" }),
    ],
  ];

  for (const [answer, list, uploaded, removed] of cells) {
    const named = `${answer._tag}${"status" in answer ? ` ${answer.status}` : ""}`;
    effectTest(`${named}, on each operation`, () =>
      Effect.gen(function* () {
        const run = all(answer);
        expect(yield* Effect.flip(run.list)).toEqual(list);
        expect(yield* Effect.flip(run.upload)).toEqual(uploaded);
        expect(yield* Effect.either(run.remove)).toEqual(
          removed === false ? Either.right(false) : Either.left(removed),
        );
      }),
    );
  }

  effectTest(
    "StorageClientAnswerUnread, which a listing alone can answer",
    () =>
      Effect.gen(function* () {
        const run = over(
          answering({
            list: Effect.fail(new StorageClientAnswerUnread()),
            upload: Effect.succeed({ _tag: "Accepted" }),
            remove: Effect.succeed({ _tag: "Accepted" }),
          }),
        );
        expect(yield* Effect.flip(run.list)).toEqual(new StorageAnswerUnread());
        expect(yield* run.upload).toBeUndefined();
        expect(yield* run.remove).toBe(true);
      }),
  );

  for (const operation of OPERATIONS) {
    effectTest(
      `StorageClientPathRefused on ${operation} is a defect: the context made a path the client will not send`,
      () =>
        Effect.gen(function* () {
          const run = all(new StorageClientPathRefused({ reason: "dot" }));
          const exit = yield* Effect.exit(run[operation]);
          expect(Exit.isFailure(exit) && Cause.isDie(exit.cause)).toBe(true);
          expect(
            Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "",
          ).toContain("refused a path the storage context made (dot)");
        }),
    );
  }

  effectTest(
    "what is answered before any request is that operation's failure, and the client is never asked for",
    () =>
      Effect.gen(function* () {
        const refused = new StorageEndpointRefused({
          reason: { kind: "api-elsewhere", by: "variable" },
        });
        const run = operations(storedAssetsOver(() => Effect.fail(refused)));
        for (const operation of OPERATIONS) {
          expect(yield* Effect.flip(run[operation])).toEqual(refused);
        }
      }),
  );
});

describe("the adapter and the client refuse the same names", () => {
  const point = (code: number) => String.fromCodePoint(code);

  const TEXTS = [
    "index.html",
    "a/b/c.txt",
    "a b.txt",
    ".env",
    "...",
    "a.",
    "",
    "/",
    "a/",
    "/a",
    "a//b",
    ".",
    "..",
    "a/../b",
    "a/./b",
    "a\\b",
    "a/b\\c",
    "a\nb",
    `a${point(0x202e)}b`,
    `a/${point(0x200b)}`,
    `${point(0xfeff)}a`,
    `a${point(0xe0041)}`,
    `a${point(0x7f)}`,
    `a${point(0xa0)}`,
  ];

  test.each(
    TEXTS,
  )("%p: assetPathFrom and the client's own rule answer alike", (text) => {
    const mine = assetPathFrom(text);
    const theirs = segmentsOf(text);
    expect(Either.isRight(mine)).toBe(Either.isRight(theirs));
    expect(Either.isLeft(mine) ? mine.left : "accepted").toBe(
      Either.isLeft(theirs) ? theirs.left : "accepted",
    );
  });

  test("the table holds paths of both sorts", () => {
    const accepted = TEXTS.filter((text) =>
      Either.isRight(assetPathFrom(text)),
    );
    expect(accepted.length).toBeGreaterThan(5);
    expect(TEXTS.length - accepted.length).toBeGreaterThan(10);
  });

  test("a name of any one character is a segment, and a zone's name, to both or to neither", () => {
    const apart: number[] = [];
    let refused = 0;
    for (let code = 0; code <= 0x10ffff; code += 1) {
      const name = `a${point(code)}`;
      const mine = assetSegmentFrom(name);
      const theirs = segmentRefusal(name);
      if (Either.isLeft(mine)) refused += 1;
      const alike =
        (Either.isLeft(mine) ? mine.left : undefined) === theirs &&
        Either.isRight(zoneNameFrom(name)) === (theirs === undefined);
      if (!alike) apart.push(code);
    }
    expect(apart).toEqual([]);
    expect(refused).toBeGreaterThan(200);
  });
});

describe("what the CLI's transport does with a streamed upload, on loopback", () => {
  class LocalFileGone extends Data.TaggedError("LocalFileGone") {}

  /** Two storage hosts: the first answers an upload with a redirect to the second. */
  const redirected = (status: number) =>
    Effect.gen(function* () {
      const first = yield* storedAssetsOverListener();
      const second = createFakeStorage();
      const { baseUrl } = yield* storageListener(second);
      first.fake.faults.push({
        method: "PUT",
        path: `/${ZONE}/new.txt`,
        status,
        location: `${baseUrl}/${ZONE}/new.txt`,
      });
      return { first, second };
    });

  effectTest(
    "answered 307, it fails as unreachable: the first host has the password and the whole body, the second nothing, and nothing is stored",
    () =>
      Effect.gen(function* () {
        const { first, second } = yield* redirected(307);
        expect(
          yield* Effect.flip(upload(first.assets, "new.txt", "new")),
        ).toEqual(new StorageUnreachable({ code: "UNKNOWN" }));
        expect(
          first.fake.log.map((entry) => [
            entry.method,
            entry.accessKey,
            entry.bytes,
          ]),
        ).toEqual([["PUT", PASSWORD, 3]]);
        expect(second.log).toEqual([]);
        for (const fake of [first.fake, second]) {
          expect(fake.state.zones.get(ZONE)?.files.has("new.txt")).toBe(false);
        }
      }),
  );

  effectTest(
    "answered 303, it becomes a GET to the second host, with the password; that host's success is the upload's answer, and nothing is stored",
    () =>
      Effect.gen(function* () {
        const { first, second } = yield* redirected(303);
        second.faults.push({
          method: "GET",
          path: `/${ZONE}/new.txt`,
          status: 200,
        });
        // Accepted, and no file anywhere: what the listing that verifies an upload is for.
        yield* upload(first.assets, "new.txt", "new");
        expect(
          second.log.map((entry) => [entry.method, entry.accessKey]),
        ).toEqual([["GET", PASSWORD]]);
        for (const fake of [first.fake, second]) {
          expect(fake.state.zones.get(ZONE)?.files.has("new.txt")).toBe(false);
        }
        expect(
          (yield* first.assets.list(ACCESS, ownsName)).map(
            (asset) => `${asset.path}`,
          ),
        ).not.toContain("new.txt");
      }),
  );

  effectTest(
    "a body that fails is the upload's failure, as it failed, and nothing is stored",
    () =>
      Effect.gen(function* () {
        const { fake, assets } = yield* storedAssetsOverListener();
        const failure = yield* Effect.flip(
          assets.upload(
            ACCESS,
            assetOf("new.txt", "half and the rest"),
            Stream.concat(
              Stream.make(bytesOf("half")),
              Stream.fail(new LocalFileGone()),
            ),
          ),
        );
        expect(failure).toEqual(new LocalFileGone());
        expect(fake.state.zones.get(ZONE)?.files.has("new.txt")).toBe(false);
      }),
  );

  effectTest(
    "the zone's password goes to the storage host as its AccessKey, on each operation, and to no failure",
    () =>
      Effect.gen(function* () {
        const { fake, assets } = yield* storedAssetsOverListener();
        const run = operations(assets);
        yield* run.list;
        yield* run.upload;
        yield* run.remove;
        expect(fake.log.length).toBeGreaterThan(3);
        expect(new Set(fake.log.map((entry) => entry.accessKey))).toEqual(
          new Set([PASSWORD]),
        );
        expect(fake.log.find((entry) => entry.method === "PUT")).toMatchObject({
          checksum: sha256Of(bytesOf("new")),
          contentType: "application/octet-stream",
          bytes: 3,
        });
      }),
  );
});

describe("the storage layer asks for its endpoint", () => {
  /** An endpoint that counts how often it is asked, and may wait before it answers. */
  const counted = (
    answer: Effect.Effect<StorageEndpoint, StorageEndpointRefused>,
  ) => {
    let asked = 0;
    return {
      asked: () => asked,
      endpoint: Effect.suspend(() => {
        asked += 1;
        return answer;
      }),
    };
  };

  effectTest(
    "not until a port is first used, and once for many uses, also when they are concurrent",
    () =>
      Effect.gen(function* () {
        const fake = createFakeStorage();
        const { baseUrl } = yield* storageListener(fake);
        const one = counted(
          Effect.as(Effect.sleep("5 millis"), storageEndpointAt(baseUrl)),
        );
        const assets = yield* guardedStoredAssets(one.endpoint);
        expect(one.asked()).toBe(0);
        const run = operations(assets);
        yield* Effect.all([run.list, run.list, run.upload, run.remove], {
          concurrency: "unbounded",
        });
        yield* run.list;
        expect(one.asked()).toBe(1);
        expect(fake.log.length).toBeGreaterThan(8);
      }),
  );

  effectTest(
    "a refusal is kept too: every operation fails with it, nothing is sent, and it is asked once",
    () =>
      Effect.gen(function* () {
        const fake = createFakeStorage();
        yield* storageListener(fake);
        const refusal = storageEndpointFrom({
          override: Option.none(),
          apiElsewhere: Option.some("profile"),
        });
        const one = counted(refusal);
        const assets = yield* guardedStoredAssets(one.endpoint);
        const run = operations(assets);
        for (const operation of OPERATIONS) {
          expect(yield* Effect.flip(run[operation])).toEqual(
            new StorageEndpointRefused({
              reason: { kind: "api-elsewhere", by: "profile" },
            }),
          );
        }
        expect(one.asked()).toBe(1);
        expect(fake.log).toEqual([]);
      }),
  );

  test("a first use that is interrupted keeps nothing: the second asks again and is answered", () =>
    runEffect(
      Effect.gen(function* () {
        const fake = createFakeStorage();
        const { baseUrl } = yield* storageListener(fake);
        const asking = yield* Deferred.make<void>();
        let asked = 0;
        const endpoint = Effect.suspend(() => {
          asked += 1;
          // The first time it never answers; after that, at once.
          return asked === 1
            ? Effect.zipRight(Deferred.succeed(asking, undefined), Effect.never)
            : Effect.succeed(storageEndpointAt(baseUrl));
        });
        const assets = yield* guardedStoredAssets(endpoint);
        const first = yield* Effect.fork(assets.list(ACCESS, ownsName));
        yield* Deferred.await(asking);
        yield* Fiber.interrupt(first);
        expect(asked).toBe(1);
        expect(
          (yield* assets.list(ACCESS, ownsName)).map(
            (asset) => `${asset.path}`,
          ),
        ).toContain("index.html");
        yield* assets.list(ACCESS, ownsName);
        expect(asked).toBe(2);
      }),
    ));
});
