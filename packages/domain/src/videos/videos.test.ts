/**
 * Stream videos below the CLI: TUS over a fake `Web` (offsets, resuming,
 * giving up), the transcription estimate, and titles from names.
 * Uploading and transcribing end to end are in packages/cli/src/stream.scenarios.test.ts.
 */
import { createHash } from "node:crypto";
import { Effect, Exit, Layer } from "effect";
import { describe, expect, test } from "vitest";
import { localFileInMemory, type RangeRead } from "../kernel/ports/local-file.ts";
import { progressRecorder, type WaitEvent } from "../kernel/ports/progress.ts";
import { type WebCall, WebFailed, type WebFake, type WebRequest, webInMemory } from "../kernel/ports/web.ts";
import { instantClock } from "../kernel/testing.ts";
import { estimateTranscription, TUS_ENDPOINT, titleFrom, tusHeaders, tusUpload } from "./index.ts";

const failureOf = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? (exit.cause.reasons[0] as { error?: unknown } | undefined)?.error : undefined;

const bytes = new TextEncoder().encode("0123456789");

/** A TUS server keeping what it was sent. */
const tusServer = () => {
  let held = 0;
  return (request: WebRequest): WebFake => {
    if (request.method === "POST") return { status: 201, headers: { location: "/tusupload/u1" } };
    if (request.method === "HEAD") return { status: 200, headers: { "upload-offset": String(held) } };
    held = Number(request.headers?.["Upload-Offset"]) + (request.body as Uint8Array).length;
    return { status: 204, headers: { "upload-offset": String(held) } };
  };
};

const upload = (server: (request: WebRequest, call: number) => WebFake, chunk = 4) => {
  const calls: WebCall[] = [];
  const events: WaitEvent[] = [];
  const reads: RangeRead[] = [];
  const clock = instantClock(Date.UTC(2026, 11, 16));
  const files = new Map([["clips/launch.mp4", bytes]]);
  return Effect.runPromiseExit(
    tusUpload({
      library: 42,
      key: "lib-key",
      video: "abc",
      path: "clips/launch.mp4",
      size: 10,
      title: "Launch",
      chunk,
    }).pipe(
      Effect.provide(
        Layer.mergeAll(webInMemory(server, calls), progressRecorder(events), localFileInMemory(files, reads)),
      ),
      clock.provide,
    ),
  ).then((exit) => ({ exit, calls, events, clock, reads }));
};

/** Each range read, as `offset+length`. */
const ranges = (reads: ReadonlyArray<RangeRead>) => reads.map((each) => `${each.offset}+${each.length}`);

describe("uploading with TUS", () => {
  test("signs with the library's key without sending it, and sends the file in chunks", async () => {
    const { exit, calls, events, reads } = await upload(tusServer());
    expect(Exit.isSuccess(exit)).toBe(true);
    // Never the whole file: each PATCH reads only its own range.
    expect(ranges(reads)).toEqual(["0+4", "4+4", "8+2"]);
    expect(calls.map(({ method, url, body }) => `${method} ${url} ${body ?? ""}`.trim())).toEqual([
      `POST ${TUS_ENDPOINT}`,
      "PATCH https://video.bunnycdn.com/tusupload/u1 4",
      "PATCH https://video.bunnycdn.com/tusupload/u1 4",
      "PATCH https://video.bunnycdn.com/tusupload/u1 2",
    ]);
    const expires = Math.floor(Date.UTC(2026, 11, 16) / 1000) + 6 * 3600;
    expect(calls[0]?.headers).toMatchObject({
      AuthorizationSignature: createHash("sha256").update(`42lib-key${expires}abc`).digest("hex"),
      AuthorizationExpire: String(expires),
      VideoId: "abc",
      LibraryId: "42",
      "Upload-Length": "10",
      "Upload-Metadata": `title ${btoa("Launch")}`,
    });
    expect(JSON.stringify(calls)).not.toContain("lib-key");
    expect(calls.slice(1).map((call) => call.headers["Upload-Offset"])).toEqual(["0", "4", "8"]);
    expect(
      events.filter((event) => event._tag === "Advanced").map((event) => event._tag === "Advanced" && event.done),
    ).toEqual([0, 4, 8, 10]);
  });

  test("a dropped chunk resumes from what the server holds", async () => {
    // The connection drops during the second chunk, after the server kept 2 of its 4 bytes.
    let held = 0;
    let dropped = false;
    const server = (request: WebRequest): WebFake => {
      if (request.method === "POST") return { status: 201, headers: { location: "/tusupload/u1" } };
      if (request.method === "HEAD") return { status: 200, headers: { "upload-offset": String(held) } };
      const offset = Number(request.headers?.["Upload-Offset"]);
      if (offset === 4 && !dropped) {
        dropped = true;
        held = 6;
        return new WebFailed({ url: request.url, reason: "connection reset" });
      }
      held = offset + (request.body as Uint8Array).length;
      return { status: 204, headers: { "upload-offset": String(held) } };
    };
    const { exit, calls, reads } = await upload(server);
    expect(Exit.isSuccess(exit)).toBe(true);
    expect(calls.map((call) => `${call.method} ${call.headers["Upload-Offset"] ?? ""}`.trim())).toEqual([
      "POST",
      "PATCH 0",
      "PATCH 4",
      "HEAD",
      "PATCH 6",
    ]);
    // The resumed chunk is read again from the server's offset, not the one that failed.
    expect(ranges(reads)).toEqual(["0+4", "4+4", "6+4"]);
  });

  test("a chunk that keeps failing stops the upload, saying where", async () => {
    const { exit, clock } = await upload(
      (request): WebFake =>
        request.method === "POST"
          ? { status: 201, headers: { location: "/tusupload/u1" } }
          : request.method === "HEAD"
            ? { status: 200, headers: { "upload-offset": "0" } }
            : { status: 503 },
    );
    expect(failureOf(exit)).toMatchObject({
      _tag: "ApiRejected",
      reason: "the upload stalled at 0 of 10 bytes after 3 tries (HTTP 503)",
    });
    expect(clock.sleeps).toEqual([1000, 1500]);
  });

  test("a refused signature says the library's key may have been reset", async () => {
    const { exit } = await upload(() => ({ status: 401 }));
    expect(failureOf(exit)).toMatchObject({ status: 401, reason: expect.stringContaining("key may have been reset") });
  });

  test("the signature is SHA-256 of library, key, expiry and video", async () => {
    const headers = await Effect.runPromise(tusHeaders(1, "k", "v", 2));
    expect(headers.AuthorizationSignature).toBe(createHash("sha256").update("1k2v").digest("hex"));
  });
});

describe("what transcribing costs", () => {
  test("a known source is billed once with each target: a single figure", () => {
    expect(estimateTranscription(125, ["de", "fr", "EN"], "en")).toMatchObject({
      minutes: 3,
      languages: ["en", "de", "fr"],
      sourceDetected: false,
      cost: { min: 0.9, max: 0.9 },
      summary:
        "About $0.90 for 3 languages (en, de, fr, with the en source transcript) on a 3 min video ($0.10 per language-minute).",
    });
  });

  test("a detected source may be one more language: a range", () => {
    expect(estimateTranscription(60, ["de"], undefined)).toMatchObject({
      cost: { min: 0.1, max: 0.2 },
      summary: expect.stringContaining("$0.10-$0.20"),
    });
  });

  test("before the length is known, only the rate", () => {
    expect(estimateTranscription(0, [], undefined)).toEqual({
      languages: [],
      sourceDetected: true,
      summary:
        "Billed at $0.10 per language-minute for the source-language transcript; the video's length isn't known yet.",
    });
  });
});

test("a title from a file's path or a URL's", () => {
  expect(titleFrom("videos/My%20Launch.final.mp4")).toBe("My Launch.final");
  expect(titleFrom("/clip")).toBe("clip");
});

test("a file that shrank since it was measured stops the upload rather than sending it short", async () => {
  const calls: WebCall[] = [];
  const exit = await Effect.runPromiseExit(
    tusUpload({ library: 42, key: "k", video: "abc", path: "a.mp4", size: 10, title: "a", chunk: 8 }).pipe(
      Effect.provide(
        Layer.mergeAll(webInMemory(tusServer(), calls), localFileInMemory(new Map([["a.mp4", bytes.slice(0, 9)]]))),
      ),
      instantClock().provide,
    ),
  );
  expect(failureOf(exit)).toMatchObject({ _tag: "LocalFileFailed", reason: "it changed size while uploading" });
  expect(calls.map((call) => call.method)).toEqual(["POST", "PATCH"]);
});
