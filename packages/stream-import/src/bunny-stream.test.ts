import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { BunnyStream } from "./bunny-stream.ts";
import { MAX_RATE_LIMIT_RETRIES } from "./constants.ts";
import type { Logger } from "./contracts.ts";
import { createStreamClient } from "./stream-client.ts";

const silentLogger: Logger = {
  log: () => {},
  debug: () => {},
  info: () => {},
  success: () => {},
  warn: () => {},
  error: () => {},
  dim: () => {},
};

function json(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

function makeClient(libraryId = 12345) {
  return new BunnyStream({
    client: createStreamClient({ apiKey: "test-key", userAgent: "test-agent" }),
    libraryId,
    requestTimeout: 5_000,
    processingTimeout: 30_000,
    logger: silentLogger,
    retryWait: async () => {},
  });
}

const page = (items: number[], currentPage: number, totalItems: number) =>
  json({
    items: items.map((n) => ({ guid: `v${n}`, title: `Video ${n}` })),
    totalItems,
    currentPage,
    itemsPerPage: 100,
  });

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

const originalFetch = globalThis.fetch;
let fetchMock: ReturnType<typeof mock>;

beforeEach(() => {
  fetchMock = mock();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("requests", () => {
  test("sends the library key as AccessKey to the library path", async () => {
    fetchMock.mockResolvedValue(page([], 1, 0));

    await makeClient().listVideos();

    const request = fetchMock.mock.calls[0]?.[0] as Request;
    expect(request.headers.get("AccessKey")).toBe("test-key");
    expect(request.url).toContain(
      "https://video.bunnycdn.com/library/12345/videos",
    );
  });

  test("rejects a library ID that is not a positive integer", () => {
    expect(() => makeClient(0)).toThrow(/Invalid Bunny library ID/);
  });
});

describe("pagination", () => {
  test("stops from the counters without a wasted request on an exact page multiple", async () => {
    fetchMock
      .mockResolvedValueOnce(page(range(100), 1, 150))
      .mockResolvedValueOnce(page(range(50), 2, 150));
    expect(await makeClient().listVideos()).toHaveLength(150);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(page(range(100), 1, 100));
    expect(await makeClient().listVideos()).toHaveLength(100);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("falls back to the page-size heuristic when the envelope omits counters", async () => {
    fetchMock
      .mockResolvedValueOnce(
        json({ items: range(1000).map((n) => ({ guid: `v${n}` })) }),
      )
      .mockResolvedValueOnce(json({ items: [{ guid: "tail" }] }));

    expect(await makeClient().listVideos()).toHaveLength(1001);
  });
});

describe("errors", () => {
  test("getVideo returns null on 404 and surfaces Stream's message otherwise", async () => {
    fetchMock.mockResolvedValueOnce(
      json({ success: false, message: "not found" }, { status: 404 }),
    );
    await expect(makeClient().getVideo("abc")).resolves.toBeNull();

    fetchMock.mockImplementation(async () =>
      json({ message: "Boom", statusCode: 500 }, { status: 500 }),
    );
    await expect(makeClient().getVideo("abc")).rejects.toThrow("Boom");
  });

  test("retries a GET on 5xx but never a POST", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 502 }))
      .mockResolvedValueOnce(page([1], 1, 1));
    expect(await makeClient().listVideos()).toHaveLength(1);

    fetchMock.mockReset();
    fetchMock.mockResolvedValue(json({ message: "Boom" }, { status: 500 }));
    await expect(makeClient().createCollection("x")).rejects.toThrow("Boom");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

test("setVideoMetadata keeps the video's other metaTags", async () => {
  fetchMock
    .mockResolvedValueOnce(
      json({
        guid: "v1",
        metaTags: [
          { property: "owner", value: "marketing" },
          { property: "vimeoId", value: "old" },
        ],
      }),
    )
    .mockResolvedValueOnce(json({ success: true }));

  await makeClient().setVideoMetadata("v1", {
    sourceId: "42",
    sourceIdProperty: "vimeoId",
  });

  const update = fetchMock.mock.calls[1]?.[0] as Request;
  await expect(update.clone().json()).resolves.toEqual({
    metaTags: [
      { property: "owner", value: "marketing" },
      { property: "vimeoId", value: "42" },
    ],
  });
});

test("waitForVideoProcessing rides out transient poll errors but fails after more than three in a row", async () => {
  const boom = () => json({ message: "Boom" }, { status: 500 });
  const client = new BunnyStream({
    client: createStreamClient({ apiKey: "k", userAgent: "t" }),
    libraryId: 1,
    requestTimeout: 5_000,
    processingTimeout: 30_000,
    logger: silentLogger,
    pollIntervalMs: 0,
    retryWait: async () => {},
  });
  fetchMock
    .mockResolvedValueOnce(boom())
    .mockResolvedValueOnce(boom())
    .mockResolvedValueOnce(boom())
    .mockResolvedValueOnce(json({ guid: "v", status: 3 }))
    .mockResolvedValueOnce(boom())
    .mockResolvedValueOnce(json({ guid: "v", status: 4 }));
  await expect(client.waitForVideoProcessing("v")).resolves.toMatchObject({
    success: true,
  });

  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => boom());
  await expect(client.waitForVideoProcessing("v")).rejects.toThrow("Boom");
  // Four polls, each retried by the middleware before the poll counts it as an error.
  expect(fetchMock).toHaveBeenCalledTimes(4 * (MAX_RATE_LIMIT_RETRIES + 1));
});

describe("rate limiting", () => {
  const limited = () =>
    new Response(null, { status: 429, headers: { "retry-after": "1" } });

  test("replays a POST body after a 429 and returns the eventual success", async () => {
    fetchMock
      .mockResolvedValueOnce(limited())
      .mockResolvedValueOnce(json({ guid: "col-1", name: "Holiday" }));

    await expect(
      makeClient().createCollection("Holiday"),
    ).resolves.toMatchObject({ guid: "col-1" });

    const replayed = fetchMock.mock.calls[1]?.[0] as Request;
    await expect(replayed.clone().json()).resolves.toEqual({ name: "Holiday" });
  });

  test("replays under a fresh deadline rather than the original request's expired signal", async () => {
    const abortedAtSend: boolean[] = [];
    fetchMock.mockImplementation(async (request: Request) => {
      abortedAtSend.push(request.signal.aborted);
      return abortedAtSend.length === 1
        ? limited()
        : json({ guid: "col-1", name: "Holiday" });
    });
    const client = new BunnyStream({
      client: createStreamClient({ apiKey: "k", userAgent: "t" }),
      libraryId: 1,
      requestTimeout: 1,
      processingTimeout: 30_000,
      logger: silentLogger,
      retryWait: () => new Promise((r) => setTimeout(r, 10)),
    });

    await client.createCollection("Holiday");

    expect(abortedAtSend).toEqual([false, false]);
  });

  test("does not replay once the caller has cancelled during the back-off", async () => {
    fetchMock.mockResolvedValue(limited());
    const controller = new AbortController();
    const client = new BunnyStream({
      client: createStreamClient({ apiKey: "k", userAgent: "t" }),
      libraryId: 1,
      requestTimeout: 30_000,
      processingTimeout: 30_000,
      logger: silentLogger,
      retryWait: async () => controller.abort(),
    });

    await expect(client.getVideo("abc", controller.signal)).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("gives up with a clear error after the per-request retry budget", async () => {
    fetchMock.mockResolvedValue(limited());

    await expect(makeClient().listVideos()).rejects.toThrow(
      /rate limit exceeded after 5 retries/,
    );
    // 1 original + 5 retries.
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });
});

describe("fetchVideoFromUrl", () => {
  test("returns the GUID Bunny sends back and passes the collection as a query param", async () => {
    fetchMock.mockResolvedValue(json({ success: true, id: "guid-123" }));

    const result = await makeClient().fetchVideoFromUrl(
      { url: "https://cdn.example.com/a.mp4", title: "A" },
      "col-9",
    );

    expect(result).toEqual({ success: true, videoId: "guid-123" });
    const request = fetchMock.mock.calls[0]?.[0] as Request;
    expect(request.url).toContain("collectionId=col-9");
  });

  test("reports a missing ID or a rejected fetch as a failure instead of throwing", async () => {
    fetchMock.mockResolvedValueOnce(json({ success: true, statusCode: 200 }));
    const noId = await makeClient().fetchVideoFromUrl({
      url: "https://cdn.example.com/a.mp4",
    });
    expect(noId.success).toBe(false);
    expect(noId.error).toMatch(/no video ID/i);
    expect(noId.indeterminate).toBe(true);

    fetchMock.mockResolvedValueOnce(
      json({ success: false, message: "Invalid URL" }, { status: 400 }),
    );
    const rejected = await makeClient().fetchVideoFromUrl({
      url: "https://cdn.example.com/a.mp4",
    });
    expect(rejected.success).toBe(false);
    expect(rejected.error).toContain("Invalid URL");
  });
});

describe("waitForListing", () => {
  const rateLimited = () =>
    new BunnyStream({
      client: createStreamClient({ apiKey: "test-key" }),
      libraryId: 12345,
      requestTimeout: 5_000,
      processingTimeout: 30_000,
      logger: silentLogger,
    });

  test("gives up at its deadline or a pause, even inside a five-minute rate-limit wait", async () => {
    fetchMock.mockImplementation(async () =>
      json({}, { status: 429, headers: { "retry-after": "300" } }),
    );

    expect(await rateLimited().waitForListing(["v1"], undefined, 20)).toBe(
      false,
    );
    const paused = AbortSignal.timeout(20);
    expect(await rateLimited().waitForListing(["v1"], paused)).toBe(false);
  });
});

describe("getOrCreateCollection", () => {
  test("lists collections once, serves hits from cache, and caches what it creates", async () => {
    fetchMock
      .mockResolvedValueOnce(
        json({
          items: [{ guid: "c1", name: "Holiday" }],
          totalItems: 1,
          currentPage: 1,
          itemsPerPage: 100,
        }),
      )
      .mockResolvedValueOnce(json({ guid: "new-1", name: "Fresh" }));

    const client = makeClient();
    await expect(
      client.getOrCreateCollection("holiday"),
    ).resolves.toMatchObject({ guid: "c1" });
    await client.getOrCreateCollection("Fresh");
    await client.getOrCreateCollection("Fresh");

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
