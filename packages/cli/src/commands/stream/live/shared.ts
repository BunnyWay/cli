import chalk from "chalk";
import type { Argv } from "yargs";
import {
  STREAM_MANIFEST,
  type StreamLibraryManifest,
} from "@/commands/stream/constants.ts";
import { resolveLibraryRef } from "@/commands/stream/library/library-ref.ts";
import { UserError } from "@/core/errors.ts";
import {
  formatDateTime,
  formatDuration,
  formatKeyValue,
  formatTable,
  maskSecret,
} from "@/core/format.ts";
import { loadManifest } from "@/core/manifest.ts";
import type { OutputFormat } from "@/core/types.ts";
import { isInteractive, prompts, withSpinner } from "@/core/ui.ts";
import type { ToolContext } from "@/tools/index.ts";
import {
  endpointHasCredentials,
  LIVE_ACCOUNT_LIMITS,
  LIVE_STATUS_LABELS,
  type LibrarySummary,
  type LiveIngest,
  type LiveSettings,
  type LiveStatus,
  type LiveStream,
  MAX_DVR_WINDOW_SECONDS,
  maskUrlSecrets,
  RTMP_OUTPUT_KEY_ENV_PREFIX,
  SRT_OUTPUT_URL_ENV_PREFIX,
  STREAM_TYPES,
  type StreamType,
  srtOutputProblem,
  streamLiveList,
  utcTimestamp,
} from "@/tools/stream/index.ts";

/** The Stream Live docs link: said once in every live command's help. */
export const LIVE_DOCS_EPILOGUE = "Docs: https://bunny.net/docs/stream/live";

/** The account limits, then the docs link, for commands that create or change streams. */
export const LIVE_LIMITS_EPILOGUE = `${LIVE_ACCOUNT_LIMITS} See https://bunny.net/docs/stream/live/pricing-and-limits\n\n${LIVE_DOCS_EPILOGUE}`;

/**
 * A stream reference for a follow-up command we print: the stream ID, plus
 * `--lib` unless the library is the one linked in this directory, so the
 * command works when pasted as it is.
 */
export function streamRef(streamId: string, libraryId: number): string {
  const linked = loadManifest<StreamLibraryManifest>(STREAM_MANIFEST).id;
  return Number(linked) === libraryId
    ? streamId
    : `${streamId} --lib ${libraryId}`;
}

/** How long ago the encoder last pinged: seconds while it's recent, then the largest whole unit. */
export function formatPingAgo(ms: number | null): string {
  if (ms == null) return "-";
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  for (const [unit, size] of [
    ["d", 86_400],
    ["h", 3_600],
    ["m", 60],
  ] as const) {
    if (seconds >= size) return `${Math.floor(seconds / size)}${unit} ago`;
  }
  return `${seconds}s ago`;
}

export interface LiveTargetArgs {
  stream?: string;
  lib?: string;
}

/** `--lib`, shared by every live command; the same flag the video commands take. */
export function withLibOption<T>(yargs: Argv<T>) {
  return yargs.option("lib", {
    alias: "library",
    type: "string",
    describe: "Video library name or ID (defaults to the linked library)",
  });
}

/** The optional `[stream]` positional: picked from a list when left out in a terminal. */
export function withStreamPositional<T>(yargs: Argv<T>) {
  return withLibOption(
    yargs.positional("stream", {
      type: "string",
      describe: "Live stream ID (omit to pick one)",
    }),
  );
}

export function resolveLiveLibrary(
  ctx: ToolContext,
  lib: string | undefined,
  opts: { output?: OutputFormat; force?: boolean; offerLink?: boolean },
): Promise<LibrarySummary> {
  return resolveLibraryRef(ctx, lib, opts);
}

/**
 * The library, then the stream: an explicit ID, else a picker over the
 * library's streams (filtered by `eligible`) when interactive, else an error.
 * Destructive commands pass `force` so it disables the picker.
 */
export async function resolveLiveTarget(
  ctx: ToolContext,
  args: LiveTargetArgs & { output?: OutputFormat; force?: boolean },
  opts: {
    /** Which streams the picker offers, e.g. only running ones for `stop`. */
    eligible?: (stream: LiveStream) => boolean;
    /** Shown when the picker has nothing to offer. */
    none?: string;
    offerLink?: boolean;
  } = {},
): Promise<{ library: LibrarySummary; streamId: string }> {
  const library = await resolveLiveLibrary(ctx, args.lib, {
    output: args.output,
    force: args.force,
    offerLink: opts.offerLink,
  });
  const ref = args.stream?.trim();
  if (ref) return { library, streamId: ref };

  if (args.force || !isInteractive(args.output)) {
    throw new UserError(
      "A live stream is required.",
      "Pass the live stream ID, which `bunny stream live list` prints.",
    );
  }

  const streams = (
    await withSpinner("Fetching live streams...", () =>
      streamLiveList.invoke(ctx, { library: library.id }),
    )
  ).filter(opts.eligible ?? (() => true));
  if (streams.length === 0) {
    throw new UserError(
      opts.none ?? `No live streams found in ${library.name}.`,
      "Create one with `bunny stream live create`.",
    );
  }

  const { id } = await prompts({
    type: "select",
    name: "id",
    message: "Live stream:",
    choices: streams.map((stream) => ({
      title: `${stream.title} (${statusText(stream.status)})`,
      description: stream.id,
      value: stream.id,
    })),
  });
  if (id === undefined) throw new UserError("A live stream is required.");
  return { library, streamId: id };
}

/** Plain status label, for prompts and machine-ish tables. */
export function statusText(status: LiveStatus): string {
  return LIVE_STATUS_LABELS[status];
}

/** Coloured status label for human output. */
export function statusLabel(status: LiveStatus): string {
  const label = LIVE_STATUS_LABELS[status];
  switch (status) {
    case "running":
      return chalk.green(`● ${label}`);
    case "preview":
      return chalk.yellow(`◐ ${label}`);
    case "scheduled":
      return chalk.cyan(label);
    case "error":
      return chalk.red(label);
    case "ended":
    case "vodProcessing":
      return chalk.dim(label);
    default:
      return label;
  }
}

const DURATION_UNITS = { s: 1, m: 60, h: 3600, d: 86_400 } as const;
// One or more `<number><unit>` parts, largest unit first: `2h`, `1h30m`, `10h5m`.
const COMPOUND_DURATION = /^(?:\d+(?:\.\d+)?[smhd])+$/i;
const DURATION_PART = /(\d+(?:\.\d+)?)([smhd])/gi;

/**
 * A duration as seconds: a bare number is seconds; `s`, `m`, `h` and `d`
 * suffixes are accepted and combine, so `90`, `30m`, `2h` and `10h5m` all work.
 */
export function parseDuration(value: string | number, flag: string): number {
  if (typeof value === "number") {
    if (Number.isFinite(value) && value >= 0) return Math.round(value);
  } else {
    const trimmed = value.replace(/\s+/g, "");
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) return Math.round(Number(trimmed));
    if (COMPOUND_DURATION.test(trimmed)) {
      const parts = [...trimmed.matchAll(DURATION_PART)];
      const sizes = parts.map(
        ([, , unit]) =>
          DURATION_UNITS[
            (unit ?? "s").toLowerCase() as keyof typeof DURATION_UNITS
          ],
      );
      // Each unit once, largest first: `5m10h` and `1h1h` are typos, not durations.
      if (sizes.every((size, i) => i === 0 || size < (sizes[i - 1] ?? 0))) {
        const seconds = parts.reduce(
          (total, [, amount], i) => total + Number(amount) * (sizes[i] ?? 0),
          0,
        );
        return Math.round(seconds);
      }
    }
  }
  throw new UserError(
    `Invalid --${flag} "${value}".`,
    "Pass seconds, or a number with s, m, h or d, e.g. 30m, 2h or 1h30m.",
  );
}

/**
 * A point in time from a flag: ISO 8601 in UTC unless it carries an offset (a
 * date alone means midnight UTC), or `+<duration>` relative to now (`+15m`,
 * `+2h`). Returned as ISO 8601 UTC.
 */
export function parseTimeFlag(
  value: string,
  flag: string,
  now: number = Date.now(),
): string {
  const trimmed = value.trim();
  if (trimmed.startsWith("+"))
    return new Date(
      now + parseDuration(trimmed.slice(1), flag) * 1000,
    ).toISOString();
  // Without an offset, `Date` would read a date-time as local time; the flags take UTC.
  const parsed = Date.parse(utcTimestamp(trimmed));
  if (!trimmed || Number.isNaN(parsed)) {
    throw new UserError(
      `Invalid --${flag} "${value}".`,
      "Use ISO 8601 (2026-12-01T18:00:00Z) or a time from now (+30m, +2h).",
    );
  }
  return new Date(parsed).toISOString();
}

/** `none` clears an optional value on update; anything else is the value itself. */
export function clearable(
  value: string | undefined,
): string | null | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === "" || trimmed.toLowerCase() === "none" ? null : trimmed;
}

/** A `--rtmp-output` value safe to echo: the last path segment, where the destination's key goes, masked. */
export function maskRtmpOutput(value: string): string {
  const trimmed = value.trim();
  // A trailing slash doesn't end the key: mask the last non-empty segment, keeping the slashes after it.
  const body = trimmed.replace(/\/+$/, "");
  const trailing = trimmed.slice(body.length);
  const slash = body.lastIndexOf("/");
  // No path at all: the whole value may be a pasted key.
  if (slash === -1) return "•••";
  // Userinfo and a query string carry credentials too; mask them even when the value isn't a well-formed URL.
  return maskUrlSecrets(`${body.slice(0, slash + 1)}•••${trailing}`);
}

/**
 * An RTMP output from one `--rtmp-output` value: the full RTMP(S) URL an
 * encoder would publish to, with the destination's stream key as the last path
 * segment (`rtmps://a.rtmp.youtube.com/live2/abcd-1234`).
 */
export function parseRtmpOutput(value: string): {
  endpoint: string;
  streamKey: string;
} {
  const trimmed = value.trim();
  const match = /^(rtmps?:\/\/[^/\s]+(?:\/[^\s]*)?)\/([^/\s]+)$/i.exec(trimmed);
  if (!match?.[1] || !match[2]) {
    throw new UserError(
      `Invalid --rtmp-output "${maskRtmpOutput(value)}".`,
      "Pass the destination's full RTMP(S) URL ending in its stream key, e.g. rtmps://a.rtmp.youtube.com/live2/<key>.",
    );
  }
  if (endpointHasCredentials(match[1])) {
    throw new UserError(
      `Invalid --rtmp-output "${maskRtmpOutput(value)}": credentials in the URL (user:password@ or a query string) aren't supported.`,
      "Pass the destination's RTMP(S) URL with only its stream key as the last path segment.",
    );
  }
  return { endpoint: match[1], streamKey: match[2] };
}

/**
 * The only part of an `--srt-output` value safe to echo: its `srt://host:port`,
 * or nothing. A path can carry a key, and a bare value (a quoted URL split at a
 * space) may be all secret, so nothing else is shown.
 */
export function srtOutputLabel(value: string): string {
  // The port must end the authority, so user:1234@host can't pass as host:port.
  return /^srt:\/\/[^/?#@\s]+:\d+(?=$|[/?#])/i.exec(value.trim())?.[0] ?? "";
}

/**
 * An SRT output from one `--srt-output` value: the destination's complete
 * `srt://host:port` URL, with its streamid and passphrase in the query. The URL
 * is a credential, so an error echoes at most its `srt://host:port`.
 */
export function parseSrtOutput(value: string): string {
  const url = value.trim();
  const problem = srtOutputProblem(url);
  if (problem) {
    const label = srtOutputLabel(url);
    throw new UserError(
      `Invalid --srt-output${label ? ` (${label})` : ""}: ${problem}.`,
      "Pass the destination's full SRT URL in quotes, e.g. 'srt://ingest.example.com:9000?streamid=<id>&passphrase=<passphrase>'.",
    );
  }
  return url;
}

type OutputDestination =
  | { protocol: "rtmp"; endpoint: string; streamKey: string }
  | { protocol: "srt"; url: string };

/** The values of one output flag: [] for a lone "none" on update, undefined when the flag isn't passed. */
function outputFlagValues(
  args: LiveSettingsArgs,
  flag: "rtmp-output" | "srt-output",
  mode: "create" | "update",
): string[] | undefined {
  const raw = args[flag];
  if (raw === undefined) return undefined;
  const values = raw.flatMap((v) => String(v).split(/\s+/)).filter(Boolean);
  if (
    mode === "update" &&
    values.length === 1 &&
    values[0]?.toLowerCase() === "none"
  )
    return [];
  if (values.length === 0)
    throw new UserError(
      `--${flag} needs at least one ${flag === "rtmp-output" ? "<url>/<key>" : "srt:// URL"}.`,
      mode === "update"
        ? 'Pass "none" to remove every output.'
        : "Leave it out to use the video library's outputs, if any.",
    );
  return values;
}

/**
 * `--rtmp-output` and `--srt-output` values as one output list, RTMP first:
 * [] when update clears it with "none", undefined when neither flag is passed.
 * The API takes the whole list at once, so the two flags together replace it.
 */
function outputDestinations(
  args: LiveSettingsArgs,
  mode: "create" | "update",
): OutputDestination[] | undefined {
  const rtmp = outputFlagValues(args, "rtmp-output", mode);
  const srt = outputFlagValues(args, "srt-output", mode);
  if (rtmp === undefined && srt === undefined) return undefined;
  const total = (rtmp?.length ?? 0) + (srt?.length ?? 0);
  if (total > 4) {
    throw new UserError(
      rtmp && srt
        ? "--rtmp-output and --srt-output take at most 4 outputs in all."
        : `--${rtmp ? "rtmp" : "srt"}-output takes at most 4 outputs.`,
    );
  }
  return [
    ...(rtmp ?? []).map((value) => ({
      protocol: "rtmp" as const,
      ...parseRtmpOutput(value),
    })),
    ...(srt ?? []).map((value) => ({
      protocol: "srt" as const,
      url: parseSrtOutput(value),
    })),
  ];
}

/** The environment variable that carries the stream key of the nth `--rtmp-output` output to the tool. */
export function rtmpOutputKeyEnv(index: number): string {
  return `${RTMP_OUTPUT_KEY_ENV_PREFIX}${index + 1}`;
}

/** The environment variable that carries the URL of the nth `--srt-output` output to the tool. */
export function srtOutputUrlEnv(index: number): string {
  return `${SRT_OUTPUT_URL_ENV_PREFIX}${index + 1}`;
}

/** Each output's environment variable, numbered per protocol in list order. */
function outputEnvNames(destinations: OutputDestination[]): string[] {
  let rtmp = 0;
  let srt = 0;
  return destinations.map((d) =>
    d.protocol === "rtmp" ? rtmpOutputKeyEnv(rtmp++) : srtOutputUrlEnv(srt++),
  );
}

/**
 * The `--rtmp-output` stream keys and `--srt-output` URLs, keyed by the
 * variables `liveSettingsFromFlags` names in the tool input. Third-party
 * credentials never go in tool input; the command layers this over the
 * environment for the one invocation.
 */
export function liveOutputEnv(
  args: LiveSettingsArgs,
  mode: "create" | "update",
): Record<string, string> {
  const destinations = outputDestinations(args, mode) ?? [];
  const names = outputEnvNames(destinations);
  return Object.fromEntries(
    destinations.map((d, i) => [
      names[i],
      d.protocol === "rtmp" ? d.streamKey : d.url,
    ]),
  );
}

/** Flags shared by `live create` and `live update`. */
export interface LiveSettingsArgs {
  description?: string;
  collection?: string;
  type?: string;
  "record-vod"?: boolean;
  autoStart?: boolean;
  dvr?: string;
  start?: string;
  end?: string;
  countdown?: boolean;
  "pre-stream-trailer"?: string;
  "rtmp-output"?: string[];
  "srt-output"?: string[];
}

export function withLiveSettingsOptions<T>(
  yargs: Argv<T>,
  mode: "create" | "update",
) {
  const clear = mode === "update" ? ' ("none" removes it)' : "";
  return yargs
    .option("description", {
      type: "string",
      describe: `Description${clear}`,
    })
    .option("collection", {
      type: "string",
      describe: `Collection ID to put the stream in${clear}`,
    })
    .option("type", {
      type: "string",
      choices: [...STREAM_TYPES],
      describe:
        mode === "create"
          ? "event (default): up to 12 hours, can record a VOD; channel: 24/7, survives disconnects, no VOD"
          : "Change the type (only before the stream starts, with no encoder connected)",
    })
    .option("record-vod", {
      type: "boolean",
      describe:
        "Save the stream as a VOD (video on demand) when it stops (--no-record-vod turns it off; channels never record a VOD)",
    })
    .option("auto-start", {
      type: "boolean",
      describe:
        "Go live as soon as an encoder connects, skipping preview (--no-auto-start to start it yourself)",
    })
    .option("dvr", {
      type: "string",
      describe: `DVR (rewind) window, e.g. 30m or 2h, up to 12h; 0 turns DVR off`,
    })
    .option("start", {
      type: "string",
      describe: `Scheduled start, when the stream goes live by itself: ISO 8601 UTC or +30m from now${clear}`,
    })
    .option("end", {
      type: "string",
      describe: `Scheduled end, which stops the stream: ISO 8601 UTC or +2h from now${clear}`,
    })
    .option("countdown", {
      type: "boolean",
      describe:
        "Show a countdown in the player before a scheduled start (default: the library's setting; --no-countdown turns it off)",
    })
    .option("pre-stream-trailer", {
      type: "string",
      describe: `Pre-stream trailer: video GUID to loop before the stream starts${clear}`,
    })
    .option("rtmp-output", {
      type: "string",
      array: true,
      describe: `Forward the stream to another platform's ingest: its full RTMP(S) URL ending in the stream key; the host must resolve in DNS (repeatable; up to 4 outputs with --srt-output, 1 on a free trial without a payment card${mode === "update" ? '; with --srt-output, replaces the current list, "none" removes all' : ""})`,
    })
    .option("srt-output", {
      type: "string",
      array: true,
      describe: `Forward the stream over SRT: the destination's full srt://host:port URL, with streamid, passphrase, latency, pbkeylen or mode=caller in the query; the host must resolve in DNS; quote it (repeatable; up to 4 outputs with --rtmp-output, 1 on a free trial without a payment card${mode === "update" ? '; with --rtmp-output, replaces the current list, "none" removes all' : ""})`,
    });
}

/** Flags to tool settings. Validates everything before any request. */
export function liveSettingsFromFlags(
  args: LiveSettingsArgs,
  mode: "create" | "update",
  now: number = Date.now(),
): LiveSettings {
  const settings: LiveSettings = {};
  const optional = (value: string | undefined) =>
    mode === "update" ? clearable(value) : value?.trim() || undefined;

  const description = optional(args.description);
  if (description !== undefined) settings.description = description;
  const collection = optional(args.collection);
  if (collection !== undefined) settings.collectionId = collection;
  const trailer = optional(args["pre-stream-trailer"]);
  if (trailer !== undefined) settings.preStreamTrailerVideoId = trailer;

  if (args.type !== undefined) settings.type = args.type as StreamType;
  if (args["record-vod"] !== undefined) settings.recordVod = args["record-vod"];
  if (args.autoStart !== undefined) settings.autoStart = args.autoStart;
  if (args.countdown !== undefined) settings.countdown = args.countdown;

  if (args.dvr !== undefined) {
    const seconds = parseDuration(args.dvr, "dvr");
    if (seconds > MAX_DVR_WINDOW_SECONDS) {
      throw new UserError(
        `--dvr can be at most 12h (${MAX_DVR_WINDOW_SECONDS} seconds).`,
      );
    }
    settings.dvrWindowSeconds = seconds;
  }

  for (const [flag, key] of [
    ["start", "scheduledStart"],
    ["end", "scheduledEnd"],
  ] as const) {
    const raw = optional(args[flag]);
    if (raw === null) settings[key] = null;
    else if (raw !== undefined) settings[key] = parseTimeFlag(raw, flag, now);
  }
  for (const key of ["scheduledStart", "scheduledEnd"] as const) {
    const value = settings[key];
    if (value && Date.parse(value) <= now) {
      throw new UserError(
        `The scheduled ${key === "scheduledStart" ? "start" : "end"} must be in the future.`,
      );
    }
  }

  const destinations = outputDestinations(args, mode);
  if (destinations !== undefined) {
    const names = outputEnvNames(destinations);
    settings.outputs = destinations.map((d, i) =>
      d.protocol === "rtmp"
        ? { endpoint: d.endpoint, streamKeyEnv: names[i] ?? "" }
        : { protocol: "srt", urlEnv: names[i] ?? "" },
    );
  }

  if (settings.type === "channel" && settings.recordVod === true) {
    throw new UserError(
      "A channel can't record a VOD.",
      "Drop --record-vod, or use --type event.",
    );
  }
  return settings;
}

function dash(value: string | number | null | undefined): string {
  return value === null || value === undefined || value === ""
    ? "-"
    : String(value);
}

/** VOD recording, as one phrase: "on", "off", or "never (channel)". */
function recordingText(stream: LiveStream): string {
  if (stream.type === "channel") return "Never (channel)";
  return stream.recordVod ? "On, saved when the stream stops" : "Off";
}

export function formatLiveStreamDetails(
  stream: LiveStream,
  output: OutputFormat | undefined,
): string {
  const rows = [
    { key: "ID", value: stream.id },
    { key: "Title", value: stream.title },
    { key: "Status", value: statusLabel(stream.status) },
    {
      key: "Type",
      value: stream.type === "channel" ? "Channel (24/7)" : "Event",
    },
    { key: "Description", value: dash(stream.description) },
    { key: "Collection", value: dash(stream.collectionId) },
    { key: "Created", value: formatDateTime(stream.createdAt) },
    {
      key: "Scheduled start",
      value: stream.scheduledStart
        ? formatDateTime(stream.scheduledStart)
        : "-",
    },
    {
      key: "Scheduled end",
      value: stream.scheduledEnd ? formatDateTime(stream.scheduledEnd) : "-",
    },
    {
      key: "Started",
      value: stream.startedAt ? formatDateTime(stream.startedAt) : "-",
    },
    {
      key: "Ended",
      value: stream.endedAt ? formatDateTime(stream.endedAt) : "-",
    },
    { key: "Duration", value: formatDuration(stream.durationSeconds) },
    {
      key: "Auto-start",
      value: stream.autoStart ? "On encoder connect" : "Off",
    },
    { key: "VOD", value: recordingText(stream) },
    {
      key: "DVR",
      value: stream.dvr.enabled
        ? `${formatDuration(stream.dvr.windowSeconds)} window`
        : "Off",
    },
    { key: "Countdown", value: stream.countdown ? "On" : "Off" },
    { key: "Pre-stream trailer", value: dash(stream.preStreamTrailerVideoId) },
    { key: "Playback (HLS)", value: dash(stream.playbackUrl) },
    { key: "Resolutions", value: stream.resolutions.join(", ") || "-" },
    {
      key: "Input",
      value: stream.input
        ? `${dash(stream.input.width)}x${dash(stream.input.height)} @ ${dash(stream.input.framerate)} fps`
        : "-",
    },
    { key: "Peak viewers", value: dash(stream.peakViewers) },
    {
      key: "Watch time",
      value:
        stream.totalViewerSeconds != null
          ? formatDuration(stream.totalViewerSeconds)
          : "-",
    },
    {
      key: "Outputs",
      value: stream.outputs.map((o) => o.endpoint).join("\n") || "-",
    },
  ];
  return formatKeyValue(rows, output ?? "text");
}

export function formatIssues(
  stream: LiveStream,
  output: OutputFormat | undefined,
): string | undefined {
  if (stream.issues.length === 0) return undefined;
  return formatTable(
    ["Time", "Level", "Issue", "Message"],
    stream.issues.map((issue) => [
      issue.time ? formatDateTime(issue.time) : "-",
      issue.level,
      issue.code,
      issue.message,
    ]),
    output ?? "text",
  );
}

/** Mask the key an SRT URL carries in `streamid=publish:live/<key>`. */
export function maskSrtUrl(url: string): string {
  return url.replace(
    /(streamid=publish:live\/)([^&]+)/i,
    (_, prefix: string, key: string) =>
      `${prefix}${maskSecret(decodeURIComponent(key))}`,
  );
}

/** The ingest settings with every credential masked, for default output. */
export function maskIngest(ingest: LiveIngest): LiveIngest {
  const srt = ingest.srt && {
    primary: ingest.srt.primary && maskSrtUrl(ingest.srt.primary),
    backup: ingest.srt.backup && maskSrtUrl(ingest.srt.backup),
  };
  return {
    ...ingest,
    streamKey: ingest.streamKey && maskSecret(ingest.streamKey),
    srt,
  };
}

/** Encoder settings as an OBS-style table: protocol, server, backup server. */
export function formatIngest(
  ingest: LiveIngest,
  output: OutputFormat | undefined,
): string {
  const rows: string[][] = [];
  for (const [label, pair] of [
    ["RTMPS (recommended)", ingest.rtmps],
    ["RTMP", ingest.rtmp],
    ["SRT", ingest.srt],
  ] as const) {
    if (pair) rows.push([label, dash(pair.primary), dash(pair.backup)]);
  }
  const table = formatTable(
    ["Protocol", "Server", "Backup server"],
    rows,
    output ?? "text",
  );
  const key = ingest.streamId
    ? `\nStream key: ${ingest.streamKey ?? "(none: auto-created streams publish with the video library stream key)"}`
    : `\nVideo library stream key: ${ingest.streamKey ?? (ingest.autoCreateEnabled === false ? "(none: auto-create is turned off for this library)" : "(not returned: the API only carries it in the SRT URLs, and SRT isn't configured for this library)")}`;
  return `${table}${key}`;
}

/** Encoder settings the ingest accepts, from the Stream Live docs. */
export const ENCODER_TIPS = [
  "Encoder: H.264 (8-bit 4:2:0) + stereo AAC 48 kHz, constant bitrate, 2s keyframe interval.",
  "1080p: 5,000-8,000 kbps, up to 60 fps. 4K: 8,000-25,000 kbps, up to 30 fps.",
  "RTMP(S): set the server and the stream key separately. SRT: the URL already carries the key.",
];
