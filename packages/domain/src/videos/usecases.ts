/**
 * Uploading a video and transcribing one, over the ports.
 *
 * An upload makes the video (`stream.videos.create`), then sends its bytes
 * with TUS, the resumable upload protocol Stream speaks at its own
 * endpoint (not in its spec, so through the `Web` port). Each chunk's
 * answer says how far the server got; a chunk that fails is retried from
 * the offset the server reports (`HEAD`), so a dropped connection costs at
 * most a chunk. The file is read a chunk at a time (`LocalFile`), from the
 * offset being sent, so memory stays bounded by the chunk. A failed upload leaves no empty video behind: the shell is
 * deleted, unless Stream says it holds something.
 */
import { ApiRejected, CommandInputError, read, run } from "@bunny.net/catalogue";
import { Clock, Duration, Effect, Option, Schema } from "effect";
import type {
  StreamVideosEmbedInput,
  StreamVideosTranscribeInput,
  StreamVideosUploadInput,
} from "../generated/inputs.ts";
import { idFrom, PullZoneId, VideoId, type VideoLibraryId } from "../kernel/ids.ts";
import {
  LocalFileFailed,
  Planning,
  Progress,
  readRange,
  sendWeb,
  sha256,
  type WebAnswer,
  webText,
} from "../kernel/ports/index.ts";
import { waitFor } from "../kernel/wait.ts";
import { FetchAnswer, type LibraryWire, libraryRef, statusOf, uploaded, VideoWire } from "./mapping.ts";
import {
  autoTranscriptionPending,
  durationSeconds,
  embedIframe,
  embedQuery,
  embedUrl,
  estimateTranscription,
  isEmptyShell,
  isFailed,
  isPlayable,
  type Transcription,
  titleFrom,
  type VideoEmbed,
} from "./model.ts";

/** Stream's TUS endpoint. Not in its spec, so pinned here. */
export const TUS_ENDPOINT = "https://video.bunnycdn.com/tusupload";
/**
 * Bytes per PATCH, and so the most of the file in memory at once: big
 * enough to be quick, small enough that progress moves and a retry loses
 * little. `TUS_MAX_CHUNK` caps what a caller may ask for.
 */
export const TUS_CHUNK = 16 * 1024 * 1024;
export const TUS_MAX_CHUNK = 64 * 1024 * 1024;
/** How long the upload's signature holds: long enough for a large file. */
const TUS_VALID_FOR = Duration.hours(6);
/** Tries per chunk, re-reading the offset in between. */
const TUS_TRIES = 3;
/** How long `--wait` waits for Stream to encode a video. */
const ENCODE_TIMEOUT = Duration.hours(2);

/** Base64 of a string's UTF-8 bytes, for TUS metadata. */
const base64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));

/**
 * The headers every TUS request carries: the signature is SHA-256 of
 * library id, the library's key, the expiry and the video id, so the key
 * itself is never sent.
 */
export const tusHeaders = (library: number, key: string, video: string, expires: number) =>
  Effect.map(sha256(`${library}${key}${expires}${video}`), (signature) => ({
    AuthorizationSignature: signature,
    AuthorizationExpire: String(expires),
    VideoId: video,
    LibraryId: String(library),
    "Tus-Resumable": "1.0.0",
  }));

const offsetOf = (answer: WebAnswer, fallback: number) => {
  const parsed = Number.parseInt(answer.headers["upload-offset"] ?? "", 10);
  return Number.isFinite(parsed) ? parsed : fallback;
};

/** An offset conflict (resuming fixes it), a lock, a rate limit or the server's trouble: worth another try. */
const retryable = (status: number) => status === 409 || status === 423 || status === 429 || status >= 500;

const refused = (status: number, reason: string) =>
  new ApiRejected({ operation: "stream.videos.upload", status, reason });

export interface TusUpload {
  readonly library: number;
  /** The library's own API key: signed, never sent. */
  readonly key: string;
  readonly video: string;
  /** The file, read a chunk at a time through `LocalFile`: never whole. */
  readonly path: string;
  readonly size: number;
  readonly title: string;
  readonly chunk?: number;
}

/** Send a file's bytes with TUS, from the server's offset, reporting each chunk through `Progress`. */
export const tusUpload = (upload: TusUpload) =>
  Effect.gen(function* () {
    const progress = yield* Progress;
    const chunk = Math.min(upload.chunk ?? TUS_CHUNK, TUS_MAX_CHUNK);
    const total = upload.size;
    const expires = Math.floor((yield* Clock.currentTimeMillis) / 1000) + Duration.toSeconds(TUS_VALID_FOR);
    const headers = yield* tusHeaders(upload.library, upload.key, upload.video, expires);
    const what = `Uploading ${upload.title}`;

    const created = yield* sendWeb({
      method: "POST",
      url: TUS_ENDPOINT,
      headers: {
        ...headers,
        "Upload-Length": String(total),
        "Upload-Metadata": `title ${base64(upload.title)}`,
      },
    });
    if (created.status < 200 || created.status >= 300) {
      return yield* refused(
        created.status,
        created.status === 401 || created.status === 403
          ? "the upload's signature was refused: the library's key may have been reset, so try again"
          : `the resumable upload wasn't started${webText(created) ? `: ${webText(created).slice(0, 200)}` : ""}`,
      );
    }
    const location = created.headers.location;
    if (!location) return yield* refused(created.status, "the resumable upload was started without a URL to send to");
    const target = new URL(location, TUS_ENDPOINT).toString();

    let offset = 0;
    yield* progress.report({ _tag: "Advanced", what, done: 0, total, unit: "bytes" });
    while (offset < total) {
      let moved = false;
      let last = "";
      for (let attempt = 1; attempt <= TUS_TRIES && !moved; attempt++) {
        if (attempt > 1) {
          // Resume from what the server holds: it may have kept part of the chunk that failed.
          yield* Effect.sleep(Duration.millis(500 * attempt));
          const head = yield* Effect.option(sendWeb({ method: "HEAD", url: target, headers }));
          if (Option.isSome(head) && head.value.status < 300) offset = offsetOf(head.value, offset);
          if (offset >= total) break;
        }
        const end = Math.min(offset + chunk, total);
        // Only this chunk is read, from wherever the server says it got to.
        const body = yield* readRange(upload.path, offset, end - offset);
        if (body.length !== end - offset) {
          return yield* new LocalFileFailed({ path: upload.path, reason: "it changed size while uploading" });
        }
        const sent = yield* Effect.result(
          sendWeb({
            method: "PATCH",
            url: target,
            headers: { ...headers, "Upload-Offset": String(offset), "Content-Type": "application/offset+octet-stream" },
            body,
            timeout: Duration.minutes(10),
          }),
        );
        if (sent._tag === "Failure") {
          last = sent.failure.reason;
          continue;
        }
        const answer = sent.success;
        if (answer.status >= 300) {
          last = `HTTP ${answer.status}`;
          if (!retryable(answer.status)) {
            return yield* refused(answer.status, `the upload stopped at ${offset} of ${total} bytes`);
          }
          continue;
        }
        const next = offsetOf(answer, end);
        if (next <= offset) {
          last = `the server didn't move past ${offset} bytes`;
          continue;
        }
        offset = next;
        moved = true;
        yield* progress.report({ _tag: "Advanced", what, done: offset, total, unit: "bytes" });
      }
      if (!moved && offset < total) {
        return yield* refused(
          502,
          `the upload stalled at ${offset} of ${total} bytes after ${TUS_TRIES} tries (${last || "no answer"})`,
        );
      }
    }
  });

const libraryOf = (id: VideoLibraryId) => read("stream.libraries.get", { params: { id } });

const videoIdOf = (guid: string) =>
  Option.match(idFrom(VideoId, guid), {
    onNone: () => Effect.fail(new CommandInputError({ message: `"${guid}" isn't a video id` })),
    onSome: Effect.succeed,
  });

const readVideo = (library: VideoLibraryId, guid: string) =>
  Effect.flatMap(videoIdOf(guid), (videoId) =>
    read("stream.videos.get", { params: { libraryId: library, videoId } }, VideoWire),
  );

/** Wait until Stream has encoded the video, or given up on it. */
const encoded = (library: VideoLibraryId, video: VideoWire, title: string) =>
  Effect.map(
    waitFor({
      what: `Stream to encode ${title}`,
      poll: () => readVideo(library, video.guid),
      until: (now) => isPlayable(statusOf(now)) || isFailed(statusOf(now)),
      describe: (now) => statusOf(now),
      timeout: ENCODE_TIMEOUT,
      interval: Duration.seconds(5),
      maxInterval: Duration.seconds(30),
    }),
    Option.getOrElse(() => video),
  );

/**
 * After a failed upload: delete the video only if it's still an empty shell.
 * A lost answer doesn't prove the bytes didn't land, so anything else stays.
 */
const cleanUp = (library: VideoLibraryId, guid: string) =>
  Effect.gen(function* () {
    const now = yield* Effect.option(readVideo(library, guid));
    if (Option.isNone(now) || !isEmptyShell(statusOf(now.value))) return false;
    const videoId = yield* videoIdOf(guid);
    yield* run("stream.videos.delete", { params: { libraryId: library, videoId } });
    return true;
  }).pipe(Effect.orElseSucceed(() => false));

const fetchFromUrl = (id: VideoLibraryId, input: StreamVideosUploadInput, url: string, library: LibraryWire) =>
  Effect.gen(function* () {
    const title = input.title ?? titleFrom(new URL(url).pathname);
    const answer = yield* read(
      "stream.videos.fetch",
      {
        params: {
          libraryId: id,
          ...(input.collection ? { collectionId: input.collection } : {}),
          ...(input.thumbnailTime !== undefined ? { thumbnailTime: input.thumbnailTime } : {}),
        },
        body: { url, title },
      },
      FetchAnswer,
    );
    if (answer.success === false) {
      return yield* new ApiRejected({ operation: "stream.videos.fetch", status: 400, reason: answer.message ?? "" });
    }
    const ref = libraryRef(id, library);
    // A dry run, or an answer without the new video's id: nothing to read back.
    if (!answer.id) return uploaded(ref, "url", title, undefined);
    const video = yield* readVideo(id, answer.id);

    return uploaded(ref, "url", title, input.wait ? yield* encoded(id, video, title) : video);
  });

/** `stream videos upload`: a file over TUS, or a URL Stream fetches. */
export const uploadVideo = (id: VideoLibraryId, input: StreamVideosUploadInput) =>
  Effect.gen(function* () {
    const library = yield* libraryOf(id);
    if (input.url) return yield* fetchFromUrl(id, input, input.url, library);

    const file = input.file;
    if (!file) return yield* new CommandInputError({ message: "Name a video file to upload, or --url" });
    if (file.size === 0) return yield* new CommandInputError({ message: `${file.path} is empty` });
    const title = input.title ?? titleFrom(file.name);
    const ref = libraryRef(id, library);
    const created = yield* read(
      "stream.videos.create",
      {
        params: { libraryId: id },
        body: {
          title,
          ...(input.collection ? { collectionId: input.collection } : {}),
          ...(input.thumbnailTime !== undefined ? { thumbnailTime: input.thumbnailTime } : {}),
        },
      },
      Schema.Struct({ guid: Schema.optionalKey(Schema.String) }),
    );

    const plan = yield* Planning;
    if (plan || !created.guid) {
      plan?.steps.push(`would upload ${file.name} (${file.size} bytes) to the new video, resumably`);
      return uploaded(ref, "file", title, undefined, file.size);
    }
    const guid = created.guid;
    if (!library.ApiKey) {
      return yield* new CommandInputError({ message: `Video library ${id} has no API key to sign the upload with` });
    }
    yield* tusUpload({ library: id, key: library.ApiKey, video: guid, path: file.path, size: file.size, title }).pipe(
      Effect.tapError(() => cleanUp(id, guid)),
    );
    const video = yield* readVideo(id, guid).pipe(
      // The bytes are there: a failed read-back doesn't make the upload a failure.
      Effect.orElseSucceed((): VideoWire => ({ guid, title, status: 1 })),
    );

    return uploaded(ref, "file", title, input.wait ? yield* encoded(id, video, title) : video, file.size);
  });

/** `stream videos transcribe`: say what it costs, then queue it. */
export const transcribeVideo = (id: VideoLibraryId, input: StreamVideosTranscribeInput) =>
  Effect.gen(function* () {
    const videoId = yield* videoIdOf(input.video);
    const [library, video] = yield* Effect.all(
      [libraryOf(id), read("stream.videos.get", { params: { libraryId: id, videoId } }, VideoWire)],
      { concurrency: 2 },
    );
    const targets =
      input.languages && input.languages.length > 0 ? input.languages : (library.TranscribingCaptionLanguages ?? []);
    const estimate = estimateTranscription(video.length ?? 0, targets, input.sourceLanguage);
    const pending = autoTranscriptionPending(library.EnableTranscribing === true, statusOf(video));
    const title = video.title ?? video.guid;
    const notes = [
      `Transcribing ${title}: ${estimate.summary}`,
      ...(pending
        ? [
            "This library transcribes new videos itself once they're encoded, and this one is still encoding: transcribing it now may bill it twice.",
          ]
        : []),
    ];
    const plan = yield* Planning;
    if (plan) plan.steps.push(...notes.map((note) => `would note: ${note}`));
    else for (const message of notes) yield* (yield* Progress).report({ _tag: "Noted", message });

    yield* run("stream.videos.transcribe", {
      params: { libraryId: id, videoId, ...(input.overwrite ? { force: true } : {}) },
      body: {
        ...(input.languages && input.languages.length > 0 ? { targetLanguages: input.languages } : {}),
        ...(input.sourceLanguage ? { sourceLanguage: input.sourceLanguage } : {}),
        ...(input.title !== undefined ? { generateTitle: input.title } : {}),
        ...(input.description !== undefined ? { generateDescription: input.description } : {}),
        ...(input.chapters !== undefined ? { generateChapters: input.chapters } : {}),
        ...(input.moments !== undefined ? { generateMoments: input.moments } : {}),
      },
    });

    return {
      library: libraryRef(id, library),
      video: { id: video.guid, title, length: video.length ?? 0 },
      estimate,
      autoTranscriptionPending: pending,
      overwrite: input.overwrite,
    } satisfies Transcription;
  });

/**
 * `stream videos embed`: the player URL with its options, and the iframe for it.
 * A library with embed view tokens on gets a signed URL: `token` is SHA-256 of
 * the token key, the video id and `expires` (Unix seconds). The key is the
 * library's pull zone's; it's read, used and never returned.
 */
export const embedVideo = (id: VideoLibraryId, input: StreamVideosEmbedInput) =>
  Effect.gen(function* () {
    const [library, video] = yield* Effect.all([libraryOf(id), readVideo(id, input.video)], { concurrency: 2 });
    const query = new URLSearchParams(embedQuery(input).map(([key, value]) => [key, value]));
    const signed = library.PlayerTokenAuthenticationEnabled === true;
    let expires: number | undefined;
    if (signed) {
      const zone = yield* Option.match(idFrom(PullZoneId, library.PullZoneId ?? 0), {
        onNone: () =>
          Effect.fail(
            new CommandInputError({ message: "This library signs embed URLs, but has no pull zone to hold the key" }),
          ),
        onSome: (pullZone) => read("pullzones.get", { params: { id: pullZone } }),
      });
      if (!zone.ZoneSecurityKey) {
        return yield* new CommandInputError({
          message: "This library signs embed URLs, but its token key couldn't be read: the API key may not reach it",
        });
      }
      expires = Math.floor((yield* Clock.currentTimeMillis) / 1000) + durationSeconds(input.expires);
      query.set("token", yield* sha256(`${zone.ZoneSecurityKey}${video.guid}${expires}`));
      query.set("expires", String(expires));
    }
    const url = `${embedUrl(id, video.guid)}?${query}`;

    return {
      library: libraryRef(id, library),
      video: { id: video.guid, title: video.title ?? video.guid },
      url,
      iframe: embedIframe(url, input.responsive),
      signed,
      ...(expires !== undefined ? { expires: new Date(expires * 1000).toISOString() } : {}),
    } satisfies VideoEmbed;
  });
