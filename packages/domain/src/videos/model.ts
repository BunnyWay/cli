/**
 * A Stream library's videos, as the released CLI's `stream videos upload`
 * and `transcribe` treat them: a video uploaded (from a file, resumably, or
 * fetched from a URL) and where to watch it; a transcription queued, with
 * what it was estimated to cost.
 *
 * | Business object | Resources                                                                      |
 * | --------------- | ------------------------------------------------------------------------------ |
 * | UploadedVideo   | The library (`stream.libraries.get`), the video made (`stream.videos.create`), |
 * |                 | its bytes over TUS (Stream's upload endpoint), or `stream.videos.fetch`        |
 * | Transcription   | The library and the video (`stream.videos.get`), `stream.videos.transcribe`    |
 */
import { Schema } from "effect";
import { VideoLibraryId } from "../kernel/ids.ts";

/** Which library, for every result. */
export const LibraryRef = Schema.Struct({ id: VideoLibraryId, name: Schema.String });
export type LibraryRef = typeof LibraryRef.Type;

/** A video's status as Stream numbers it (`VideoModelStatus`), by name. */
export const VIDEO_STATUSES = [
  "created",
  "uploaded",
  "processing",
  "transcoding",
  "finished",
  "error",
  "upload-failed",
  "jit-segmenting",
  "jit-playlists-created",
] as const;
export type VideoStatus = (typeof VIDEO_STATUSES)[number] | "unknown";

export const videoStatus = (status: number | undefined): VideoStatus =>
  status === undefined ? "unknown" : (VIDEO_STATUSES[status] ?? "unknown");

/** Encoded and playable, or as good as (a just-in-time library serves it once its playlists exist). */
export const isPlayable = (status: VideoStatus) => status === "finished" || status === "jit-playlists-created";

/** Stream gave up on it. */
export const isFailed = (status: VideoStatus) => status === "error" || status === "upload-failed";

/** Nothing ever landed in it: an upload that failed left only the shell, which is safe to delete. */
export const isEmptyShell = (status: VideoStatus) => status === "created" || status === "upload-failed";

/** Where a person watches a video: the player's direct-play page. */
export const directPlayUrl = (library: number, video: string) =>
  `https://iframe.mediadelivery.net/play/${library}/${video}`;

export const UploadedVideo = Schema.Struct({
  library: LibraryRef,
  /** The video's GUID. Absent in a dry run, before it exists. */
  id: Schema.optionalKey(Schema.String),
  title: Schema.String,
  /** `file`: its bytes were uploaded from here. `url`: Stream fetches it. */
  from: Schema.Literals(["file", "url"]),
  /** Bytes sent, for a file. */
  size: Schema.optionalKey(Schema.Number),
  status: Schema.String,
  /** Where to watch it once encoded. */
  play: Schema.optionalKey(Schema.String),
});
export type UploadedVideo = typeof UploadedVideo.Type;

/** What a transcription costs: Stream bills $0.10 per language-minute of audio. */
export const TRANSCRIBE_CENTS_PER_LANGUAGE_MINUTE = 10;

export const TranscriptionEstimate = Schema.Struct({
  /** Billable minutes (rounded up); absent while the video's length isn't known. */
  minutes: Schema.optionalKey(Schema.Number),
  /** Languages billed for certain: the source (when given) first, then each target, once each. */
  languages: Schema.Array(Schema.String),
  /** The spoken language is detected, and billed as one more unless it's one of `languages`. */
  sourceDetected: Schema.Boolean,
  /** US dollars: equal unless the source is detected. Absent while the length isn't known. */
  cost: Schema.optionalKey(Schema.Struct({ min: Schema.Number, max: Schema.Number })),
  /** The same, in words. */
  summary: Schema.String,
});
export type TranscriptionEstimate = typeof TranscriptionEstimate.Type;

export const Transcription = Schema.Struct({
  library: LibraryRef,
  video: Schema.Struct({ id: Schema.String, title: Schema.String, length: Schema.Number }),
  estimate: TranscriptionEstimate,
  /** The library transcribes new videos itself, and this one is still encoding: it may be billed twice. */
  autoTranscriptionPending: Schema.Boolean,
  overwrite: Schema.Boolean,
});
export type Transcription = typeof Transcription.Type;

/** Lower case, trimmed, each once, in order. */
const distinct = (languages: ReadonlyArray<string>) => [
  ...new Set(languages.map((language) => language.trim().toLowerCase()).filter((language) => language !== "")),
];

/**
 * What transcribing costs: minutes (rounded up) x billed languages x $0.10.
 * The source transcript is billed too, once, even when it's also a target;
 * a detected source may or may not be a target, so that's a range.
 */
export const estimateTranscription = (
  lengthSeconds: number,
  targets: ReadonlyArray<string>,
  source: string | undefined,
): TranscriptionEstimate => {
  const languages = distinct(source ? [source, ...targets] : targets);
  const sourceDetected = !source;
  const billed = !sourceDetected
    ? `${languages.length} ${languages.length === 1 ? "language" : "languages"} (${languages.join(", ")}, with the ${languages[0]} source transcript)`
    : languages.length === 0
      ? "the source-language transcript"
      : `${languages.join(", ")} plus the detected source language`;
  const rate = "$0.10 per language-minute";
  if (lengthSeconds <= 0) {
    return {
      languages,
      sourceDetected,
      summary: `Billed at ${rate} for ${billed}; the video's length isn't known yet.`,
    };
  }
  const minutes = Math.ceil(lengthSeconds / 60);
  const cents = minutes * TRANSCRIBE_CENTS_PER_LANGUAGE_MINUTE;
  const low = (sourceDetected ? Math.max(languages.length, 1) : languages.length) * cents;
  const high = (sourceDetected ? languages.length + 1 : languages.length) * cents;
  const dollars = (amount: number) => `$${(amount / 100).toFixed(2)}`;
  const amount = low === high ? dollars(low) : `${dollars(low)}-${dollars(high)}`;
  const lower =
    sourceDetected && languages.length > 0
      ? `; the lower figure if the spoken language is one of ${languages.join(", ")}`
      : "";

  return {
    minutes,
    languages,
    sourceDetected,
    cost: { min: low / 100, max: high / 100 },
    summary: `About ${amount} for ${billed} on a ${minutes} min video (${rate}${lower}).`,
  };
};

/** The library transcribes each new video once it's encoded: transcribing one still encoding bills it twice. */
export const autoTranscriptionPending = (libraryTranscribes: boolean, status: VideoStatus) =>
  libraryTranscribes && ["created", "uploaded", "processing", "transcoding", "jit-segmenting"].includes(status);

/** `talk.final.mp4` → `talk.final`; a URL's last path segment, decoded. The title when none is given. */
export const titleFrom = (name: string) => {
  const last =
    name
      .split(/[\\/]/)
      .filter((part) => part !== "")
      .at(-1) ?? name;
  let decoded = last;
  try {
    decoded = decodeURIComponent(last);
  } catch {
    // Not percent-encoded: as it is.
  }
  return decoded.replace(/\.[A-Za-z0-9]{2,5}$/, "") || decoded;
};

/** The player's embed page for a video. */
export const embedUrl = (library: number, video: string) =>
  `https://player.mediadelivery.net/embed/${library}/${video}`;

/** Player options as the embed URL's query, in a fixed order. */
export interface EmbedOptions {
  readonly autoplay?: boolean;
  readonly muted?: boolean;
  readonly loop?: boolean;
  readonly preload?: boolean;
  readonly responsive: boolean;
  readonly start?: number;
  readonly captions?: string;
}

export const embedQuery = (options: EmbedOptions): ReadonlyArray<readonly [string, string]> => [
  ...(["autoplay", "muted", "loop", "preload"] as const).flatMap((key) =>
    options[key] === undefined ? [] : [[key, String(options[key])] as const],
  ),
  ["responsive", String(options.responsive)],
  ...(options.start !== undefined ? [["t", String(options.start)] as const] : []),
  ...(options.captions ? [["captions", options.captions] as const] : []),
];

const DURATION_UNITS = { s: 1, m: 60, h: 3600, d: 86_400 } as const;

/** `90`, `90s`, `30m`, `1h`, `7d` as seconds (the field's pattern has checked the shape). */
export const durationSeconds = (text: string) => {
  const unit = /[smhd]$/.test(text) ? (text.slice(-1) as keyof typeof DURATION_UNITS) : "s";
  return Number.parseInt(text, 10) * DURATION_UNITS[unit];
};

const escapeAttribute = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;");

/** The iframe Bunny's dashboard gives: responsive (16:9, the page's width) or a fixed 640x360. */
export const embedIframe = (url: string, responsive: boolean) => {
  const frame = `<iframe src="${escapeAttribute(url)}" loading="lazy" style="border:0;${responsive ? "position:absolute;top:0;height:100%;width:100%;" : ""}"${responsive ? "" : ' width="640" height="360"'} allow="accelerometer;gyroscope;autoplay;encrypted-media;picture-in-picture;" allowfullscreen="true"></iframe>`;
  return responsive ? `<div style="position:relative;padding-top:56.25%;">${frame}</div>` : frame;
};

export const VideoEmbed = Schema.Struct({
  library: LibraryRef,
  video: Schema.Struct({ id: Schema.String, title: Schema.String }),
  /** The embed URL, with the player options and, when signed, `token` and `expires`. */
  url: Schema.String,
  iframe: Schema.String,
  /** The library requires embed view tokens, so the URL is signed. */
  signed: Schema.Boolean,
  /** When a signed URL stops working, ISO 8601; absent when unsigned. */
  expires: Schema.optionalKey(Schema.String),
});
export type VideoEmbed = typeof VideoEmbed.Type;
