/**
 * `bunny stream videos upload` and `bunny stream import`, end to end: the
 * fake bunny.net API for Stream, and a fake `Web` for what's outside the
 * catalogue (Stream's TUS endpoint, the source platforms). Nothing real is
 * reached.
 */
import { createHash } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MemoryConnection, WebFake, WebRequest } from "@bunny.net/domain";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { machineLog, runCli, type SentRequest } from "./testing/harness.ts";

const KEY = { BUNNYNET_API_KEY: "test-key" };

let cwd: string;
let previous: string;
beforeEach(async () => {
  previous = process.cwd();
  cwd = await mkdtemp(join(tmpdir(), "bunny-stream-"));
  process.chdir(cwd);
});
afterEach(() => {
  process.chdir(previous);
});

const video = (guid: string, title: string, more: Record<string, unknown> = {}) => ({
  videoLibraryId: 42,
  guid,
  title,
  dateUploaded: "2026-12-01T10:00:00",
  views: 0,
  isPublic: false,
  length: 61,
  status: 4,
  framerate: 25,
  width: 1920,
  height: 1080,
  outputCodecs: "x264",
  thumbnailCount: 1,
  encodeProgress: 100,
  storageSize: 1000,
  hasMP4Fallback: false,
  averageWatchTime: 0,
  totalWatchTime: 0,
  ...more,
});
const page = (items: ReadonlyArray<object>) => ({
  body: { totalItems: items.length, currentPage: 1, itemsPerPage: 1000, items },
});
const library = { body: { Id: 42, Name: "talks", ApiKey: "library-key-42" } };

/** Stream's TUS endpoint, keeping what it's sent. */
const tus = () => {
  let held = 0;
  return (request: WebRequest): WebFake => {
    if (request.method === "POST") return { status: 201, headers: { location: "/tusupload/u1" } };
    if (request.method === "HEAD") return { headers: { "upload-offset": String(held) } };
    held = Number(request.headers?.["Upload-Offset"]) + (request.body as Uint8Array).length;
    return { status: 204, headers: { "upload-offset": String(held) } };
  };
};

describe("stream videos upload", () => {
  test("makes the video, then sends the file over TUS, signed with the library's key but never sending it", async () => {
    await writeFile(join(cwd, "My Launch.mp4"), "not really a video");
    const log = machineLog();
    const result = await runCli(["stream", "videos", "upload", "My Launch.mp4", "--library", "42"], {
      routes: {
        "stream.libraries.get": library,
        "stream.videos.create": { body: video("abc", "My Launch", { status: 0, length: 0 }) },
        "stream.videos.get": { body: video("abc", "My Launch", { status: 1, length: 0 }) },
      },
      env: KEY,
      machine: { web: tus(), log },
    });
    expect(result.exit).toBe(0);
    // The library twice: once for its name and the key to sign with, once by Stream's per-library key lookup.
    expect(result.requests.map((request) => request.command)).toEqual([
      "stream.libraries.get",
      "stream.libraries.get",
      "stream.videos.create",
      "stream.videos.get",
    ]);
    expect(result.requests[2]?.body).toEqual({ title: "My Launch" });
    expect(log.web.map((call) => `${call.method} ${call.url} ${call.body ?? ""}`.trim())).toEqual([
      "POST https://video.bunnycdn.com/tusupload",
      "PATCH https://video.bunnycdn.com/tusupload/u1 18",
    ]);
    expect(log.web[0]?.headers).toMatchObject({ VideoId: "abc", LibraryId: "42", "Upload-Length": "18" });
    expect(JSON.stringify(log.web)).not.toContain("library-key-42");
    expect(JSON.parse(result.stdout)).toEqual({
      library: { id: 42, name: "talks" },
      id: "abc",
      title: "My Launch",
      from: "file",
      size: 18,
      status: "uploaded",
      play: "https://iframe.mediadelivery.net/play/42/abc",
    });
  });

  describe("a file larger than one chunk", () => {
    const CHUNK = 16 * 1024 * 1024;
    const routes = {
      "stream.libraries.get": library,
      "stream.videos.create": { body: video("abc", "big", { status: 0, length: 0 }) },
      "stream.videos.get": { body: video("abc", "big", { status: 1, length: 0 }) },
    };
    const write = async () => {
      // One chunk and a bit: the last byte of each chunk differs, so a misread range would show.
      const bytes = new Uint8Array(CHUNK + 5);
      bytes[CHUNK - 1] = 1;
      bytes[CHUNK + 4] = 2;
      await writeFile(join(cwd, "big.mp4"), bytes);
    };
    const run = (web: (request: WebRequest) => WebFake) => {
      const log = machineLog();
      return runCli(["stream", "videos", "upload", "big.mp4", "--library", "42"], {
        routes,
        env: KEY,
        machine: { web, log },
      }).then((result) => ({ result, log }));
    };

    test("is read and sent a range at a time, never whole", async () => {
      await write();
      const seen: number[] = [];
      const server = tus();
      const { result, log } = await run((request) => {
        if (request.method === "PATCH") {
          const body = request.body as Uint8Array;
          seen.push(body[body.length - 1] ?? -1);
        }
        return server(request);
      });
      expect(result.exit).toBe(0);
      expect(log.reads.map(({ path, offset, length }) => [path, offset, length])).toEqual([
        ["big.mp4", 0, CHUNK],
        ["big.mp4", CHUNK, 5],
      ]);
      expect(log.web.filter((call) => call.method === "PATCH").map((call) => call.body)).toEqual([CHUNK, 5]);
      expect(seen).toEqual([1, 2]);
      expect(JSON.parse(result.stdout)).toMatchObject({ size: CHUNK + 5 });
    });

    test("a chunk dropped mid-file resumes from the server's offset, reading only from there", async () => {
      await write();
      let held = 0;
      let dropped = false;
      const { result, log } = await run((request): WebFake => {
        if (request.method === "POST") return { status: 201, headers: { location: "/tusupload/u1" } };
        if (request.method === "HEAD") return { headers: { "upload-offset": String(held) } };
        const offset = Number(request.headers?.["Upload-Offset"]);
        if (offset === CHUNK && !dropped) {
          // The connection drops after the server kept 3 of the last 5 bytes.
          dropped = true;
          held = CHUNK + 3;
          return { status: 502 };
        }
        held = offset + (request.body as Uint8Array).length;
        return { status: 204, headers: { "upload-offset": String(held) } };
      });
      expect(result.exit).toBe(0);
      expect(log.reads.map(({ offset, length }) => [offset, length])).toEqual([
        [0, CHUNK],
        [CHUNK, 5],
        [CHUNK + 3, 2],
      ]);
      expect(log.web.map((call) => `${call.method} ${call.headers["Upload-Offset"] ?? ""}`.trim())).toEqual([
        "POST",
        `PATCH 0`,
        `PATCH ${CHUNK}`,
        "HEAD",
        `PATCH ${CHUNK + 3}`,
      ]);
    });
  });

  test("an upload that fails deletes the empty video it made, and exits 1", async () => {
    await writeFile(join(cwd, "clip.mp4"), "bytes");
    const result = await runCli(["stream", "videos", "upload", "clip.mp4", "--library", "42"], {
      routes: {
        "stream.libraries.get": library,
        "stream.videos.create": { body: video("abc", "clip", { status: 0 }) },
        "stream.videos.get": { body: video("abc", "clip", { status: 0 }) },
        "stream.videos.delete": { body: { success: true, message: "OK", statusCode: 200 } },
      },
      env: KEY,
      machine: { web: () => ({ status: 500, text: "down" }) },
    });
    expect(result.exit).toBe(1);
    expect(result.requests.map((request) => request.command)).toEqual([
      "stream.libraries.get",
      "stream.libraries.get",
      "stream.videos.create",
      "stream.videos.get",
      "stream.videos.delete",
    ]);
    expect(JSON.parse(result.stdout).error).toContain("the resumable upload wasn't started: down");
  });

  test("--url has Stream fetch it: no bytes leave this machine", async () => {
    const log = machineLog();
    const result = await runCli(
      ["stream", "videos", "upload", "--library", "42", "--url", "https://cdn.example/talks/keynote.mp4"],
      {
        routes: {
          "stream.libraries.get": library,
          "stream.videos.fetch": { body: { success: true, message: "OK", statusCode: 200, id: "def" } },
          "stream.videos.get": { body: video("def", "keynote", { status: 1 }) },
        },
        env: KEY,
        machine: { log },
      },
    );
    expect(result.exit).toBe(0);
    expect(log.web).toEqual([]);
    expect(result.requests.find((request) => request.command === "stream.videos.fetch")).toMatchObject({
      command: "stream.videos.fetch",
      body: { url: "https://cdn.example/talks/keynote.mp4", title: "keynote" },
    });
    expect(JSON.parse(result.stdout)).toMatchObject({ id: "def", from: "url", title: "keynote" });
  });

  test("a file or --url, not both, and not neither", async () => {
    await writeFile(join(cwd, "clip.mp4"), "bytes");
    const both = await runCli(
      ["stream", "videos", "upload", "clip.mp4", "--library", "42", "--url", "https://cdn.example/a.mp4"],
      { env: KEY },
    );
    const neither = await runCli(["stream", "videos", "upload", "--library", "42"], { env: KEY });
    for (const result of [both, neither]) {
      expect(result.exit).toBe(1);
      expect(result.requests).toEqual([]);
    }
  });

  test("--dry-run says it would upload, and sends nothing anywhere", async () => {
    await writeFile(join(cwd, "clip.mp4"), "bytes");
    const log = machineLog();
    const result = await runCli(["stream", "videos", "upload", "clip.mp4", "--library", "42", "--dry-run"], {
      routes: { "stream.libraries.get": library },
      env: KEY,
      machine: { log },
    });
    expect(result.exit).toBe(0);
    expect(result.requests.map((request) => request.command)).toEqual(["stream.libraries.get"]);
    expect(log.web).toEqual([]);
    expect(result.stdout).toContain("would upload clip.mp4 (5 bytes) to the new video, resumably");
  });
});

describe("stream import", () => {
  const VIMEO = { VIMEO_ACCESS_TOKEN: "vimeo-secret-token" };

  /** A Vimeo account: one folder (Talks) holding video 100; video 200 outside it, already imported. */
  const vimeo = (request: WebRequest): WebFake => {
    const url = new URL(request.url);
    const data = (items: ReadonlyArray<object>) => ({ json: { data: items, paging: { next: null } } });
    if (url.pathname === "/me/projects") return data([{ uri: "/users/1/projects/9", name: "Talks" }]);
    if (url.pathname === "/me/projects/9/videos") return data([{ uri: "/videos/100", name: "Keynote" }]);
    if (url.pathname === "/me/videos") {
      return data([
        { uri: "/videos/100", name: "Keynote" },
        { uri: "/videos/200", name: "Outtakes" },
      ]);
    }
    if (url.pathname === "/videos/100") {
      return {
        json: {
          uri: "/videos/100",
          name: "Keynote",
          download: [{ quality: "source", link: "https://player.vimeo.com/k.mp4" }],
        },
      };
    }
    return { status: 404, json: {} };
  };

  const imported = video("old", "Outtakes", { metaTags: [{ property: "vimeoId", value: "200" }] });
  const routes = (held: ReadonlyArray<object>) => ({
    "stream.libraries.get": library,
    "stream.videos.list": page(held),
    "stream.collections.list": page([]),
    "stream.collections.create": {
      body: { videoLibraryId: 42, guid: "col-1", name: "Talks", videoCount: 0, totalSize: 0 },
    },
    "stream.videos.fetch": { body: { success: true, message: "OK", statusCode: 200, id: "new-1" } },
    "stream.videos.get": { body: video("new-1", "Keynote", { status: 1, metaTags: [] }) },
    "stream.videos.update": { body: { success: true, message: "OK", statusCode: 200 } },
  });

  /** The connections saved on this machine: `vimeo:work`, with the token the fake Vimeo takes. */
  const saved = () =>
    new Map<string, MemoryConnection>([
      ["vimeo:work", { values: { vimeoToken: "vimeo-secret-token" }, savedAt: "2026-12-01T00:00:00.000Z" }],
    ]);

  test("imports what the library doesn't hold yet through a saved connection, into a collection per folder, tagging each", async () => {
    const log = machineLog();
    const result = await runCli(["stream", "import", "start", "42", "--connection", "vimeo:work", "--force"], {
      routes: routes([imported]),
      env: KEY,
      machine: { web: vimeo, log, vault: saved() },
    });
    expect(result.exit).toBe(0);
    const writes = result.requests.filter((request) => request.method !== "GET");
    expect(writes.map(({ command, body }) => [command, body])).toEqual([
      ["stream.collections.create", { name: "Talks" }],
      ["stream.videos.fetch", { url: "https://player.vimeo.com/k.mp4", title: "Keynote" }],
      ["stream.videos.update", { metaTags: [{ property: "vimeoId", value: "100" }] }],
    ]);
    expect(result.requests.find((request) => request.command === "stream.videos.fetch")?.query).toMatchObject({
      collectionId: "col-1",
    });
    expect(log.web.every((call) => call.headers.Authorization === "Bearer vimeo-secret-token")).toBe(true);
    const run = JSON.parse(result.stdout);
    expect(run).toMatchObject({
      source: "vimeo",
      connection: "vimeo:work",
      found: 2,
      alreadyImported: 1,
      queued: [{ source: "100", title: "Keynote", video: "new-1", collection: "Talks" }],
      remaining: 0,
    });
    expect(`${result.stdout}${result.stderr}`).not.toContain("vimeo-secret-token");
  });

  test("a bare source takes its credentials from the environment for this run, and saves nothing", async () => {
    const log = machineLog();
    const vault = new Map<string, MemoryConnection>();
    const result = await runCli(["stream", "import", "start", "42", "--connection", "vimeo", "--verbose", "--force"], {
      routes: routes([imported]),
      env: { ...KEY, ...VIMEO },
      machine: { web: vimeo, log, vault },
      terminal: { stderr: true },
    });
    expect(result.exit).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ connection: "vimeo:this-run", queued: [{ video: "new-1" }] });
    expect(log.web.every((call) => call.headers.Authorization === "Bearer vimeo-secret-token")).toBe(true);
    expect(vault.size).toBe(0);
    expect(`${result.stdout}${result.stderr}`).not.toContain("vimeo-secret-token");
  });

  test("a second run finds everything imported and hands nothing over", async () => {
    const both = [imported, video("new-1", "Keynote", { metaTags: [{ property: "vimeoId", value: "100" }] })];
    const result = await runCli(["stream", "import", "start", "42", "--connection", "vimeo:work", "--force"], {
      routes: routes(both),
      env: KEY,
      machine: { web: vimeo, vault: saved() },
    });
    expect(result.exit).toBe(0);
    expect(result.requests.filter((request: SentRequest) => request.method !== "GET")).toEqual([]);
    expect(JSON.parse(result.stdout)).toMatchObject({ found: 2, alreadyImported: 2, queued: [] });
  });

  test("--dry-run lists and plans, but asks no source for a file and changes nothing", async () => {
    const log = machineLog();
    const result = await runCli(["stream", "import", "start", "42", "--connection", "vimeo:work", "--dry-run"], {
      routes: routes([imported]),
      env: KEY,
      machine: { web: vimeo, log, vault: saved() },
    });
    expect(result.exit).toBe(0);
    expect(result.requests.filter((request) => request.method !== "GET")).toEqual([]);
    expect(log.web.some((call) => call.url.includes("/videos/100"))).toBe(false);
    expect(result.stdout).not.toContain("vimeo-secret-token");
  });

  test("a bare source's credentials are asked for by flag and env variable before anything is sent", async () => {
    const result = await runCli(["stream", "import", "start", "42", "--connection", "mux", "--force"], { env: KEY });
    expect(result.exit).toBe(1);
    expect(result.requests).toEqual([]);
    expect(JSON.parse(result.stdout).error).toContain("--mux-token-id");
  });

  test("with nobody to ask, start needs --force, and sends nothing without it", async () => {
    const vault = saved();
    const result = await runCli(["stream", "import", "start", "42", "--connection", "vimeo:work"], {
      routes: routes([imported]),
      env: KEY,
      machine: { web: vimeo, vault },
    });
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout).hint).toContain("--force");
    expect(result.requests).toEqual([]);
  });

  test("a variable turns a yes or no setting on, as its flag does", async () => {
    const web = (request: WebRequest): WebFake => ({
      text: request.url.includes("list-type") ? "<Contents><Key>a.ts</Key><Size>1</Size></Contents>" : "",
    });
    const env = { ...KEY, S3_BUCKET: "media", AWS_ACCESS_KEY_ID: "AK", AWS_SECRET_ACCESS_KEY: "SK" };
    const found = async (more: Record<string, string>) => {
      const result = await runCli(["stream", "import", "preview", "--connection", "s3"], {
        env: { ...env, ...more },
        machine: { web, vault: new Map() },
      });
      return JSON.parse(result.stdout).total?.videos;
    };
    expect(await found({})).toBe(0);
    expect(await found({ S3_INCLUDE_TS: "true" })).toBe(1);
  });

  test("a connection nobody saved, or credentials beside a saved one, fail before anything is sent", async () => {
    const missing = await runCli(["stream", "import", "start", "42", "--connection", "vimeo:home", "--force"], {
      routes: routes([]),
      env: KEY,
      machine: { web: vimeo, vault: saved() },
    });
    expect(missing.exit).toBe(1);
    expect(JSON.parse(missing.stdout)).toMatchObject({
      error: "There's no saved connection vimeo:home",
      hint: expect.stringContaining("bunny stream import connect vimeo --name home"),
    });
    const both = await runCli(
      ["stream", "import", "start", "42", "--connection", "vimeo:work", "--vimeo-token", "another", "--force"],
      { env: KEY, machine: { vault: saved() } },
    );
    expect(both.exit).toBe(1);
    expect(both.requests).toEqual([]);
    expect(JSON.parse(both.stdout).error).toContain("--vimeo-token is for --connection <source> alone");
    const unknown = await runCli(["stream", "import", "start", "42", "--connection", "dropbox", "--force"], {
      env: KEY,
    });
    expect(JSON.parse(unknown.stdout).error).toContain('"dropbox" is neither a saved connection');
  });

  test("a fetch Stream can't make slows the run down, and the failure says how to go on", async () => {
    const result = await runCli(["stream", "import", "start", "42", "--connection", "vimeo:work", "--force"], {
      routes: { ...routes([imported]), "stream.videos.fetch": { status: 422, body: { message: "nope" } } },
      env: KEY,
      machine: { web: vimeo, vault: saved() },
      terminal: { stderr: true },
    });
    expect(result.exit).toBe(1);
    expect(result.stderr).toContain("Videos are failing to import: slowing down to one every 15s");
    const error = JSON.parse(result.stdout);
    expect(error.hint).toContain("bunny stream import start 42 --connection vimeo:work --concurrency 1 --delay 30");
    expect(error.completed.failed).toEqual([
      { source: "100", title: "Keynote", error: expect.stringContaining("import more slowly") },
    ]);
  });

  test("a source's own refusal isn't blamed on Stream", async () => {
    const result = await runCli(["stream", "import", "start", "42", "--connection", "vimeo:work", "--force"], {
      routes: routes([imported]),
      env: KEY,
      machine: {
        web: (request) =>
          new URL(request.url).pathname === "/videos/100" ? { status: 422, json: { error: "nope" } } : vimeo(request),
        vault: saved(),
      },
    });
    expect(result.exit).toBe(1);
    const { completed, hint } = JSON.parse(result.stdout);
    expect(completed.failed[0].error).toContain("Vimeo");
    expect(hint).not.toContain("--delay");
  });

  test("--wait fails when Stream couldn't encode a video, and still says what was handed over", async () => {
    let lists = 0;
    const encoded = video("new-1", "Keynote", { status: 5, metaTags: [{ property: "vimeoId", value: "100" }] });
    const result = await runCli(
      ["stream", "import", "start", "42", "--connection", "vimeo:work", "--wait", "--force"],
      {
        routes: { ...routes([]), "stream.videos.list": () => page(lists++ === 0 ? [imported] : [imported, encoded]) },
        env: KEY,
        machine: { web: vimeo, vault: saved() },
      },
    );
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: expect.stringContaining("Stream couldn't encode 1 video"),
      completed: { queued: [{ source: "100", encoded: "failed" }], failed: [{ source: "100" }] },
    });
  });

  test("a video the list shows without its tag yet isn't imported again", async () => {
    const own = video("new-1", "Keynote", { status: 2, metaTags: [{ property: "vimeoId", value: "100" }] });
    const result = await runCli(["stream", "import", "start", "42", "--connection", "vimeo:work", "--force"], {
      routes: { ...routes([imported, { ...own, metaTags: [] }]), "stream.videos.get": { body: own } },
      env: KEY,
      machine: { web: vimeo, vault: saved() },
    });
    expect(JSON.parse(result.stdout)).toMatchObject({ encoding: 1, queued: [] });
  });

  test("--wait waits for a video the list doesn't have yet", async () => {
    let lists = 0;
    const done = video("new-1", "Keynote", { status: 4, metaTags: [] });
    const result = await runCli(
      ["stream", "import", "start", "42", "--connection", "vimeo:work", "--wait", "--force"],
      {
        routes: { ...routes([]), "stream.videos.list": () => page(lists++ < 3 ? [imported] : [imported, done]) },
        env: KEY,
        machine: { web: vimeo, vault: saved() },
      },
    );
    expect(result.exit).toBe(0);
    expect(JSON.parse(result.stdout).queued).toEqual([
      expect.objectContaining({ video: "new-1", encoded: "playable" }),
    ]);
  });

  test("status needs no credentials, nor a source when the library has one: it says what's stalled and why others failed, and exits with 1", async () => {
    const tagged = (guid: string, more: object) =>
      video(guid, guid, { metaTags: [{ property: "vimeoId", value: guid }], ...more });
    const result = await runCli(["stream", "import", "status", "42"], {
      routes: routes([
        imported,
        tagged("stuck", { status: 1, storageSize: 0, dateUploaded: "2020-01-01T00:00:00" }),
        tagged("bad", { status: 6 }),
      ]),
      env: KEY,
    });
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      source: "vimeo",
      total: 3,
      playable: 1,
      stalled: 1,
      encoding: [{ video: "stuck", stalled: true }],
      failed: [{ video: "bad", reason: "Stream couldn't fetch the file from the source" }],
    });
  });

  test("refused credentials name the source, not bunny.net's login", async () => {
    const result = await runCli(["stream", "import", "start", "42", "--connection", "vimeo:work", "--force"], {
      routes: routes([]),
      env: KEY,
      machine: { web: () => ({ status: 401, json: {} }), vault: saved() },
    });
    expect(result.exit).toBe(1);
    const error = JSON.parse(result.stdout);
    expect(error.error).toBe("Vimeo refused the credentials (HTTP 401)");
    expect(error.hint).toContain("developer.vimeo.com");
  });

  test("preview counts what a connection would import, what the library holds, and what transcribing the rest costs", async () => {
    const log = machineLog();
    const timed = (request: WebRequest): WebFake => {
      const path = new URL(request.url).pathname;
      const keynote = { uri: "/videos/100", name: "Keynote", duration: 600 };
      const outtakes = { uri: "/videos/200", name: "Outtakes", duration: 120 };
      if (path === "/me/projects/9/videos") return { json: { data: [keynote], paging: { next: null } } };
      if (path === "/me/videos") return { json: { data: [keynote, outtakes], paging: { next: null } } };
      return vimeo(request);
    };
    const result = await runCli(["stream", "import", "preview", "--connection", "vimeo:work", "--library", "42"], {
      routes: {
        "stream.libraries.get": {
          body: {
            Id: 42,
            Name: "talks",
            ApiKey: "library-key-42",
            EnableTranscribing: true,
            TranscribingCaptionLanguages: ["en", "de"],
          },
        },
        "stream.videos.list": page([imported]),
      },
      env: KEY,
      machine: { web: timed, log, vault: saved() },
    });
    expect(result.exit).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      source: "vimeo",
      connection: "vimeo:work",
      total: { videos: 2, seconds: 720, timed: 2 },
      folders: [{ id: "9", name: "Talks", videos: 1 }],
      library: { id: 42, name: "talks", alreadyImported: 1, toImport: { videos: 1, seconds: 600 } },
      transcription: { languages: ["en", "de"], minutes: 10, untimed: 0, cost: { min: 2, max: 3 } },
    });
    // A preview changes nothing, asks for no download and returns no credential.
    expect(result.requests.filter((request) => request.method !== "GET")).toEqual([]);
    expect(log.web.some((call) => call.url.includes("/videos/100"))).toBe(false);
    expect(result.stdout).not.toContain("vimeo-secret-token");
  });

  test("connect saves a source's credentials from the environment, and prints only their names", async () => {
    const vault = new Map<string, MemoryConnection>();
    const result = await runCli(["stream", "import", "connect", "vimeo", "--name", "work", "--verbose"], {
      env: { ...KEY, ...VIMEO },
      machine: { vault },
      terminal: { stderr: true },
    });
    expect(result.exit).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      source: "vimeo",
      name: "work",
      connection: "vimeo:work",
      savedAt: "2026-12-16T00:00:00.000Z",
      store: "memory (test)",
      fields: ["vimeo-token"],
    });
    expect(vault.get("vimeo:work")?.values).toEqual({ vimeoToken: "vimeo-secret-token" });
    expect(`${result.stdout}${result.stderr}`).not.toContain("vimeo-secret-token");
    expect(result.requests).toEqual([]);
  });

  test("connect checks the source's credentials are all there, and --dry-run saves nothing", async () => {
    const vault = new Map<string, MemoryConnection>();
    const missing = await runCli(["stream", "import", "connect", "s3", "--aws-access-key-id", "AK"], {
      env: KEY,
      machine: { vault },
    });
    expect(missing.exit).toBe(1);
    expect(JSON.parse(missing.stdout).error).toContain("--s3-bucket");
    const planned = await runCli(["stream", "import", "connect", "vimeo", "--dry-run"], {
      env: { ...KEY, ...VIMEO },
      machine: { vault },
    });
    expect(planned.exit).toBe(0);
    expect(JSON.parse(planned.stdout)).toMatchObject({
      local: ["would save the connection vimeo:default on this machine"],
    });
    expect(vault.size).toBe(0);
    expect(planned.stdout).not.toContain("vimeo-secret-token");
  });

  test("connections list shows names and when, never a value; remove asks first, or takes --force", async () => {
    const vault = saved();
    const listed = await runCli(["stream", "import", "connections", "list"], { env: KEY, machine: { vault } });
    expect(listed.exit).toBe(0);
    expect(JSON.parse(listed.stdout)).toEqual({
      connections: [
        {
          source: "vimeo",
          name: "work",
          connection: "vimeo:work",
          savedAt: "2026-12-01T00:00:00.000Z",
          store: "memory (test)",
        },
      ],
    });
    expect(listed.stdout).not.toContain("vimeo-secret-token");
    const refused = await runCli(["stream", "import", "connections", "remove", "vimeo:work"], {
      env: KEY,
      machine: { vault },
    });
    expect(refused.exit).toBe(1);
    expect(JSON.parse(refused.stdout).hint).toContain("--force");
    expect(vault.size).toBe(1);
    const removed = await runCli(["stream", "import", "connections", "remove", "vimeo:work", "--force"], {
      env: KEY,
      machine: { vault },
    });
    expect(removed.exit).toBe(0);
    expect(JSON.parse(removed.stdout)).toEqual({ connection: "vimeo:work", removed: true });
    expect(vault.size).toBe(0);
  });

  test("sources lists the platforms and the credentials each takes", async () => {
    const result = await runCli(["stream", "import", "sources"], { env: KEY });
    expect(result.exit).toBe(0);
    const { sources } = JSON.parse(result.stdout);
    expect(sources.map((source: { id: string }) => source.id)).toEqual([
      "vimeo",
      "s3",
      "mux",
      "wistia",
      "cloudflare",
      "jwplayer",
      "brightcove",
    ]);
    expect(sources[0].credentials).toEqual([
      { flag: "vimeo-token", env: ["VIMEO_ACCESS_TOKEN"], secret: true, required: true },
    ]);
    expect(sources[0].connect).toBe("bunny stream import connect vimeo --name <name>");
  });
});

describe("stream videos transcribe", () => {
  test("says what it will cost, then queues it", async () => {
    const result = await runCli(
      ["stream", "videos", "transcribe", "abc", "--library", "42", "--languages", "en,de", "--source-language", "en"],
      {
        routes: {
          "stream.libraries.get": library,
          "stream.videos.get": { body: video("abc", "Launch", { length: 125 }) },
          "stream.videos.transcribe": { body: { success: true, message: "OK", statusCode: 200 } },
        },
        env: KEY,
        terminal: { stderr: true },
      },
    );
    expect(result.exit).toBe(0);
    expect(result.stderr).toContain(
      "About $0.60 for 2 languages (en, de, with the en source transcript) on a 3 min video",
    );
    const sent = result.requests.find((request) => request.command === "stream.videos.transcribe");
    expect(sent?.body).toEqual({ targetLanguages: ["en", "de"], sourceLanguage: "en" });
    expect(JSON.parse(result.stdout).estimate).toMatchObject({ minutes: 3, cost: { min: 0.6, max: 0.6 } });
  });
});

test("--verbose never shows a fetch's body: it can hold a presigned URL", async () => {
  const result = await runCli(
    [
      "stream",
      "videos",
      "upload",
      "--library",
      "42",
      "--url",
      "https://b.s3.amazonaws.com/a.mp4?X-Amz-Signature=sig",
      "--verbose",
    ],
    {
      routes: {
        "stream.libraries.get": library,
        "stream.videos.fetch": { body: { success: true, message: "OK", statusCode: 200 } },
      },
      env: KEY,
      terminal: { stderr: true },
    },
  );
  expect(result.exit).toBe(0);
  expect(result.stderr).not.toContain("X-Amz-Signature=sig");
});

describe("stream live (a hand-cut spec fragment, run like Stream's own)", () => {
  const live = (more: Record<string, unknown> = {}) => ({
    videoLibraryId: 42,
    guid: "ls-1",
    title: "Launch",
    public: false,
    status: 1,
    streamType: 1,
    dateCreated: "2026-12-01T10:00:00Z",
    streamKey: "sk-live-secret",
    playbackUrlHls: "https://vz-1.b-cdn.net/ls-1/playlist.m3u8",
    dvrEnabled: false,
    recordVod: false,
    autoStartOnIngestDetected: false,
    availableResolutions: "",
    ...more,
  });

  test("create: with the library's key, the type by name; the stream key is printed, never traced", async () => {
    const seen: Array<string | undefined> = [];
    const result = await runCli(
      ["stream", "live", "create", "42", "--title", "Launch", "--stream-type", "Channel", "--verbose"],
      {
        routes: { "stream.libraries.get": library, "stream.live.create": { body: live() } },
        env: KEY,
        onRequest: ({ headers }) => seen.push(headers.accesskey),
      },
    );
    expect(result.exit).toBe(0);
    expect(seen).toEqual(["test-key", "library-key-42"]);
    const create = result.requests.find(({ command }) => command === "stream.live.create") as SentRequest;
    expect(create.path).toBe("/library/42/live");
    expect(create.body).toEqual({ title: "Launch", streamType: 1 });
    // The person who made it needs the key for their encoder; a pasted --verbose log doesn't.
    expect(JSON.parse(result.stdout)).toMatchObject({
      guid: "ls-1",
      streamType: "Channel",
      streamKey: "sk-live-secret",
    });
    expect(result.stderr).not.toContain("sk-live-secret");
  });

  test("ingest: the server URLs carry or pair with the key, so they're kept out of traces too", async () => {
    const ingest = {
      rtmp: { primaryIngestUrl: "rtmp://ingest.example/live", backupIngestUrl: null },
      srt: {
        primaryIngestUrl: "srt://ingest.example:9000?streamid=publish:live/sk-live-secret",
        backupIngestUrl: null,
      },
    };
    const result = await runCli(["stream", "live", "ingest", "42", "--live-stream-id", "ls-1", "--verbose"], {
      routes: { "stream.libraries.get": library, "stream.live.ingest": { body: ingest } },
      env: KEY,
    });
    expect(result.exit).toBe(0);
    expect(result.stdout).toContain("sk-live-secret");
    expect(result.stderr).not.toContain("sk-live-secret");
  });

  test("rotate-key and stop ask first: without a terminal they need --force", async () => {
    for (const verb of ["rotate-key", "stop"]) {
      const result = await runCli(["stream", "live", verb, "42", "ls-1"], {
        routes: { "stream.libraries.get": library },
        env: KEY,
      });
      expect(result.exit).toBe(1);
      expect(result.stdout).toContain("Pass --force");
      expect(result.requests.map(({ command }) => command)).not.toContain(`stream.live.${verb}`);
    }
  });
});

describe("stream videos embed", () => {
  const routes = (signed: boolean) => ({
    "stream.libraries.get": {
      body: { ...library.body, PlayerTokenAuthenticationEnabled: signed, PullZoneId: 77 },
    },
    "stream.videos.get": { body: video("abc", "Launch") },
    "pullzones.get": { body: { Id: 77, ZoneSecurityKey: "token-key" } },
  });

  test("an open library: the player URL with its options, and the iframe; no key read", async () => {
    const result = await runCli(
      ["stream", "videos", "embed", "abc", "--library", "42", "--autoplay", "--muted", "--start", "30"],
      {
        routes: routes(false),
        env: KEY,
      },
    );
    expect(result.exit).toBe(0);
    const embed = JSON.parse(result.stdout);
    expect(embed).toMatchObject({
      url: "https://player.mediadelivery.net/embed/42/abc?autoplay=true&muted=true&responsive=true&t=30",
      signed: false,
    });
    expect(embed.iframe).toContain(
      '<iframe src="https://player.mediadelivery.net/embed/42/abc?autoplay=true&amp;muted',
    );
    expect(result.requests.map(({ command }) => command)).not.toContain("pullzones.get");
  });

  test("a library with embed tokens: signed with the pull zone's key, which is never printed", async () => {
    const result = await runCli(["stream", "videos", "embed", "abc", "--library", "42", "--expires", "30m"], {
      routes: routes(true),
      env: KEY,
    });
    expect(result.exit).toBe(0);
    const embed = JSON.parse(result.stdout);
    const expires = Date.parse(embed.expires) / 1000;
    expect(Number.isInteger(expires)).toBe(true);
    expect(embed.url).toBe(
      `https://player.mediadelivery.net/embed/42/abc?responsive=true&token=${createHash("sha256").update(`token-keyabc${expires}`).digest("hex")}&expires=${expires}`,
    );
    expect(result.stdout).not.toContain("token-key");
  });
});

describe("stream libraries replication-regions", () => {
  const routes = {
    "stream.libraries.get": {
      body: { ...library.body, StorageZoneId: 9, ReplicationRegions: ["DE", "NY"] },
    },
    "storage.zones.update": { status: 204 },
  };

  test("list: the main region, the replicas, and what could be added", async () => {
    const result = await runCli(["stream", "libraries", "replication-regions", "list", "42"], { routes, env: KEY });
    expect(result.exit).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      library: { id: 42, name: "talks" },
      main: "DE",
      replicas: ["NY"],
      available: ["UK", "SE", "LA", "SG", "SYD", "BR", "JH"],
    });
  });

  test("add sends the storage zone its replicas plus the new ones; it can't be undone, so it asks", async () => {
    const refused = await runCli(["stream", "libraries", "replication-regions", "add", "42", "--regions", "la"], {
      routes,
      env: KEY,
    });
    expect(refused.stdout).toContain("Pass --force");
    expect(refused.requests.map(({ command }) => command)).not.toContain("storage.zones.update");

    const result = await runCli(
      ["stream", "libraries", "replication-regions", "add", "42", "--regions", "la,NY", "--force"],
      { routes, env: KEY },
    );
    expect(result.exit).toBe(0);
    const update = result.requests.find(({ command }) => command === "storage.zones.update") as SentRequest;
    expect(update.path).toBe("/storagezone/9");
    expect(update.body).toEqual({ ReplicationZones: ["NY", "LA"] });
    expect(JSON.parse(result.stdout)).toMatchObject({ replicas: ["NY", "LA"], added: ["LA"] });
  });

  test("add: an unknown code is refused before anything is sent; nothing new sends nothing", async () => {
    const unknown = await runCli(
      ["stream", "libraries", "replication-regions", "add", "42", "--regions", "XX", "--force"],
      { routes, env: KEY },
    );
    expect(unknown.exit).toBe(1);
    expect(unknown.stdout).toContain("XX");
    const same = await runCli(
      ["stream", "libraries", "replication-regions", "add", "42", "--regions", "NY", "--force"],
      {
        routes,
        env: KEY,
      },
    );
    expect(same.exit).toBe(0);
    expect(same.requests.map(({ command }) => command)).toEqual(["stream.libraries.get"]);
  });
});
