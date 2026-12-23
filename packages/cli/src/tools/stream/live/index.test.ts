import { expect, test } from "bun:test";
import { ApiError } from "@bunny.net/openapi-client";
import {
  type CoreClient,
  createToolContext,
  type StreamClient,
} from "@/tools/context.ts";
import {
  assertLiveSettings,
  type LiveStreamModel,
  liveSettingsBody,
  srtOutputProblem,
  streamLiveCreate,
  streamLiveGet,
  streamLiveIngest,
  streamLiveList,
  streamLiveRotateKey,
  streamLiveStart,
  streamLiveStatus,
  streamLiveStop,
  streamLiveThumbnailRemove,
  streamLiveThumbnailSet,
  streamLiveUpdate,
  toLiveEncodingStats,
  toLiveIngest,
  toLiveStream,
  toSamples,
  utcTimestamp,
} from "./index.ts";

interface Call {
  method: string;
  path: string;
  params?: unknown;
  body?: unknown;
  headers?: unknown;
}

const MODEL: LiveStreamModel = {
  videoLibraryId: 12345,
  guid: "0f4e5d6c-0000-0000-0000-000000000001",
  title: "Keynote",
  public: true,
  status: 3,
  dateCreated: "2026-11-23T10:00:00Z",
  streamKey: "bunnylive_secretkey123456",
  playbackUrlHls: "https://vz-1.b-cdn.net/live/playlist.m3u8",
  dvrEnabled: true,
  dvrWindowSeconds: 3600,
  recordVod: true,
  streamType: 0,
  autoStartOnIngestDetected: false,
  availableResolutions: "1080p, 720p",
  outputs: [
    { endpoint: "rtmps://a.rtmp.youtube.com/live2", streamKey: "yt-key" },
  ],
  transcodingMessages: [
    {
      timeStamp: "2026-11-23T10:05:00Z",
      level: 2,
      issueCode: 20,
      message: "Failed over",
    },
  ],
};

/** A fake Stream client answering by "METHOD path", recording every call. */
function fakeStream(
  routes: Record<string, unknown | (() => unknown)>,
  calls: Call[],
): StreamClient {
  const handle =
    (method: string) =>
    (
      path: string,
      init: { params?: unknown; body?: unknown; headers?: unknown } = {},
    ) => {
      calls.push({ method, path, ...init });
      const route = routes[`${method} ${path}`];
      if (typeof route === "function") {
        try {
          return Promise.resolve({ data: route() });
        } catch (err) {
          return Promise.reject(err);
        }
      }
      return Promise.resolve({ data: route });
    };
  return {
    GET: handle("GET"),
    POST: handle("POST"),
    PUT: handle("PUT"),
    PATCH: handle("PATCH"),
    DELETE: handle("DELETE"),
  } as unknown as StreamClient;
}

function setup(
  routes: Record<string, unknown | (() => unknown)>,
  library: Record<string, unknown> = {},
) {
  const calls: Call[] = [];
  const keys: string[] = [];
  const core = {
    GET: () =>
      Promise.resolve({
        data: {
          Id: 12345,
          Name: "my-library",
          ApiKey: "library-key",
          ...library,
        },
      }),
  } as unknown as CoreClient;
  const stream = fakeStream(routes, calls);
  const ctx = createToolContext({
    clients: {
      core,
      streamLibrary: (key: string) => {
        keys.push(key);
        return stream;
      },
    },
  });
  return { ctx, calls, keys };
}

// The Live API sends UTC times without an offset; Date would read them as local time.
test("utcTimestamp marks offset-less API times as UTC and leaves the rest alone", () => {
  expect(utcTimestamp("2026-11-26T20:00:00")).toBe("2026-11-26T20:00:00Z");
  expect(utcTimestamp("2026-11-26T16:18:51.118")).toBe(
    "2026-11-26T16:18:51.118Z",
  );
  expect(utcTimestamp("2026-11-26T20:00")).toBe("2026-11-26T20:00Z");
  expect(utcTimestamp("2026-11-26T20:00:00Z")).toBe("2026-11-26T20:00:00Z");
  expect(utcTimestamp("2026-11-26T16:21:33.0068664Z")).toBe(
    "2026-11-26T16:21:33.0068664Z",
  );
  expect(utcTimestamp("2026-11-26T20:00:00+01:00")).toBe(
    "2026-11-26T20:00:00+01:00",
  );
  expect(utcTimestamp("2026-11-26")).toBe("2026-11-26");
  expect(utcTimestamp(null)).toBeNull();
  expect(utcTimestamp(undefined)).toBeNull();
  expect(utcTimestamp("")).toBeNull();
});

test("toLiveStream and toSamples return API times as UTC", () => {
  const stream = toLiveStream({
    ...MODEL,
    dateCreated: "2026-11-26T16:18:51.118",
    scheduledStartTime: "2026-11-26T20:00:00",
    scheduledEndTime: "2026-11-26T22:00:00",
    startedAt: "2026-11-26T20:00:05.5",
    endedAt: "2026-11-26T21:00:00",
    transcodingMessages: [
      { timeStamp: "2026-11-26T20:30:00", level: 2, issueCode: 20 },
    ],
  });
  expect(stream).toMatchObject({
    createdAt: "2026-11-26T16:18:51.118Z",
    scheduledStart: "2026-11-26T20:00:00Z",
    scheduledEnd: "2026-11-26T22:00:00Z",
    startedAt: "2026-11-26T20:00:05.5Z",
    endedAt: "2026-11-26T21:00:00Z",
  });
  expect(stream.issues[0]?.time).toBe("2026-11-26T20:30:00Z");
  expect(Date.parse(stream.scheduledStart ?? "")).toBe(
    Date.UTC(2026, 10, 26, 20, 0, 0),
  );
  expect(toSamples([{ dateTime: "2026-11-26T20:00:10", value: 3000 }])).toEqual(
    [{ time: "2026-11-26T20:00:10Z", kbps: 3000 }],
  );
});

test("toLiveStream normalizes the model and never carries a stream key", () => {
  const stream = toLiveStream(MODEL);
  expect(stream).toMatchObject({
    id: MODEL.guid,
    status: "preview",
    type: "event",
    dvr: { enabled: true, windowSeconds: 3600 },
    resolutions: ["1080p", "720p"],
    outputs: [
      { endpoint: "rtmps://a.rtmp.youtube.com/live2", hasStreamKey: true },
    ],
    issues: [
      {
        level: "warning",
        code: "LiveFailedOverToBackup",
        message: "Failed over",
      },
    ],
  });
  expect(JSON.stringify(stream)).not.toContain("secretkey");
  expect(JSON.stringify(stream)).not.toContain("yt-key");
});

test("toLiveIngest reads the video library stream key from the SRT URL for RTMP(S) encoders", () => {
  const srt =
    "srt://global.srt.mediadelivery.net:8890?mode=caller&streamid=publish:live/auto%2Dkey123&latency=120000";
  const ingest = toLiveIngest(12345, null, null, {
    rtmps: {
      primaryIngestUrl: "rtmps://global.rtmp.mediadelivery.net/live",
      backupIngestUrl: null,
    },
    srt: { primaryIngestUrl: srt, backupIngestUrl: null },
  });
  expect(ingest.streamKey).toBe("auto-key123");
  // A per-stream ingest never borrows the key from SRT, and no SRT means no key.
  expect(
    toLiveIngest(12345, "abc", null, { srt: { primaryIngestUrl: srt } })
      .streamKey,
  ).toBeNull();
  expect(toLiveIngest(12345, null, null, { srt: null }).streamKey).toBeNull();
});

test("toLiveIngest keeps only the protocols the API returned", () => {
  const ingest = toLiveIngest(12345, "abc", "key", {
    rtmps: {
      primaryIngestUrl: "rtmps://global.rtmp.mediadelivery.net/live",
      backupIngestUrl: null,
    },
    srt: null,
  });
  expect(ingest.rtmps).toEqual({
    primary: "rtmps://global.rtmp.mediadelivery.net/live",
    backup: null,
  });
  expect(ingest.rtmp).toBeNull();
  expect(ingest.srt).toBeNull();
});

test("assertLiveSettings rejects a channel with a VOD and an event over 12 hours", () => {
  expect(() =>
    assertLiveSettings({ type: "channel", recordVod: true }),
  ).toThrow("can't record a VOD");
  const thirteenHours = {
    scheduledStart: "2026-12-01T00:00:00Z",
    scheduledEnd: "2026-12-01T13:00:00Z",
  };
  // Create: an omitted type means an event.
  expect(() => assertLiveSettings(thirteenHours, "event")).toThrow("12 hours");
  expect(() => assertLiveSettings({ ...thirteenHours, type: "event" })).toThrow(
    "12 hours",
  );
  // Update: an omitted type is the stream's current one, which may be a channel; the API decides.
  expect(() => assertLiveSettings(thirteenHours)).not.toThrow();
  expect(() =>
    assertLiveSettings({
      type: "channel",
      scheduledStart: "2026-12-01T00:00:00Z",
      scheduledEnd: "2026-12-03T00:00:00Z",
    }),
  ).not.toThrow();
});

test("liveSettingsBody reads RTMP output keys from the environment and names missing ones", () => {
  const outputs = [
    {
      endpoint: "rtmps://a.rtmp.youtube.com/live2",
      streamKeyEnv: "BUNNY_STREAM_RTMP_OUTPUT_KEY_YOUTUBE",
    },
  ];
  expect(
    liveSettingsBody(
      { outputs },
      { BUNNY_STREAM_RTMP_OUTPUT_KEY_YOUTUBE: "yt-key" },
    ),
  ).toEqual({
    outputs: [
      { endpoint: "rtmps://a.rtmp.youtube.com/live2", streamKey: "yt-key" },
    ],
  });
  expect(() => liveSettingsBody({ outputs }, {})).toThrow(
    "Missing RTMP output stream key: BUNNY_STREAM_RTMP_OUTPUT_KEY_YOUTUBE.",
  );
  expect(liveSettingsBody({ outputs: [] })).toEqual({ outputs: [] });
});

test("stream.live.create takes no RTMP output key as input", () => {
  expect(() =>
    streamLiveCreate.schema.parse({
      library: 12345,
      title: "Simulcast",
      outputs: [
        { endpoint: "rtmps://a.rtmp.youtube.com/live2", streamKey: "yt-key" },
      ],
    }),
  ).toThrow();
});

// An output set up elsewhere can carry URL-level auth; the normalized stream isn't sensitive.
test("toLiveStream masks credentials embedded in output endpoints", () => {
  const stream = toLiveStream({
    ...MODEL,
    outputs: [
      {
        endpoint: "rtmps://alice:hunter2@rtmp.example.com/app",
        streamKey: "k",
      },
      { endpoint: "rtmp://rtmp.example.com/app?auth=hunter2", streamKey: "k" },
    ],
  });
  expect(stream.outputs.map((o) => o.endpoint)).toEqual([
    "rtmps://•••@rtmp.example.com/app",
    "rtmp://rtmp.example.com/app?•••",
  ]);
  expect(JSON.stringify(stream)).not.toContain("hunter2");
});

test("stream.live.create and update refuse endpoints that carry credentials", () => {
  for (const endpoint of [
    "rtmps://alice:hunter2@rtmp.example.com/app",
    "rtmp://rtmp.example.com/app?auth=hunter2",
  ]) {
    const outputs = [
      { endpoint, streamKeyEnv: "BUNNY_STREAM_RTMP_OUTPUT_KEY_1" },
    ];
    expect(() =>
      streamLiveCreate.schema.parse({ library: 12345, title: "x", outputs }),
    ).toThrow("must not carry credentials");
    expect(() =>
      streamLiveUpdate.schema.parse({ library: 12345, stream: "abc", outputs }),
    ).toThrow("must not carry credentials");
  }
});

// On create the API reads an empty list as "inherit the library's outputs", so [] can't mean "none".
test("stream.live.create refuses an empty output list; update takes it as clearing", () => {
  expect(() =>
    streamLiveCreate.schema.parse({
      library: 12345,
      title: "No restream",
      outputs: [],
    }),
  ).toThrow();
  expect(
    streamLiveUpdate.schema.parse({
      library: 12345,
      stream: "abc",
      outputs: [],
    }).outputs,
  ).toEqual([]);
});

test("stream.live.start and stop are destructive: neither can be undone", () => {
  expect(streamLiveStart.kind).toBe("destructive");
  expect(streamLiveStop.kind).toBe("destructive");
});

test("liveSettingsBody maps a DVR window of 0 to DVR off and keeps nulls", () => {
  expect(liveSettingsBody({ dvrWindowSeconds: 0 })).toEqual({
    dvrEnabled: false,
  });
  expect(
    liveSettingsBody({ dvrWindowSeconds: 1800, scheduledEnd: null }),
  ).toEqual({
    dvrEnabled: true,
    dvrWindowSeconds: 1800,
    scheduledEndTime: null,
  });
});

test("stream.live.list pages until every stream is read, using the library's own key", async () => {
  const { ctx, calls, keys } = setup({
    "GET /library/{libraryId}/live": () => {
      const page = (calls.at(-1)?.params as { query: { page: number } }).query
        .page;
      return {
        totalItems: 2,
        items: page === 1 ? [MODEL] : [{ ...MODEL, guid: "second" }],
      };
    },
  });
  const streams = await streamLiveList.invoke(ctx, { library: 12345 });
  expect(streams.map((s) => s.id)).toEqual([MODEL.guid, "second"]);
  expect(keys).toEqual(["library-key"]);
});

test("stream.live.get names the stream on a 404", async () => {
  const { ctx } = setup({
    "GET /library/{libraryId}/live/{streamId}": () => {
      throw new ApiError("Not Found", 404);
    },
  });
  await expect(
    streamLiveGet.invoke(ctx, { library: 12345, stream: "missing" }),
  ).rejects.toThrow("Live stream missing not found.");
});

test("stream.live.create sends only given settings and rewords the concurrency limit", async () => {
  const { ctx, calls } = setup({
    "POST /library/{libraryId}/live": MODEL,
  });
  await streamLiveCreate.invoke(ctx, {
    library: 12345,
    title: "Keynote",
    type: "channel",
    autoStart: true,
  });
  expect(calls.at(-1)?.body).toEqual({
    title: "Keynote",
    public: true,
    streamType: 1,
    autoStartOnIngestDetected: true,
  });

  const limited = setup({
    "POST /library/{libraryId}/live": () => {
      throw new ApiError("Too many", 429);
    },
  });
  await expect(
    streamLiveCreate.invoke(limited.ctx, { library: 12345, title: "Again" }),
  ).rejects.toThrow("limit of concurrent live streams");
});

test("stream.live.update sends a merge patch and refuses an empty change", async () => {
  const { ctx, calls } = setup({
    "PATCH /library/{libraryId}/live/{streamId}": MODEL,
  });
  await streamLiveUpdate.invoke(ctx, {
    library: 12345,
    stream: MODEL.guid,
    title: "Renamed",
    scheduledEnd: null,
  });
  const call = calls.at(-1);
  expect(call?.body).toEqual({ title: "Renamed", scheduledEndTime: null });
  expect(call?.headers).toEqual({
    "Content-Type": "application/merge-patch+json",
  });

  await expect(
    streamLiveUpdate.invoke(ctx, { library: 12345, stream: MODEL.guid }),
  ).rejects.toThrow("No live stream changes requested.");
});

// The preview API wraps the stop response in a StatusModel envelope.
test("stream.live.stop reads the stream from a { data } envelope or a bare model", async () => {
  const ended = { ...MODEL, status: 5 };
  for (const answer of [
    { data: ended, success: true, statusCode: 200 },
    ended,
  ]) {
    const { ctx } = setup({
      "PUT /library/{libraryId}/live/{streamId}/stop": answer,
    });
    const stream = await streamLiveStop.invoke(ctx, {
      library: 12345,
      stream: MODEL.guid,
    });
    expect(stream).toMatchObject({
      id: MODEL.guid,
      title: "Keynote",
      status: "ended",
    });
  }
});

test("stream.live.stop refuses a response with no live stream in it", async () => {
  const { ctx } = setup({
    "PUT /library/{libraryId}/live/{streamId}/stop": {
      success: true,
      statusCode: 200,
    },
  });
  await expect(
    streamLiveStop.invoke(ctx, { library: 12345, stream: MODEL.guid }),
  ).rejects.toThrow("The API returned no live stream after stopping it.");
});

test("stream.live.ingest returns the key with the stream's endpoints", async () => {
  const { ctx } = setup({
    "GET /library/{libraryId}/live/{streamId}": {
      ...MODEL,
      ingestEndpoints: {
        srt: {
          primaryIngestUrl:
            "srt://global.srt.mediadelivery.net:8890?streamid=publish:live/bunnylive_secretkey123456",
        },
      },
    },
  });
  const ingest = await streamLiveIngest.invoke(ctx, {
    library: 12345,
    stream: MODEL.guid,
  });
  expect(ingest.streamKey).toBe("bunnylive_secretkey123456");
  expect(ingest.srt?.primary).toContain("publish:live/");
  expect(streamLiveIngest.sensitive).toBe(true);
});

test("stream.live.rotatekey re-reads the endpoints, since SRT URLs carry the key", async () => {
  const { ctx, calls } = setup({
    "PUT /library/{libraryId}/live/{streamId}/regenerate-key": {
      ...MODEL,
      streamKey: "bunnylive_newkey",
    },
    "GET /library/{libraryId}/live/ingest-endpoints": {
      rtmps: { primaryIngestUrl: "rtmps://global.rtmp.mediadelivery.net/live" },
    },
  });
  const ingest = await streamLiveRotateKey.invoke(ctx, {
    library: 12345,
    stream: MODEL.guid,
  });
  expect(ingest.streamKey).toBe("bunnylive_newkey");
  expect(calls.map((c) => `${c.method} ${c.path}`)).toContain(
    "GET /library/{libraryId}/live/ingest-endpoints",
  );
  expect(streamLiveRotateKey.kind).toBe("destructive");
});

test("stream.live.status tolerates a missing bitrate sample", async () => {
  const { ctx } = setup({
    "GET /library/{libraryId}/live/{streamId}": MODEL,
    "GET /library/{libraryId}/live/{streamId}/status": {
      readyToStart: true,
      primaryLive: true,
      backupLive: false,
      lastPingAgo: 1200,
      duration: null,
    },
    "GET /library/{libraryId}/live/{streamId}/current-bitrate": () => {
      throw new ApiError("Not Found", 404);
    },
  });
  const report = await streamLiveStatus.invoke(ctx, {
    library: 12345,
    stream: MODEL.guid,
  });
  expect(report).toMatchObject({
    status: "preview",
    readyToStart: true,
    primaryLive: true,
    bitrateKbps: null,
    lastPingMs: 1200,
  });
});

test("stream.live.rotatekey keeps the new key when the endpoints can't be read back", async () => {
  const { ctx } = setup({
    "PUT /library/{libraryId}/live/{streamId}/regenerate-key": {
      ...MODEL,
      streamKey: "bunnylive_newkey",
      ingestEndpoints: {
        rtmps: {
          primaryIngestUrl: "rtmps://global.rtmp.mediadelivery.net/live",
        },
        srt: { primaryIngestUrl: "srt://old?streamid=publish:live/oldkey" },
      },
    },
    "GET /library/{libraryId}/live/ingest-endpoints": () => {
      throw new ApiError("Bad Gateway", 502);
    },
  });
  const ingest = await streamLiveRotateKey.invoke(ctx, {
    library: 12345,
    stream: MODEL.guid,
  });
  expect(ingest.streamKey).toBe("bunnylive_newkey");
  expect(ingest.rtmps?.primary).toBe(
    "rtmps://global.rtmp.mediadelivery.net/live",
  );
  expect(ingest.srt).toBeNull();
  expect(ingest.warning).toContain("couldn't be read back");
  // Host-neutral: the CLI adds its own command.
  expect(ingest.warning).not.toContain("bunny ");
});

test("stream.live.thumbnail.remove tells a missing thumbnail from a missing stream", async () => {
  const notFound = () => {
    throw new ApiError("Not Found", 404);
  };
  const noThumbnail = setup({
    "DELETE /library/{libraryId}/live/{streamId}/thumbnail": notFound,
    "GET /library/{libraryId}/live/{streamId}": MODEL,
  });
  await expect(
    streamLiveThumbnailRemove.invoke(noThumbnail.ctx, {
      library: 12345,
      stream: MODEL.guid,
    }),
  ).rejects.toThrow("has no custom thumbnail to remove");

  const noStream = setup({
    "DELETE /library/{libraryId}/live/{streamId}/thumbnail": notFound,
    "GET /library/{libraryId}/live/{streamId}": notFound,
  });
  await expect(
    streamLiveThumbnailRemove.invoke(noStream.ctx, {
      library: 12345,
      stream: MODEL.guid,
    }),
  ).rejects.toThrow(`Live stream ${MODEL.guid} not found.`);
});

test("toLiveEncodingStats reads offset-less chart buckets as UTC", () => {
  const stats = toLiveEncodingStats(12345, {
    hourly: true,
    total: {
      totalEncodingSeconds: 60,
      encodingSecondsChart: { "2026-11-26T20:00:00": 60 },
    },
  } as Parameters<typeof toLiveEncodingStats>[1]);
  expect(stats.total.chart).toEqual({ "2026-11-26T20:00:00Z": 60 });
});

// The variable name is caller input: an open selector could read any secret and send it to the caller's endpoint.
test("streamKeyEnv only names dedicated RTMP output key variables", () => {
  for (const streamKeyEnv of [
    "AWS_SECRET_ACCESS_KEY",
    "BUNNYNET_API_KEY",
    "BUNNY_STREAM_RTMP_OUTPUT_KEY_",
  ]) {
    expect(() =>
      streamLiveUpdate.schema.parse({
        library: 12345,
        stream: "abc",
        outputs: [
          { endpoint: "rtmps://a.rtmp.youtube.com/live2", streamKeyEnv },
        ],
      }),
    ).toThrow("BUNNY_STREAM_RTMP_OUTPUT_KEY_<name>");
  }
  expect(
    streamLiveUpdate.schema.parse({
      library: 12345,
      stream: "abc",
      outputs: [
        {
          endpoint: "rtmps://a.rtmp.youtube.com/live2",
          streamKeyEnv: "BUNNY_STREAM_RTMP_OUTPUT_KEY_YOUTUBE",
        },
      ],
    }).outputs,
  ).toHaveLength(1);
});

// The API returns the auto-create endpoints whether or not auto-create is on.
test("stream.live.ingest says when the library's auto-create is off", async () => {
  const endpoints = {
    "GET /library/{libraryId}/live/ingest-endpoints": {
      rtmps: { primaryIngestUrl: "rtmps://global.rtmp.mediadelivery.net/live" },
    },
  };
  const off = setup(endpoints, { Live: { AutoCreate: { Enabled: false } } });
  const disabled = await streamLiveIngest.invoke(off.ctx, { library: 12345 });
  expect(disabled.autoCreateEnabled).toBe(false);
  expect(disabled.warning).toContain("Auto-create is turned off");

  const on = setup(endpoints, { Live: { AutoCreate: { Enabled: true } } });
  const enabled = await streamLiveIngest.invoke(on.ctx, { library: 12345 });
  expect(enabled.autoCreateEnabled).toBe(true);
  expect(enabled.warning).toBeUndefined();

  // A library model without the setting changes nothing.
  const unknown = await streamLiveIngest.invoke(setup(endpoints).ctx, {
    library: 12345,
  });
  expect(unknown.autoCreateEnabled).toBeUndefined();
  expect(unknown.warning).toBeUndefined();
});

// The URL is model-facing input; a presigned or userinfo URL is a credential.
test("stream.live.thumbnail.set refuses URLs that carry credentials", () => {
  const parse = (url: string) =>
    streamLiveThumbnailSet.schema.safeParse({
      library: 12345,
      stream: "abc",
      url,
    }).success;
  expect(
    parse(
      "https://bucket.s3.amazonaws.com/poster.jpg?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=abc",
    ),
  ).toBe(false);
  expect(parse("https://alice:hunter2@example.com/poster.jpg")).toBe(false);
  expect(
    parse("https://acct.blob.core.windows.net/c/poster.jpg?sv=1&sig=abc"),
  ).toBe(false);
  expect(parse("https://example.com/poster.jpg?token=abc")).toBe(false);
  expect(parse("https://example.com/poster.jpg")).toBe(true);
  expect(parse("https://example.com/poster.jpg?w=1200&format=webp")).toBe(true);
});

const SRT_URL =
  "srt://ingest.example.com:9000?streamid=feed-1&passphrase=correct-horse-battery&latency=200000&mode=caller";

test("srtOutputProblem takes a complete srt://host:port URL with the supported options", () => {
  for (const url of [
    "srt://ingest.example.com:9000",
    "srt://ingest.example.com:9000/",
    "srt://203.0.113.7:9000?streamid=a%20b",
    "srt://[2001:db8::1]:9000?passphrase=0123456789&pbkeylen=16",
    SRT_URL,
  ]) {
    expect(srtOutputProblem(url)).toBeUndefined();
  }
  for (const [url, problem] of [
    ["SRT://ingest.example.com:9000", "must start with srt://"],
    ["rtmp://ingest.example.com/app", "must start with srt://"],
    ["srt://ingest.example.com", "srt://host:port"],
    ["srt://ingest.example.com:9000/live", "srt://host:port"],
    ["srt://u:p@ingest.example.com:9000", "srt://host:port"],
    ["srt://ingest.example.com:9000#x", "srt://host:port"],
    ["srt://ingest.example.com:70000", "port must be 1 to 65535"],
    ["srt://ingest.example.com:9000?streamid=a b", "whitespace"],
    ['srt://ingest.example.com:9000?streamid="a"', "quotes"],
    ["srt://ingest.example.com:9000?token=x", "unsupported option"],
    ["srt://h:9000?passphrase:publishing-password", "must be name=value"],
    ["srt://h:9000?streamid=a&streamid=b", "streamid is set more than once"],
    ["srt://h:9000?passphrase=short", "passphrase must be 10 to 79"],
    ["srt://h:9000?latency=1000", "latency must be 20000 to 2147483646"],
    ["srt://h:9000?mode=listener", "mode can only be caller"],
    ["srt://h:9000?pbkeylen=x", "pbkeylen must be a number"],
    ["srt://h:9000?streamid=%zz", "isn't validly percent-encoded"],
  ] as const) {
    expect(srtOutputProblem(url)).toContain(problem);
  }
  // A reason never quotes the URL: an option missing its "=" is all secret.
  expect(
    srtOutputProblem("srt://h:9000?passphrase:publishing-password"),
  ).not.toContain("publishing-password");
});

test("liveSettingsBody reads SRT output URLs from the environment, after RTMP outputs", () => {
  const outputs = [
    {
      endpoint: "rtmps://a.rtmp.youtube.com/live2",
      streamKeyEnv: "BUNNY_STREAM_RTMP_OUTPUT_KEY_1",
    },
    { protocol: "srt" as const, urlEnv: "BUNNY_STREAM_SRT_OUTPUT_URL_1" },
  ];
  expect(
    liveSettingsBody(
      { outputs },
      {
        BUNNY_STREAM_RTMP_OUTPUT_KEY_1: "yt-key",
        BUNNY_STREAM_SRT_OUTPUT_URL_1: ` ${SRT_URL} `,
      },
    ),
  ).toEqual({
    outputs: [
      { endpoint: "rtmps://a.rtmp.youtube.com/live2", streamKey: "yt-key" },
      { protocol: 1, endpoint: SRT_URL },
    ],
  });
  expect(() =>
    liveSettingsBody({ outputs }, { BUNNY_STREAM_RTMP_OUTPUT_KEY_1: "yt-key" }),
  ).toThrow("Missing SRT output URL: BUNNY_STREAM_SRT_OUTPUT_URL_1.");
});

test("liveSettingsBody refuses an invalid SRT URL without echoing it", () => {
  const outputs = [
    { protocol: "srt" as const, urlEnv: "BUNNY_STREAM_SRT_OUTPUT_URL_1" },
  ];
  let message = "";
  try {
    liveSettingsBody(
      { outputs },
      {
        BUNNY_STREAM_SRT_OUTPUT_URL_1:
          "srt://h:9000?passphrase=hunter2&streamid=secret-id",
      },
    );
  } catch (err) {
    message = (err as Error).message;
  }
  expect(message).toContain(
    "Invalid SRT output URL in BUNNY_STREAM_SRT_OUTPUT_URL_1: passphrase must be 10 to 79",
  );
  expect(message).not.toContain("hunter2");
  expect(message).not.toContain("secret-id");
});

// The URL is the credential, so neither it nor an open variable name can be input.
test("SRT outputs only name dedicated URL variables, never the URL", () => {
  for (const output of [
    { protocol: "srt", urlEnv: "AWS_SECRET_ACCESS_KEY" },
    { protocol: "srt", urlEnv: "BUNNY_STREAM_RTMP_OUTPUT_KEY_1" },
    { protocol: "srt", endpoint: SRT_URL },
    {
      protocol: "srt",
      urlEnv: "BUNNY_STREAM_SRT_OUTPUT_URL_1",
      endpoint: SRT_URL,
    },
    { endpoint: SRT_URL, streamKeyEnv: "BUNNY_STREAM_RTMP_OUTPUT_KEY_1" },
  ]) {
    expect(() =>
      streamLiveUpdate.schema.parse({
        library: 12345,
        stream: "abc",
        outputs: [output],
      }),
    ).toThrow();
  }
  expect(
    streamLiveCreate.schema.parse({
      library: 12345,
      title: "Contribution feed",
      outputs: [
        { protocol: "srt", urlEnv: "BUNNY_STREAM_SRT_OUTPUT_URL_STUDIO" },
      ],
    }).outputs,
  ).toHaveLength(1);
});

test("toLiveStream labels each output's protocol and masks an SRT URL's options", () => {
  const stream = toLiveStream({
    ...MODEL,
    outputs: [
      { endpoint: "rtmps://a.rtmp.youtube.com/live2", streamKey: "yt-key" },
      { protocol: 1, endpoint: SRT_URL, streamKey: null },
      // An output from an older response, without the protocol field.
      { endpoint: "srt://backup.example.com:9001?passphrase=0123456789" },
    ],
  });
  expect(stream.outputs).toEqual([
    {
      protocol: "rtmp",
      endpoint: "rtmps://a.rtmp.youtube.com/live2",
      hasStreamKey: true,
    },
    {
      protocol: "srt",
      endpoint: "srt://ingest.example.com:9000?•••",
      hasStreamKey: false,
    },
    {
      protocol: "srt",
      endpoint: "srt://backup.example.com:9001?•••",
      hasStreamKey: false,
    },
  ]);
  expect(JSON.stringify(stream)).not.toContain("correct-horse");
  expect(JSON.stringify(stream)).not.toContain("0123456789");
});

test("toLiveStream names the concurrent publishing limit issue", () => {
  const stream = toLiveStream({
    ...MODEL,
    transcodingMessages: [
      { timeStamp: "2026-12-08T10:00:00Z", level: 3, issueCode: 26 },
    ],
  });
  expect(stream.issues[0]?.code).toBe("LiveConcurrentStreamLimitReached");
});
