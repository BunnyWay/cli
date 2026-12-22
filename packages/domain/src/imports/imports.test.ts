/**
 * Importing into Stream, below the CLI: the plan a run makes from what the
 * source and the library hold, SigV4, and the adapters over a fake `Web`.
 * The whole run, end to end, is in packages/cli/src/stream.scenarios.test.ts.
 */
import { createHash } from "node:crypto";
import { type Api, apiInMemory } from "@bunny.net/catalogue";
import { ir } from "@bunny.net/ir/data";
import { Effect, Exit, Layer, Redacted } from "effect";
import { describe, expect, test } from "vitest";
import {
  CONNECTION_NAME,
  CONNECTION_REF,
  type MemoryConnection,
  makeLocalPlan,
  Vault,
  vaultInMemory,
  vaultPlanning,
  vaultWith,
} from "../kernel/ports/index.ts";
import { type Web, type WebCall, type WebFake, type WebRequest, webInMemory } from "../kernel/ports/web.ts";
import { instantClock } from "../kernel/testing.ts";
import {
  adapterFor,
  connectionLimits,
  importLimits,
  type LibraryVideo,
  pacing,
  planImport,
  type SourceInput,
  type SourceSpec,
  type SourceVideo,
  sha256,
  signS3,
} from "./index.ts";
import { libraryVideo, withTag } from "./mapping.ts";
import { connect, listConnections, removeConnection } from "./usecases/connections.ts";
import { makePacer } from "./usecases/pacer.ts";
import { previewImport } from "./usecases/preview.ts";

const failureOf = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? (exit.cause.reasons[0] as { error?: unknown } | undefined)?.error : undefined;

const video = (id: string, more: Partial<SourceVideo> = {}): SourceVideo => ({
  id,
  title: `Video ${id}`,
  folder: null,
  ...more,
});
const held = (source: string, status: LibraryVideo["status"], guid = `g-${source}`): LibraryVideo => ({
  guid,
  title: "",
  status,
  source,
});

describe("what a run does with each video", () => {
  const videos = [video("1"), video("2"), video("3"), video("4"), video("5", { duration: 73 * 3600 })];
  const refused = { ...held("3", "failed"), permanent: true };
  const library = [held("1", "playable"), held("2", "encoding"), refused];

  test("skips imported and encoding ones, leaves what Stream refused for good or can't take, imports the rest", () => {
    const plan = planImport(videos, library);
    expect(plan.imported.map((each) => each.id)).toEqual(["1"]);
    expect(plan.encoding.map((each) => each.video.id)).toEqual(["2"]);
    expect(plan.failed).toEqual([{ video: videos[2], copies: [refused] }]);
    expect(plan.unsupported).toEqual([{ video: videos[4], reason: "longer than Stream's 72 hours" }]);
    expect(plan.toImport).toEqual([{ video: videos[3], replaces: [] }]);
  });

  test("a failure that may pass is imported again, its copy left; --clean-failed replaces every failed copy", () => {
    const failed = [held("3", "failed"), { ...held("4", "failed"), permanent: true }];
    const plan = (cleanFailed: boolean) =>
      planImport([video("3"), video("4")], failed, { cleanFailed }).toImport.map((each) => [
        each.video.id,
        each.replaces,
      ]);
    expect(plan(false)).toEqual([["3", []]]);
    expect(plan(true)).toEqual([
      ["3", ["g-3"]],
      ["4", ["g-4"]],
    ]);
  });

  test("a stalled copy is waited for, unless --retry-stalled replaces it", () => {
    const stalled = [{ ...held("1", "encoding"), stalled: true }];
    expect(planImport([video("1")], stalled).encoding).toHaveLength(1);
    expect(planImport([video("1")], stalled, { retryStalled: true }).toImport).toEqual([
      { video: video("1"), replaces: ["g-1"] },
    ]);
  });

  test("a playable copy wins over a failed one: nothing to do", () => {
    const plan = planImport([video("1")], [held("1", "failed", "a"), held("1", "playable", "b")], {
      cleanFailed: true,
    });
    expect(plan.imported).toHaveLength(1);
    expect(plan.toImport).toEqual([]);
  });

  test("over 2160p, either way round, is beyond Stream", () => {
    const plan = planImport([video("w", { width: 7680, height: 4320 }), video("p", { width: 2160, height: 3840 })], []);
    expect(plan.unsupported.map((each) => each.video.id)).toEqual(["w"]);
  });
});

describe("pace and limits", () => {
  const vimeo = { large: { over: 500, concurrency: 2, delay: 10 } } as unknown as SourceSpec;

  test("a large import from a strict source goes gently, unless the flags say otherwise", () => {
    expect(pacing(vimeo, 10, {})).toEqual({ concurrency: 3, delay: 0 });
    expect(pacing(vimeo, 501, {})).toEqual({ concurrency: 2, delay: 10 });
    expect(pacing(vimeo, 501, { concurrency: 5, delay: 0 })).toEqual({ concurrency: 5, delay: 0 });
  });

  test("ranges clauses can't state, and a folder for a source without any", () => {
    expect(importLimits({ concurrency: 21 })).toBe("--concurrency must be between 1 and 20");
    expect(importLimits({ delay: -1 })).toBe("--delay must be between 0 and 600");
    expect(importLimits({ urlTtl: 60 })).toBe("--url-ttl must be between 3600 and 604800 seconds");
    expect(importLimits({ connection: "mux:work", folder: "x" })).toBe("Mux has no folders: drop --folder");
    expect(
      importLimits({ connection: "vimeo:work", folder: "9", concurrency: 4, delay: 5, urlTtl: 3600 }),
    ).toBeUndefined();
    expect(connectionLimits({ s3Endpoint: "http://minio.local" })).toBe("--s3-endpoint must be an https:// URL");
    expect(connectionLimits({ s3Endpoint: "https://minio.local", awsRegion: "auto" })).toBeUndefined();
    expect(connectionLimits({ s3Bucket: "media", awsRegion: "us-gov-west-1" })).toBeUndefined();
    expect(connectionLimits({ s3Bucket: "Media_1" })).toBe("--s3-bucket isn't a valid bucket name");
    expect(connectionLimits({ awsRegion: "ireland" })).toBe("--aws-region isn't an AWS region (eu-west-1)");
  });
});

describe("what the library says of an imported video", () => {
  const now = Date.UTC(2026, 11, 16, 12);
  const wire = (more: object) => ({ guid: "g", title: "t", metaTags: [{ property: "vimeoId", value: "1" }], ...more });

  test("one with no bytes after half an hour is stalled; Stream's dates are UTC without saying so", () => {
    const at = (dateUploaded: string, storageSize = 0) =>
      libraryVideo("vimeoId", wire({ status: 1, dateUploaded, storageSize }), now)?.stalled;
    expect(at("2026-12-16T11:29:00")).toBe(true);
    expect(at("2026-12-16T11:31:00")).toBe(false);
    expect(at("2026-12-16T11:00:00", 5)).toBe(false);
  });

  test("a failed one says why, and whether the same file would fail again", () => {
    const failed = (issueCode: number) =>
      libraryVideo(
        "vimeoId",
        wire({ status: 5, transcodingMessages: [{ level: 3, issueCode, message: "No video stream" }] }),
        now,
      );
    expect(failed(7)).toMatchObject({ permanent: true, reason: "Stream couldn't encode it: No video stream" });
    expect(failed(1)).toMatchObject({ permanent: false });
  });

  test("tagging adds the source's description and keywords, without control characters, and keeps other tags", () => {
    expect(
      withTag([{ property: "author", value: "a" }], "vimeoId", "1", {
        description: "\u001b[31mred\u001b[0m",
        tags: ["x", "y"],
      }),
    ).toEqual([
      { property: "author", value: "a" },
      { property: "description", value: "red" },
      { property: "keywords", value: "x,y" },
      { property: "vimeoId", value: "1" },
    ]);
  });
});

describe("the pace of a run", () => {
  test("a burst of failed fetches widens the gap once, and ten that work narrow it again", async () => {
    const clock = instantClock();
    await Effect.runPromise(
      clock.provide(
        Effect.gen(function* () {
          const pacer = yield* makePacer(0);
          const turn = yield* pacer.turn;
          expect(yield* pacer.tooFast(turn)).toBe(15);
          expect(yield* pacer.tooFast(turn)).toBeUndefined();
          expect(yield* pacer.tooFast(yield* pacer.turn)).toBe(30);
          expect(clock.sleeps).toEqual([15_000]);
          yield* pacer.turn;
          expect(clock.sleeps).toEqual([15_000, 30_000]);
          const worked = Array.from({ length: 20 }, () => pacer.worked()).filter(Boolean);
          expect(worked).toEqual([
            { seconds: 15, base: false },
            { seconds: 0, base: true },
          ]);
          expect(pacer.widest()).toBe(30);
        }),
      ),
    );
  });
});

describe("SigV4", () => {
  const credentials = {
    key: "AKIAIOSFODNN7EXAMPLE",
    secret: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    region: "us-east-1",
  };

  test("a presigned URL matches AWS's own worked example", async () => {
    const signed = await Effect.runPromise(
      signS3(credentials, "GET", new URL("https://examplebucket.s3.amazonaws.com/test.txt"), Date.UTC(2013, 4, 24), {
        query: true,
        expires: 86_400,
      }),
    );
    expect(new URL(signed.url).searchParams.get("X-Amz-Signature")).toBe(
      "aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404",
    );
  });

  test("a signed request carries the signature in a header, with the session token when there is one", async () => {
    const signed = await Effect.runPromise(
      signS3(
        { ...credentials, session: "tok" },
        "GET",
        new URL("https://b.s3.us-east-1.amazonaws.com/?list-type=2"),
        0,
        {
          query: false,
        },
      ),
    );
    expect(signed.headers).toMatchObject({
      "x-amz-content-sha256": "UNSIGNED-PAYLOAD",
      "x-amz-security-token": "tok",
      "x-amz-date": "19700101T000000Z",
    });
    expect(signed.headers.authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\/19700101\/us-east-1\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date;x-amz-security-token, Signature=[0-9a-f]{64}$/,
    );
  });

  test("an S3 video's tag is the SHA-256 of bucket/key, as the released CLI tagged it", async () => {
    expect(await Effect.runPromise(sha256("media/talks/intro.mp4"))).toBe(
      createHash("sha256").update("media/talks/intro.mp4").digest("hex"),
    );
  });
});

// The adapters ---------------------------------------------------------------

const SPECS = {
  vimeo: {
    label: "Vimeo",
    tag: "vimeoId",
    folders: true,
    hosts: ["vimeo.com"],
    auth: { scheme: "bearer", token: "vimeoToken" },
  },
  mux: {
    label: "Mux",
    tag: "muxAssetId",
    folders: false,
    hosts: ["mux.com"],
    auth: { scheme: "basic", user: "muxTokenId", password: "muxTokenSecret" },
  },
  s3: {
    label: "AWS S3",
    tag: "s3Source",
    folders: true,
    hosts: [],
    auth: { scheme: "aws-sigv4", key: "awsAccessKeyId", secret: "awsSecretAccessKey", session: "awsSessionToken" },
  },
} satisfies Record<string, SourceSpec>;

const input = (more: SourceInput): SourceInput => ({ includeTs: false, ...more });

const withWeb = (answer: (request: WebRequest, call: number) => WebFake) => {
  const calls: WebCall[] = [];
  const clock = instantClock(Date.UTC(2026, 11, 16));
  const provide = <A, E>(effect: Effect.Effect<A, E, Web>) =>
    Effect.runPromiseExit(effect.pipe(Effect.provide(Layer.fresh(webInMemory(answer, calls))), clock.provide));
  return { calls, clock, provide };
};

describe("Vimeo", () => {
  const page = (data: ReadonlyArray<object>, next: string | null = null) => ({ json: { data, paging: { next } } });
  const vimeoAnswers = (request: WebRequest): WebFake => {
    const path = new URL(request.url).pathname + new URL(request.url).search;
    if (path.startsWith("/me/projects?")) return page([{ uri: "/users/1/projects/9", name: "Talks" }]);
    if (path.startsWith("/me/projects/9/videos")) return page([{ uri: "/videos/100", name: "Keynote" }]);
    if (path.startsWith("/me/videos") && !path.includes("page=2")) {
      return page([{ uri: "/videos/100", name: "Keynote" }], "/me/videos?page=2");
    }
    if (path.startsWith("/me/videos")) return page([{ uri: "/videos/200", name: "Outtakes" }]);
    if (path.startsWith("/videos/100")) {
      return {
        json: {
          uri: "/videos/100",
          name: "Keynote",
          download: [
            { quality: "hd", link: "https://player.vimeo.com/hd.mp4", height: 1080 },
            { quality: "source", link: "https://player.vimeo.com/src.mov", height: 2160 },
          ],
        },
      };
    }
    return { status: 404, json: {} };
  };

  test("lists every video, each in the folder it's filed in, following pages", async () => {
    const web = withWeb(vimeoAnswers);
    const exit = await web.provide(
      Effect.flatMap(adapterFor("vimeo", SPECS.vimeo, input({ source: "vimeo", vimeoToken: "vt" })), (adapter) =>
        adapter.list(undefined),
      ),
    );
    expect(exit).toEqual(
      Exit.succeed({
        folders: [{ id: "9", name: "Talks" }],
        videos: [
          { id: "100", title: "Keynote", folder: "9" },
          { id: "200", title: "Outtakes", folder: null },
        ],
      }),
    );
    expect(web.calls.every((call) => call.headers.Authorization === "Bearer vt")).toBe(true);
  });

  test("keeps Vimeo's order across folders, then what only a folder lists", async () => {
    const web = withWeb((request) => {
      const path = new URL(request.url).pathname;
      if (path === "/me/projects") return page([{ uri: "/users/1/projects/9", name: "Talks" }]);
      return path === "/me/projects/9/videos"
        ? page([{ uri: "/videos/50" }, { uri: "/videos/100" }])
        : page([{ uri: "/videos/200" }, { uri: "/videos/100" }, { uri: "/videos/300" }]);
    });
    const exit = await web.provide(
      Effect.flatMap(adapterFor("vimeo", SPECS.vimeo, input({ source: "vimeo", vimeoToken: "vt" })), (adapter) =>
        Effect.map(adapter.list(undefined), ({ videos }) => videos.map(({ id, folder }) => [id, folder])),
      ),
    );
    expect(exit).toEqual(
      Exit.succeed([
        ["200", null],
        ["100", "9"],
        ["300", null],
        ["50", "9"],
      ]),
    );
  });

  test("the original file is what Stream fetches; a video gone since the listing has none", async () => {
    const web = withWeb(vimeoAnswers);
    const exit = await web.provide(
      Effect.flatMap(adapterFor("vimeo", SPECS.vimeo, input({ source: "vimeo", vimeoToken: "vt" })), (adapter) =>
        Effect.all([adapter.download(video("100")), adapter.download(video("300"))]),
      ),
    );
    expect(exit).toEqual(Exit.succeed([{ url: "https://player.vimeo.com/src.mov", title: "Keynote" }, undefined]));
  });

  test("refused credentials say which, not bunny.net's", async () => {
    const web = withWeb(() => ({ status: 401, json: { error: "Unauthorized" } }));
    const exit = await web.provide(
      Effect.flatMap(adapterFor("vimeo", SPECS.vimeo, input({ source: "vimeo", vimeoToken: "bad" })), (adapter) =>
        adapter.list(undefined),
      ),
    );
    expect(failureOf(exit)).toMatchObject({
      _tag: "CommandInputError",
      message: "Vimeo refused the credentials (HTTP 401)",
      hint: expect.stringContaining("developer.vimeo.com"),
    });
  });

  test("an answer it can't read fails as the source's, and a folder id that isn't one as the input's", async () => {
    const web = withWeb(() => ({ text: "<html>maintenance</html>" }));
    const list = (folder?: string) =>
      web.provide(
        Effect.flatMap(adapterFor("vimeo", SPECS.vimeo, input({ source: "vimeo", vimeoToken: "vt" })), (adapter) =>
          adapter.list(folder),
        ),
      );
    expect(failureOf(await list())).toMatchObject({ _tag: "ApiRejected", operation: "Vimeo" });
    expect(failureOf(await list("../me"))).toMatchObject({
      _tag: "CommandInputError",
      message: expect.stringContaining("../me"),
    });
  });

  test("a rate limit waits as long as it asks, the source's trouble backs off", async () => {
    const web = withWeb((request, call) =>
      call < 2
        ? call === 0
          ? { status: 429, headers: { "Retry-After": "7" } }
          : { status: 503 }
        : request.url.includes("/me/projects?")
          ? page([])
          : page([]),
    );
    const exit = await web.provide(
      Effect.flatMap(adapterFor("vimeo", SPECS.vimeo, input({ source: "vimeo", vimeoToken: "vt" })), (adapter) =>
        adapter.list(undefined),
      ),
    );
    expect(exit).toEqual(Exit.succeed({ folders: [], videos: [] }));
    expect(web.clock.sleeps).toEqual([7000, 2000]);
  });
});

describe("Mux", () => {
  test("its token's id and secret go as basic auth, from the source's data", async () => {
    const asset = {
      id: "a1",
      status: "ready",
      duration: 12,
      tracks: [{ type: "video", max_width: 1920, max_height: 1080 }],
      master_access: "temporary",
      master: { status: "ready", url: "https://master.mux.com/a1.mp4" },
    };
    const web = withWeb((request) =>
      request.url.includes("/assets?")
        ? { json: { data: [asset, { ...asset, id: "a2", status: "errored" }] } }
        : { json: { data: asset } },
    );
    const exit = await web.provide(
      Effect.flatMap(
        adapterFor("mux", SPECS.mux, input({ source: "mux", muxTokenId: "id", muxTokenSecret: "secret" })),
        (adapter) => Effect.all([adapter.list(undefined), adapter.download(video("a1"))]),
      ),
    );
    expect(Exit.isSuccess(exit)).toBe(true);
    const [listing] = Exit.isSuccess(exit) ? exit.value : [];
    expect(listing?.videos.map((each) => each.id)).toEqual(["a1"]);
    expect(web.calls[0]?.headers.Authorization).toBe(`Basic ${Buffer.from("id:secret").toString("base64")}`);
  });
});

describe("S3", () => {
  const listing = (keys: ReadonlyArray<string>, next?: string) => ({
    text: `<?xml version="1.0"?><ListBucketResult>${keys.map((key) => `<Contents><Key>${key}</Key><Size>1</Size></Contents>`).join("")}<IsTruncated>${next ? "true" : "false"}</IsTruncated>${next ? `<NextContinuationToken>${next}</NextContinuationToken>` : ""}</ListBucketResult>`,
  });

  test("lists video keys only, page by page, with folders from their first path segment", async () => {
    const web = withWeb((request) =>
      new URL(request.url).searchParams.get("continuation-token")
        ? listing(["talks/2024/b.mov", "talks/seg.ts"])
        : listing(["a.mp4", "notes.txt", "talks/"], "t2"),
    );
    const exit = await web.provide(
      Effect.flatMap(
        adapterFor(
          "s3",
          SPECS.s3,
          input({
            source: "s3",
            s3Bucket: "media",
            awsAccessKeyId: "AK",
            awsSecretAccessKey: "SK",
            awsRegion: "eu-west-1",
          }),
        ),
        (adapter) => adapter.list(undefined),
      ),
    );
    expect(exit).toEqual(
      Exit.succeed({
        folders: [{ id: "talks", name: "talks" }],
        videos: [
          { id: "media/a.mp4", title: "a", folder: null, size: 1 },
          { id: "media/talks/2024/b.mov", title: "b", folder: "talks", size: 1 },
        ],
      }),
    );
    expect(web.calls[0]?.url).toMatch(/^https:\/\/media\.s3\.eu-west-1\.amazonaws\.com\/\?list-type=2/);
    expect(web.calls[0]?.headers.authorization).toContain("Credential=AK/20261216/eu-west-1/s3/aws4_request");
  });

  test("Stream fetches a presigned URL valid for --url-ttl, path-style on a custom endpoint", async () => {
    const web = withWeb(() => ({ status: 403 }));
    const exit = await web.provide(
      Effect.flatMap(
        adapterFor(
          "s3",
          SPECS.s3,
          input({
            source: "s3",
            s3Bucket: "media",
            awsAccessKeyId: "AK",
            awsSecretAccessKey: "SK",
            s3Endpoint: "https://minio.example/",
            urlTtl: 3600,
          }),
        ),
        (adapter) => adapter.download(video("media/talks/my clip.mp4", { title: "my clip" })),
      ),
    );
    expect(Exit.isSuccess(exit)).toBe(true);
    const url = new URL(Exit.isSuccess(exit) ? (exit.value?.url ?? "") : "");
    expect(url.origin + url.pathname).toBe("https://minio.example/media/talks/my%20clip.mp4");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("3600");
    expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
  });

  test("an archived object says so instead of being handed over; one restored imports with its metadata", async () => {
    const download = (headers: Record<string, string>) =>
      withWeb(() => ({ headers })).provide(
        Effect.flatMap(
          adapterFor("s3", SPECS.s3, input({ s3Bucket: "media", awsAccessKeyId: "AK", awsSecretAccessKey: "SK" })),
          (adapter) => adapter.download(video("media/a.mp4")),
        ),
      );
    expect(failureOf(await download({ "x-amz-storage-class": "GLACIER" }))).toMatchObject({
      message: "it's in GLACIER; restore it in S3 first",
    });
    const restored = await download({
      "x-amz-storage-class": "GLACIER",
      "x-amz-restore": 'ongoing-request="false"',
      "x-amz-meta-tags": "a, b",
    });
    expect(Exit.isSuccess(restored) && restored.value).toMatchObject({ tags: ["a", "b"] });
  });
});

describe("JW Player", () => {
  test("a query at the 10,000 cap is split by creation time until each part is under it", async () => {
    const windows: string[] = [];
    const web = withWeb((request) => {
      windows.push(new URL(request.url).searchParams.get("q") ?? "");
      return windows.length === 1
        ? { json: { total: 10_000, media: [] } }
        : { json: { total: 1, media: [{ id: `m${windows.length}`, status: "ready" }] } };
    });
    const spec: SourceSpec = {
      label: "JW Player",
      tag: "jwPlayerId",
      folders: false,
      hosts: ["cdn.jwplayer.com"],
      auth: { scheme: "bearer", token: "jwplayerKey" },
    };
    const exit = await web.provide(
      Effect.flatMap(adapterFor("jwplayer", spec, input({ jwplayerKey: "k", jwplayerSite: "s" })), (adapter) =>
        adapter.list(undefined),
      ),
    );
    expect(Exit.isSuccess(exit) && exit.value.videos.map((each) => each.id)).toEqual(["m2", "m3"]);
    const [, first, second] = windows.map((q) => /^created:\[(\S+) TO (\S+)\]$/.exec(q)?.slice(1));
    expect(Date.parse(`${second?.[0]}Z`) - Date.parse(`${first?.[1]}Z`)).toBe(1000);
  });
});

describe("connections", () => {
  test("the overlay's patterns for a connection and its name are the vault's", () => {
    const actions = ir.objects
      .filter((object) => object.path.join(" ").startsWith("stream import"))
      .flatMap((object) => object.actions);
    const fields = actions.flatMap((action) => action.fields);
    const refs = fields.filter((field) => field.key === "connection");
    expect(refs.length).toBe(3);
    for (const field of refs) expect(field.pattern?.regex).toBe(CONNECTION_REF);
    expect(
      actions.find((action) => action.name === "connect")?.fields.find((field) => field.key === "name")?.pattern?.regex,
    ).toBe(CONNECTION_NAME);
  });

  const SOURCES = { vimeo: { ...SPECS.vimeo } } as Record<string, SourceSpec>;
  const saved = () =>
    new Map<string, MemoryConnection>([
      ["vimeo:work", { values: { vimeoToken: "vt-secret" }, savedAt: "2026-12-01T00:00:00.000Z" }],
    ]);
  const run = <A, E>(
    effect: Effect.Effect<A, E, Vault | Web | Api>,
    entries = saved(),
    web = withWeb(() => ({ status: 404 })),
  ) =>
    web.provide(effect.pipe(Effect.provide(Layer.merge(vaultInMemory(entries), apiInMemory({}))))) as Promise<
      Exit.Exit<A, E>
    >;

  test("connect saves the values under source:name and answers with their names only", async () => {
    const entries = new Map<string, MemoryConnection>();
    const exit = await run(
      connect(SOURCES, { source: "vimeo", name: "work", vimeoToken: "vt-secret" } as never),
      entries,
    );
    expect(exit).toEqual(
      Exit.succeed({
        source: "vimeo",
        name: "work",
        connection: "vimeo:work",
        savedAt: expect.any(String),
        store: "memory",
        fields: ["vimeo-token"],
      }),
    );
    expect(JSON.stringify(exit)).not.toContain("vt-secret");
    expect(entries.get("vimeo:work")?.values).toEqual({ vimeoToken: "vt-secret" });
  });

  test("list shows what's saved and when, never a value; remove takes one away, and says when there's none", async () => {
    const entries = saved();
    const listed = await run(listConnections(), entries);
    expect(listed).toEqual(
      Exit.succeed({
        connections: [
          {
            source: "vimeo",
            name: "work",
            connection: "vimeo:work",
            savedAt: "2026-12-01T00:00:00.000Z",
            store: "memory",
          },
        ],
      }),
    );
    expect(JSON.stringify(listed)).not.toContain("vt-secret");
    expect(await run(removeConnection({ connection: "vimeo:work" }), entries)).toEqual(
      Exit.succeed({ connection: "vimeo:work", removed: true }),
    );
    expect(failureOf(await run(removeConnection({ connection: "vimeo:work" }), entries))).toMatchObject({
      _tag: "VaultFailed",
      message: "There's no saved connection vimeo:work",
    });
  });

  test("a dry run reads connections but saves and removes none, and its plan holds no value", async () => {
    const entries = saved();
    const plan = makeLocalPlan();
    const planning = Layer.provide(vaultPlanning(plan), vaultInMemory(entries));
    const exit = await Effect.runPromiseExit(
      Effect.all([
        connect(SOURCES, { source: "vimeo", name: "home", vimeoToken: "other-secret" } as never),
        removeConnection({ connection: "vimeo:work" }),
      ]).pipe(Effect.provide(planning)),
    );
    expect(Exit.isSuccess(exit)).toBe(true);
    expect([...entries.keys()]).toEqual(["vimeo:work"]);
    expect(plan.steps).toEqual([
      "would save the connection vimeo:home on this machine",
      "would remove the connection vimeo:work from this machine",
    ]);
    expect(JSON.stringify(plan)).not.toContain("secret");
  });

  test("a connection held for one run is read first, and never listed or saved", async () => {
    const entries = saved();
    const held = Layer.provide(
      vaultWith({ source: "vimeo", name: "this-run" }, Redacted.make({ vimeoToken: "from-env" })),
      vaultInMemory(entries),
    );
    const exit = await Effect.runPromiseExit(
      Effect.gen(function* () {
        const vault = yield* Vault;
        const read = yield* vault.read({ source: "vimeo", name: "this-run" });
        return { read: read && Redacted.value(read), listed: (yield* vault.list()).map((each) => each.name) };
      }).pipe(Effect.provide(held)),
    );
    expect(exit).toEqual(Exit.succeed({ read: { vimeoToken: "from-env" }, listed: ["work"] }));
  });

  test("preview counts what a connection sees per folder, with sizes and lengths, and returns no credential or URL", async () => {
    const web = withWeb((request) => {
      const path = new URL(request.url).pathname;
      const page = (data: ReadonlyArray<object>) => ({ json: { data, paging: { next: null } } });
      const keynote = {
        uri: "/videos/100",
        name: "Keynote",
        duration: 600,
        download: [{ quality: "source", link: "https://player.vimeo.com/signed.mp4", size: 5000 }],
      };
      if (path === "/me/projects") return page([{ uri: "/users/1/projects/9", name: "Talks" }]);
      if (path === "/me/projects/9/videos") return page([keynote]);
      if (path === "/me/videos") {
        return page([keynote, { uri: "/videos/200", name: "Outtakes", duration: 61 }]);
      }
      return { status: 404, json: {} };
    });
    const exit = await run(previewImport(SOURCES, { connection: "vimeo:work" } as never), saved(), web);
    expect(exit).toEqual(
      Exit.succeed({
        source: "vimeo",
        connection: "vimeo:work",
        total: { videos: 2, bytes: 5000, sized: 1, seconds: 661, timed: 2 },
        folders: [{ id: "9", name: "Talks", videos: 1, bytes: 5000, sized: 1, seconds: 600, timed: 1 }],
        unfiled: { videos: 1, seconds: 61, timed: 1 },
        unsupported: 0,
      }),
    );
    const text = JSON.stringify(exit);
    expect(text).not.toContain("vt-secret");
    expect(text).not.toContain("signed.mp4");
    expect(web.calls.every((call) => call.headers.Authorization === "Bearer vt-secret")).toBe(true);
  });

  test("a connection nobody saved fails naming it and how to save one", async () => {
    const exit = await run(previewImport(SOURCES, { connection: "vimeo:home" } as never));
    expect(failureOf(exit)).toMatchObject({
      _tag: "VaultFailed",
      message: "There's no saved connection vimeo:home",
      hint: expect.stringContaining("bunny stream import connect vimeo --name home"),
    });
  });
});
