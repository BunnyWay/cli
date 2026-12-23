import { createHmac } from "node:crypto";
import { UserError } from "@bunny.net/openapi-client";
import type { components } from "@bunny.net/openapi-client/stream-live";
import { z } from "zod";
import type { ToolEnv } from "@/tools/context.ts";

export type LiveStreamModel = components["schemas"]["LiveStreamModel"];
export type CreateLiveStreamModel =
  components["schemas"]["CreateLiveStreamModel"];
export type PatchLiveStreamModel =
  components["schemas"]["PatchLiveStreamModel"];
export type IngestEndpointsModel = components["schemas"]["IngestEndpoints"];
export type LiveStreamStatusModel =
  components["schemas"]["LiveStreamStatusModel"];
export type BitrateEntryModel = components["schemas"]["RedisBitrateEntry"];
export type LiveEncodingStatisticsModel =
  components["schemas"]["LiveEncodingStatisticsModel"];

/** `LiveStreamStatus` values, indexed by their integer code. */
export const LIVE_STATUSES = [
  "unknown",
  "created",
  "scheduled",
  "preview",
  "running",
  "ended",
  "vodProcessing",
  "error",
] as const;
export type LiveStatus = (typeof LIVE_STATUSES)[number];

/** Human labels for the statuses, as the dashboard shows them. */
export const LIVE_STATUS_LABELS: Record<LiveStatus, string> = {
  unknown: "Unknown",
  created: "Created",
  scheduled: "Scheduled",
  preview: "Preview",
  running: "Live",
  ended: "Ended",
  vodProcessing: "Processing VOD",
  error: "Error",
};

export function liveStatus(code: number | null | undefined): LiveStatus {
  return LIVE_STATUSES[code ?? 0] ?? "unknown";
}

/** Statuses after which nothing can be published, started or rotated again. */
export const FINISHED_STATUSES: readonly LiveStatus[] = [
  "ended",
  "vodProcessing",
];

/** `LiveStreamType`: Event (0) is a regular stream, Channel (1) a 24/7 one. */
export const STREAM_TYPES = ["event", "channel"] as const;
export type StreamType = (typeof STREAM_TYPES)[number];

export function streamTypeCode(type: StreamType): 0 | 1 {
  return type === "channel" ? 1 : 0;
}

/**
 * What each kind of account may run, from https://bunny.net/docs/stream/live/pricing-and-limits.
 * The API enforces them; this is for help text and error hints.
 */
export const LIVE_ACCOUNT_LIMITS =
  "Account limits: on a free trial without a payment card, 1 live stream at a time, 1 output per stream, and events of up to 1 hour live (2 hours including Preview). On a free trial with a payment card, 3 at a time; on a paid account, 10 at a time (contact support to raise it); both allow 4 outputs per stream and 12-hour events. Channels have no time limit.";

/** The maximum DVR window, and the maximum length of an Event: 12 hours. */
export const MAX_DVR_WINDOW_SECONDS = 43_200;

/** Severity names, indexed by their integer code. */
const SEVERITIES = ["undefined", "info", "warning", "error"] as const;

/** `IssueCodes` names, indexed by their integer code; the live ones start at 13. */
const ISSUE_CODES = [
  "Undefined",
  "StreamLengthsDifference",
  "TranscodingWarnings",
  "IncompatibleResolution",
  "InvalidFramerate",
  "VideoExceededMaxDuration",
  "AudioExceededMaxDuration",
  "OriginalCorrupted",
  "TranscriptionFailed",
  "JitIncompatible",
  "JitFailed",
  "CaptionGenerationFailed",
  "UnsupportedFileType",
  "LiveNoEncoderCapacity",
  "LiveStreamBlocked",
  "LiveTooManyIngests",
  "LiveRegionConflict",
  "LivePublishAfterEnd",
  "LiveMediaStalled",
  "LiveEncoderLost",
  "LiveFailedOverToBackup",
  "LiveIngestRejected",
  "LiveIngestTimeout",
  "LiveMaxDurationReached",
  "LiveLibraryDisabled",
  "LiveDisconnectTimeout",
  "LiveConcurrentStreamLimitReached",
] as const;

export const LiveIssueSchema = z.object({
  time: z.string().nullable(),
  level: z.enum(SEVERITIES),
  code: z.string(),
  message: z.string(),
});
export type LiveIssue = z.infer<typeof LiveIssueSchema>;

export const OUTPUT_PROTOCOLS = ["rtmp", "srt"] as const;

export const LiveOutputSchema = z.object({
  protocol: z.enum(OUTPUT_PROTOCOLS),
  /** For SRT, everything after the host and port (streamid, passphrase) is masked: the URL is a credential. */
  endpoint: z.string(),
  /** Whether a destination stream key is set. The key itself is a third-party credential and never returned. */
  hasStreamKey: z.boolean(),
});

/**
 * A live stream without its stream key: the key is a publishing credential, so
 * only the `stream.live.ingest` tool, which is marked sensitive, returns it.
 */
export const LiveStreamSchema = z.object({
  id: z.string(),
  libraryId: z.number(),
  title: z.string(),
  description: z.string().nullable(),
  collectionId: z.string().nullable(),
  status: z.enum(LIVE_STATUSES),
  type: z.enum(STREAM_TYPES),
  createdAt: z.string().nullable(),
  scheduledStart: z.string().nullable(),
  scheduledEnd: z.string().nullable(),
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  durationSeconds: z.number().nullable(),
  autoStart: z.boolean(),
  recordVod: z.boolean(),
  dvr: z.object({
    enabled: z.boolean(),
    windowSeconds: z.number().nullable(),
  }),
  countdown: z.boolean(),
  preStreamTrailerVideoId: z.string().nullable(),
  playbackUrl: z.string().nullable(),
  thumbnailUrl: z.string().nullable(),
  resolutions: z.array(z.string()),
  input: z
    .object({
      width: z.number().nullable(),
      height: z.number().nullable(),
      framerate: z.number().nullable(),
    })
    .nullable(),
  peakViewers: z.number().nullable(),
  totalViewerSeconds: z.number().nullable(),
  outputs: z.array(LiveOutputSchema),
  /** Problems the stream ran into, oldest first (refused publishes, failovers, abnormal stops). */
  issues: z.array(LiveIssueSchema),
});
export type LiveStream = z.infer<typeof LiveStreamSchema>;

function csv(value: string | null | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/** An ISO 8601 date-time with no `Z` or `±hh:mm` offset, as the Live API sends them. */
const NAIVE_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;

/**
 * Mark an API timestamp as UTC. The Live API sends UTC times without an offset
 * (`2026-11-26T20:00:00`), which `Date` would read as local time: off by the
 * viewer's UTC offset in text output, and not the ISO 8601 UTC JSON promises.
 */
export function utcTimestamp(value: string): string;
export function utcTimestamp(value: string | null | undefined): string | null;
export function utcTimestamp(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return NAIVE_DATE_TIME.test(trimmed) ? `${trimmed}Z` : trimmed;
}

export function toLiveStream(model: LiveStreamModel): LiveStream {
  const outputs = model.outputs ?? model.rtmpOutputs ?? [];
  const hasInput =
    model.width != null || model.height != null || model.framerate != null;
  return {
    id: model.guid,
    libraryId: model.videoLibraryId,
    title: model.title,
    description: model.description ?? null,
    collectionId: model.collectionId || null,
    status: liveStatus(model.status),
    type: model.streamType === 1 ? "channel" : "event",
    createdAt: utcTimestamp(model.dateCreated),
    scheduledStart: utcTimestamp(model.scheduledStartTime),
    scheduledEnd: utcTimestamp(model.scheduledEndTime),
    startedAt: utcTimestamp(model.startedAt),
    endedAt: utcTimestamp(model.endedAt),
    durationSeconds: model.durationSeconds ?? null,
    autoStart: model.autoStartOnIngestDetected,
    recordVod: model.recordVod,
    dvr: {
      enabled: model.dvrEnabled,
      windowSeconds: model.dvrWindowSeconds ?? null,
    },
    countdown: model.enableCountdown ?? false,
    preStreamTrailerVideoId: model.preStreamTrailerVideoId || null,
    playbackUrl: model.playbackUrlHls || null,
    thumbnailUrl: model.thumbnailUrl || null,
    resolutions: csv(model.availableResolutions),
    input: hasInput
      ? {
          width: model.width ?? null,
          height: model.height ?? null,
          framerate: model.framerate ?? null,
        }
      : null,
    peakViewers: model.peakConcurrentViewers ?? null,
    totalViewerSeconds: model.totalViewerSeconds ?? null,
    outputs: outputs.map((output) => ({
      protocol: outputProtocol(output),
      endpoint: redactEndpoint(output.endpoint ?? ""),
      hasStreamKey: Boolean(output.streamKey),
    })),
    issues: (model.transcodingMessages ?? []).map((message) => ({
      time: utcTimestamp(message.timeStamp),
      level: SEVERITIES[message.level ?? 0] ?? "undefined",
      code: ISSUE_CODES[message.issueCode ?? 0] ?? String(message.issueCode),
      message: message.message ?? "",
    })),
  };
}

/** The API sets `protocol`; an older response leaves it out, and the scheme says the same. */
function outputProtocol(
  output: components["schemas"]["LiveStreamOutput"],
): (typeof OUTPUT_PROTOCOLS)[number] {
  if (output.protocol != null) return output.protocol === 1 ? "srt" : "rtmp";
  return /^srt:/i.test(output.endpoint?.trim() ?? "") ? "srt" : "rtmp";
}

const IngestPairSchema = z.object({
  primary: z.string().nullable(),
  backup: z.string().nullable(),
});

/**
 * Where an encoder publishes. RTMP and RTMPS take the stream key as a separate
 * field (or appended as the last path segment); the SRT URLs already carry it.
 */
export const LiveIngestSchema = z.object({
  libraryId: z.number(),
  /** The live stream, or null for the video library stream key (auto-create). */
  streamId: z.string().nullable(),
  /**
   * The key to append to the RTMP(S) server URL. For the library's auto-create
   * ingest it is the video library stream key, read from the SRT URLs
   * (the API returns it nowhere else); null when SRT isn't configured, and for
   * an auto-created stream, which publishes with the video library stream key.
   */
  streamKey: z.string().nullable(),
  rtmp: IngestPairSchema.nullable(),
  rtmps: IngestPairSchema.nullable(),
  /** Null when SRT ingest isn't configured or the stream was auto-created. */
  srt: IngestPairSchema.nullable(),
  /**
   * For the auto-create ingest only: whether the library's auto-create is on.
   * The endpoints are returned either way. Absent when the library doesn't say.
   */
  autoCreateEnabled: z.boolean().optional(),
  /** Set when part of the settings couldn't be read, e.g. the endpoints right after a key rotation, or when they won't work as is. */
  warning: z.string().optional(),
});
export type LiveIngest = z.infer<typeof LiveIngestSchema>;

function pair(
  config:
    | { primaryIngestUrl?: string | null; backupIngestUrl?: string | null }
    | null
    | undefined,
): z.infer<typeof IngestPairSchema> | null {
  if (!config?.primaryIngestUrl && !config?.backupIngestUrl) return null;
  return {
    primary: config.primaryIngestUrl || null,
    backup: config.backupIngestUrl || null,
  };
}

/** The stream key an SRT URL carries in `streamid=publish:live/<key>`; null when it has none. */
export function srtStreamKey(url: string | null | undefined): string | null {
  const match = url ? /[?&]streamid=publish:live\/([^&#]+)/i.exec(url) : null;
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

export function toLiveIngest(
  libraryId: number,
  streamId: string | null,
  streamKey: string | null,
  endpoints: IngestEndpointsModel | null | undefined,
): LiveIngest {
  const srt = pair(endpoints?.srt);
  // The auto-create endpoints carry the video library stream key only inside the SRT
  // URLs, yet RTMP(S) encoders need it as a separate stream key.
  const key =
    streamKey ||
    (streamId === null
      ? (srtStreamKey(srt?.primary) ?? srtStreamKey(srt?.backup))
      : null);
  return {
    libraryId,
    streamId,
    streamKey: key || null,
    rtmp: pair(endpoints?.rtmp),
    rtmps: pair(endpoints?.rtmps),
    srt,
  };
}

export const LiveStatusSchema = z.object({
  id: z.string(),
  title: z.string(),
  status: z.enum(LIVE_STATUSES),
  /** True once an encoder publishes and the stream can be started. */
  readyToStart: z.boolean(),
  primaryLive: z.boolean(),
  backupLive: z.boolean(),
  /** Whether an active stream is waiting for playable media (startup or reconnect); null when unknown. */
  disconnected: z.boolean().nullable(),
  lastPingMs: z.number().nullable(),
  durationSeconds: z.number().nullable(),
  /** The latest primary ingest bitrate in kbps; null before the first sample. */
  bitrateKbps: z.number().nullable(),
  checkedAt: z.string().nullable(),
});
export type LiveStatusReport = z.infer<typeof LiveStatusSchema>;

export const BitrateSampleSchema = z.object({
  time: z.string(),
  kbps: z.number(),
});

export const BitrateHistorySchema = z.object({
  id: z.string(),
  primary: z.array(BitrateSampleSchema),
  backup: z.array(BitrateSampleSchema),
});
export type BitrateHistory = z.infer<typeof BitrateHistorySchema>;

export function toSamples(
  entries: BitrateEntryModel[] | null | undefined,
): z.infer<typeof BitrateSampleSchema>[] {
  return (entries ?? [])
    .filter((entry) => entry.dateTime)
    .map((entry) => ({
      time: utcTimestamp(entry.dateTime as string),
      kbps: entry.value ?? 0,
    }));
}

/** Statuses a stream can be previewed in; once public or ended there is no preview. */
export const PREVIEWABLE_STATUSES: readonly LiveStatus[] = [
  "created",
  "scheduled",
  "preview",
];

/** Preview access from the API lasts at most this long (or until the stream goes public). */
export const PREVIEW_API_MAX_SECONDS = 10 * 3600;

/** A self-signed preview token may expire at most 10h05m from now. */
export const PREVIEW_SIGNED_MAX_SECONDS = 10 * 3600 + 5 * 60;

const PLAYER_HOST = "https://player.mediadelivery.net";

export const PreviewAccessSchema = z.object({
  id: z.string(),
  libraryId: z.number(),
  /** `api`: issued by the preview endpoint (option 1). `signed`: signed locally with the stream key (option 2). */
  method: z.enum(["api", "signed"]),
  /** The player embed URL that plays the preview. */
  playerUrl: z.string(),
  /** The same, as a standalone player page. */
  playUrl: z.string(),
  /** Query string for the player URL, without the leading `?`. */
  playerQuery: z.string(),
  /** HLS playlist, CDN-signed when the library needs it. Only the API issues one. */
  playlistUrl: z.string().nullable(),
  /** When the access stops working; it also stops when the stream goes public. */
  expiresAt: z.string(),
  /**
   * Whether the library requires an embed view token that the query lacks.
   * The API adds `token` and `expires` itself; a self-signed token can't.
   */
  viewTokenMissing: z.boolean(),
});
export type PreviewAccess = z.infer<typeof PreviewAccessSchema>;

export function previewPlayerUrls(
  libraryId: number,
  streamId: string,
  query: string,
): { playerUrl: string; playUrl: string } {
  const q = query.replace(/^\?/, "");
  return {
    playerUrl: `${PLAYER_HOST}/embed/${libraryId}/${streamId}?${q}`,
    playUrl: `${PLAYER_HOST}/play/${libraryId}/${streamId}?${q}`,
  };
}

/**
 * A preview token (option 2): HMAC-SHA256 keyed with the stream key over
 * `/live/{streamId}/preview/{expires}`, base64url without padding, prefixed
 * `HS256-`. The stream ID is the lowercase, hyphenated GUID.
 */
export function signPreviewToken(
  streamKey: string,
  streamId: string,
  expires: number,
): string {
  const signature = createHmac("sha256", streamKey)
    .update(`/live/${streamId.toLowerCase()}/preview/${expires}`)
    .digest("base64url");
  return `HS256-${signature}`;
}

const SecondsByKey = z.record(z.string(), z.number());

export const LiveEncodingBreakdownSchema = z.object({
  totalSeconds: z.number(),
  chart: SecondsByKey,
  byStream: SecondsByKey,
  byCodec: SecondsByKey,
  byResolution: SecondsByKey,
});

export const LiveEncodingStatsSchema = z.object({
  libraryId: z.number(),
  hourly: z.boolean(),
  total: LiveEncodingBreakdownSchema,
  primary: LiveEncodingBreakdownSchema,
  backup: LiveEncodingBreakdownSchema,
});
export type LiveEncodingStats = z.infer<typeof LiveEncodingStatsSchema>;

function breakdown(
  model: LiveEncodingStatisticsModel["total"],
): z.infer<typeof LiveEncodingBreakdownSchema> {
  return {
    totalSeconds: model?.totalEncodingSeconds ?? 0,
    // Bucket keys are UTC; offset-less ones would otherwise be read as local time.
    chart: Object.fromEntries(
      Object.entries(model?.encodingSecondsChart ?? {}).map(
        ([time, seconds]) => [utcTimestamp(time), seconds],
      ),
    ),
    byStream: model?.encodingSecondsByLiveStream ?? {},
    byCodec: model?.encodingSecondsByVideoCodec ?? {},
    byResolution: model?.encodingSecondsByResolution ?? {},
  };
}

export function toLiveEncodingStats(
  libraryId: number,
  model: LiveEncodingStatisticsModel | undefined,
): LiveEncodingStats {
  return {
    libraryId,
    hourly: model?.hourly ?? false,
    total: breakdown(model?.total),
    primary: breakdown(model?.primary),
    backup: breakdown(model?.backup),
  };
}

const URL_PARTS = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)(.*)$/is;

/**
 * Whether an RTMP endpoint carries credentials of its own: userinfo
 * (`user:password@host`) or a query string or fragment, where URL-level auth
 * parameters live.
 */
export function endpointHasCredentials(endpoint: string): boolean {
  const parts = URL_PARTS.exec(endpoint.trim());
  if (!parts) return false;
  return (parts[2] ?? "").includes("@") || /[?#]/.test(parts[3] ?? "");
}

/**
 * An RTMP endpoint with its userinfo and query string masked. Outputs aren't
 * secret, but one set up outside the CLI can carry URL-level credentials.
 */
export function redactEndpoint(endpoint: string): string {
  const parts = URL_PARTS.exec(endpoint);
  if (!parts) return endpoint;
  const [, scheme = "", authority = "", rest = ""] = parts;
  const at = authority.lastIndexOf("@");
  const host = at === -1 ? authority : `•••${authority.slice(at)}`;
  const query = rest.search(/[?#]/);
  const path = query === -1 ? rest : `${rest.slice(0, query + 1)}•••`;
  return `${scheme}${host}${path}`;
}

/**
 * Mask anything in a user-supplied URL that could be a credential, without
 * relying on it parsing as a URL: userinfo (whatever precedes an `@` in a
 * segment) and everything from the first `?` or `#`. For error messages that
 * echo a rejected value.
 */
export function maskUrlSecrets(value: string): string {
  return value.replace(/[^/@\s]+@/g, "•••@").replace(/([?#]).*$/s, "$1•••");
}

// Query parameter names that carry a signature or credential: S3/GCS presigned URLs, CloudFront, Azure SAS, token auth.
const SECRET_PARAM_PREFIX = /^x-(amz|goog)-/i;
// Matched against whole words of the name, so `author`, `design` and `keyword` pass.
const SECRET_PARAM_WORD =
  /^(sig|signature|token|key|secret|password|passwd|pwd|credentials?|auth|authorization|policy|session|apikey|accesstoken|sessiontoken)$/i;

function isSecretParam(name: string): boolean {
  if (SECRET_PARAM_PREFIX.test(name)) return true;
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .some((word) => SECRET_PARAM_WORD.test(word));
}

/**
 * Whether a URL authenticates by itself: userinfo, or a signed or secret-named
 * query parameter. Such a URL is a credential, so it can't be tool input.
 */
export function urlHasCredentials(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return false;
  }
  if (parsed.username || parsed.password) return true;
  return [...parsed.searchParams.keys()].some(isSecretParam);
}

/** SRT output URL options the API accepts; anything else is refused. */
const SRT_OUTPUT_OPTIONS = new Set([
  "streamid",
  "passphrase",
  "pbkeylen",
  "latency",
  "mode",
]);

/**
 * Why an SRT output URL would be refused, or undefined when it is fine: the
 * complete `srt://host:port` URL, carrying only the streamid, passphrase (10 to
 * 79 printable ASCII characters), pbkeylen, latency (microseconds, 20000 to
 * 2147483646) and mode=caller options. The reason never quotes the URL, which
 * is a credential.
 */
export function srtOutputProblem(url: string): string | undefined {
  if (!url.startsWith("srt://")) return "it must start with srt:// (lowercase)";
  // Whitespace, quotes, backslashes and control characters are refused; spaces and plus signs go percent-encoded.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this rejects
  if (/[\s"'`\\\x00-\x1f\x7f]/.test(url))
    return "it must not contain whitespace, quotes, backslashes or control characters (encode spaces as %20 and plus signs as %2B)";
  const match = /^srt:\/\/([^/?#@]+?):(\d+)\/?(?:\?([^#]*))?$/.exec(url);
  if (!match?.[1] || !match[2])
    return "it must be srt://host:port, optionally followed by ?options, with no user:password@, path or #fragment";
  const port = Number(match[2]);
  if (port < 1 || port > 65535) return "its port must be 1 to 65535";
  const seen = new Set<string>();
  for (const pair of (match[3] ?? "").split("&").filter(Boolean)) {
    const eq = pair.indexOf("=");
    // Never quote an option: one missing its "=" (passphrase:secret) is all value.
    if (eq === -1)
      return "every option must be name=value (use streamid, passphrase, pbkeylen, latency or mode)";
    const name = pair.slice(0, eq).toLowerCase();
    const raw = pair.slice(eq + 1);
    if (!SRT_OUTPUT_OPTIONS.has(name))
      return "it has an unsupported option (use streamid, passphrase, pbkeylen, latency or mode)";
    if (seen.has(name)) return `${name} is set more than once`;
    seen.add(name);
    let value: string;
    try {
      value = decodeURIComponent(raw);
    } catch {
      return `${name} isn't validly percent-encoded`;
    }
    if (name === "passphrase" && !/^[\x20-\x7e]{10,79}$/.test(value))
      return "passphrase must be 10 to 79 printable ASCII characters";
    if (name === "latency") {
      const latency = /^\d+$/.test(value) ? Number(value) : Number.NaN;
      if (!(latency >= 20000 && latency <= 2147483646))
        return "latency must be 20000 to 2147483646 microseconds";
    }
    if (name === "pbkeylen" && !/^\d+$/.test(value))
      return "pbkeylen must be a number";
    if (name === "mode" && value !== "caller") return "mode can only be caller";
  }
  return undefined;
}

/**
 * The prefix every `streamKeyEnv` must carry. The name is caller input, so an
 * open selector would let it read any variable (an AWS secret, the bunny.net
 * API key) and send it to an endpoint of its choosing.
 */
export const RTMP_OUTPUT_KEY_ENV_PREFIX = "BUNNY_STREAM_RTMP_OUTPUT_KEY_";

/** The prefix every `urlEnv` must carry, for the same reason as `streamKeyEnv`. */
export const SRT_OUTPUT_URL_ENV_PREFIX = "BUNNY_STREAM_SRT_OUTPUT_URL_";

/**
 * An RTMP output. Its stream key is a credential for another
 * platform, so it is never input: the input names the environment variable
 * that holds it, and the tool reads it from `ctx.env`.
 */
const RtmpOutputInputSchema = z.strictObject({
  protocol: z
    .literal("rtmp")
    .optional()
    .describe("`rtmp` (the default) for an RTMP or RTMPS destination."),
  endpoint: z
    .string()
    .trim()
    .regex(/^rtmps?:\/\//i, "must start with rtmp:// or rtmps://")
    .refine(
      (endpoint) => !endpointHasCredentials(endpoint),
      "must not carry credentials (user:password@ or a query string)",
    )
    .describe(
      "Destination ingest URL without the key, e.g. `rtmps://a.rtmp.youtube.com/live2`.",
    ),
  streamKeyEnv: z
    .string()
    .trim()
    .regex(
      new RegExp(`^${RTMP_OUTPUT_KEY_ENV_PREFIX}[A-Za-z0-9_]+$`),
      `must be an environment variable named ${RTMP_OUTPUT_KEY_ENV_PREFIX}<name>`,
    )
    .describe(
      `Name of the environment variable that holds the destination's stream key; it must start with \`${RTMP_OUTPUT_KEY_ENV_PREFIX}\`, e.g. \`${RTMP_OUTPUT_KEY_ENV_PREFIX}YOUTUBE\`. The key itself is never input.`,
    ),
});

/**
 * An SRT output. Its whole URL is the credential (the streamid and passphrase
 * ride in its query), so the input only names the environment variable that
 * holds it, like an RTMP output's key.
 */
const SrtOutputInputSchema = z.strictObject({
  protocol: z.literal("srt").describe("`srt` for an SRT destination."),
  urlEnv: z
    .string()
    .trim()
    .regex(
      new RegExp(`^${SRT_OUTPUT_URL_ENV_PREFIX}[A-Za-z0-9_]+$`),
      `must be an environment variable named ${SRT_OUTPUT_URL_ENV_PREFIX}<name>`,
    )
    .describe(
      `Name of the environment variable that holds the destination's complete \`srt://host:port\` URL, with its streamid and passphrase; it must start with \`${SRT_OUTPUT_URL_ENV_PREFIX}\`, e.g. \`${SRT_OUTPUT_URL_ENV_PREFIX}STUDIO\`. The URL itself is never input.`,
    ),
});

export const OutputInputSchema = z.union([
  RtmpOutputInputSchema,
  SrtOutputInputSchema,
]);
export type OutputInput = z.infer<typeof OutputInputSchema>;

type ApiOutput = Pick<
  components["schemas"]["LiveStreamOutput"],
  "protocol" | "endpoint" | "streamKey"
>;

/** Outputs as the API takes them, with each RTMP key and SRT URL read from the environment. */
export function resolveOutputs(
  outputs: readonly OutputInput[],
  env: ToolEnv,
): ApiOutput[] {
  const missing = (names: string[]) => [
    ...new Set(names.filter((name) => !env[name]?.trim())),
  ];
  const missingKeys = missing(
    outputs.flatMap((o) => ("streamKeyEnv" in o ? [o.streamKeyEnv] : [])),
  );
  if (missingKeys.length > 0) {
    throw new UserError(
      `Missing RTMP output stream key${missingKeys.length === 1 ? "" : "s"}: ${missingKeys.join(", ")}.`,
      `Set ${missingKeys.join(", ")} in the environment to the destination's stream key.`,
    );
  }
  const missingUrls = missing(
    outputs.flatMap((o) => ("urlEnv" in o ? [o.urlEnv] : [])),
  );
  if (missingUrls.length > 0) {
    throw new UserError(
      `Missing SRT output URL${missingUrls.length === 1 ? "" : "s"}: ${missingUrls.join(", ")}.`,
      `Set ${missingUrls.join(", ")} in the environment to the destination's full srt://host:port URL.`,
    );
  }
  return outputs.map((o) => {
    if ("streamKeyEnv" in o) {
      return {
        endpoint: o.endpoint,
        streamKey: (env[o.streamKeyEnv] ?? "").trim(),
      };
    }
    const url = (env[o.urlEnv] ?? "").trim();
    const problem = srtOutputProblem(url);
    if (problem) {
      throw new UserError(`Invalid SRT output URL in ${o.urlEnv}: ${problem}.`);
    }
    return { protocol: 1, endpoint: url };
  });
}

/** The settings `stream.live.create` and `stream.live.update` share. */
export const LiveSettingsSchema = z.object({
  description: z
    .string()
    .nullable()
    .optional()
    .describe("Description; null removes it (update only)."),
  collectionId: z
    .string()
    .nullable()
    .optional()
    .describe(
      "Collection ID to put the stream in; null removes it (update only).",
    ),
  type: z
    .enum(STREAM_TYPES)
    .optional()
    .describe(
      "`event` (default) ends after 12 hours and can record a VOD; `channel` runs 24/7, survives disconnects, and never records a VOD.",
    ),
  recordVod: z
    .boolean()
    .optional()
    .describe(
      "Save the stream as a VOD (video on demand) when it stops. Not allowed for a channel.",
    ),
  autoStart: z
    .boolean()
    .optional()
    .describe("Go live as soon as an encoder connects, skipping preview."),
  dvrWindowSeconds: z
    .number()
    .int()
    .min(0)
    .max(MAX_DVR_WINDOW_SECONDS)
    .optional()
    .describe("DVR (rewind) window in seconds, up to 43200; 0 turns DVR off."),
  scheduledStart: z
    .string()
    .nullable()
    .optional()
    .describe("Scheduled start, ISO 8601 UTC; null removes it (update only)."),
  scheduledEnd: z
    .string()
    .nullable()
    .optional()
    .describe(
      "Scheduled end (auto-stop), ISO 8601 UTC; null removes it (update only).",
    ),
  countdown: z
    .boolean()
    .optional()
    .describe(
      "Show a countdown in the player before a scheduled start. Left out, a scheduled stream uses the library's setting.",
    ),
  preStreamTrailerVideoId: z
    .string()
    .nullable()
    .optional()
    .describe(
      "Pre-stream trailer: video GUID to loop before the stream starts; null removes it (update only).",
    ),
  outputs: z
    .array(OutputInputSchema)
    .max(4)
    .optional()
    .describe(
      "Outputs to forward the stream to, up to 4 (1 on a free trial without a payment card), RTMP and SRT together: each names the environment variable holding its RTMP stream key or its full SRT URL. Replaces the whole list; an empty list removes them all (update only).",
    ),
});
export type LiveSettings = z.infer<typeof LiveSettingsSchema>;

/**
 * Checks every create and update shares, before any request. `defaultType` is
 * the type when `settings.type` is left out: `event` on create; on update the
 * stream's type is unknown here, so type-specific limits are left to the API.
 */
export function assertLiveSettings(
  settings: LiveSettings,
  defaultType?: StreamType,
): void {
  if (settings.type === "channel" && settings.recordVod === true) {
    throw new UserError(
      "A channel can't record a VOD.",
      "Channels run 24/7 and never record a VOD; drop `recordVod` or use the `event` type.",
    );
  }
  const start = settings.scheduledStart
    ? Date.parse(settings.scheduledStart)
    : undefined;
  const end = settings.scheduledEnd
    ? Date.parse(settings.scheduledEnd)
    : undefined;
  if (start !== undefined && Number.isNaN(start))
    throw new UserError(
      `Invalid scheduled start "${settings.scheduledStart}".`,
      "Use ISO 8601, e.g. 2026-12-01T18:00:00Z.",
    );
  if (end !== undefined && Number.isNaN(end))
    throw new UserError(
      `Invalid scheduled end "${settings.scheduledEnd}".`,
      "Use ISO 8601, e.g. 2026-12-01T20:00:00Z.",
    );
  if (start !== undefined && end !== undefined && end <= start)
    throw new UserError("The scheduled end must be after the scheduled start.");
  if (
    (settings.type ?? defaultType) === "event" &&
    start !== undefined &&
    end !== undefined &&
    end - start > MAX_DVR_WINDOW_SECONDS * 1000
  ) {
    throw new UserError(
      "An event can run for at most 12 hours.",
      "Schedule the end within 12 hours of the start, or use the `channel` type.",
    );
  }
}

/** Map settings to the API's field names, sending only what was given. */
export function liveSettingsBody(
  settings: LiveSettings,
  env: ToolEnv = {},
): PatchLiveStreamModel {
  const body: PatchLiveStreamModel = {};
  if (settings.description !== undefined)
    body.description = settings.description;
  if (settings.collectionId !== undefined)
    body.collectionId = settings.collectionId;
  if (settings.type !== undefined)
    body.streamType = streamTypeCode(settings.type);
  if (settings.recordVod !== undefined) body.recordVod = settings.recordVod;
  if (settings.autoStart !== undefined)
    body.autoStartOnIngestDetected = settings.autoStart;
  if (settings.dvrWindowSeconds !== undefined) {
    body.dvrEnabled = settings.dvrWindowSeconds > 0;
    if (settings.dvrWindowSeconds > 0)
      body.dvrWindowSeconds = settings.dvrWindowSeconds;
  }
  if (settings.scheduledStart !== undefined)
    body.scheduledStartTime = settings.scheduledStart;
  if (settings.scheduledEnd !== undefined)
    body.scheduledEndTime = settings.scheduledEnd;
  if (settings.countdown !== undefined)
    body.enableCountdown = settings.countdown;
  if (settings.preStreamTrailerVideoId !== undefined)
    body.preStreamTrailerVideoId = settings.preStreamTrailerVideoId;
  if (settings.outputs !== undefined)
    body.outputs = resolveOutputs(settings.outputs, env);
  return body;
}
