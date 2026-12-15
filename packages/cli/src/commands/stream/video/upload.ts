import { stat } from "node:fs/promises";
import { basename } from "node:path";
import { Effect } from "effect";
import { streamLibraryContext } from "@/commands/stream/context.ts";
import {
  fromLegacy,
  spinning,
  steered,
  stream,
} from "@/commands/stream/effect.ts";
import { tusUpload } from "@/commands/stream/tus-api.ts";
import {
  createVideo,
  deleteVideo,
  directPlayUrl,
  fetchVideo,
  libraryApiKey,
  type StreamClient,
  uploadVideoFile,
  videoStatusLabel,
} from "@/commands/stream/videos-api.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { UserError } from "@/core/errors.ts";
import { formatBytes, formatKeyValue } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { localFileArg } from "./file-arg.ts";
import { libFlag } from "./specs.ts";

interface UploadArgs {
  file?: string;
  lib?: string;
  title?: string;
  collection?: string;
  thumbnailTime?: number;
}

/**
 * Files larger than this go through resumable (TUS) uploads.
 *
 * A single PUT of a multi-gigabyte file has to succeed in one attempt; past this
 * size the odds of that stop being good enough.
 */
export const TUS_THRESHOLD_BYTES = 2 * 1024 ** 3;

/** Video containers offered by the file picker when no path is given. */
export const VIDEO_EXTENSIONS = [
  ".mp4",
  ".m4v",
  ".mov",
  ".mkv",
  ".webm",
  ".avi",
  ".wmv",
  ".flv",
  ".mpg",
  ".mpeg",
  ".ts",
  ".mts",
  ".m2ts",
  ".3gp",
  ".mxf",
];

/** Which upload mechanism a file of this size uses. */
export function uploadStrategy(size: number): "put" | "tus" {
  return size > TUS_THRESHOLD_BYTES ? "tus" : "put";
}

/** The video title: `--title` when given, otherwise the file's name. */
export function videoTitle(file: string, title?: string): string {
  const trimmed = title?.trim();
  return trimmed || basename(file);
}

/**
 * Size of the file to upload, or a UserError explaining why it can't be sent.
 *
 * Checked before any API call so a typo never leaves an empty video behind.
 */
export async function uploadFileSize(file: string): Promise<number> {
  const entry = await stat(file).catch(() => null);
  if (!entry) throw new UserError(`File not found: ${file}`);
  if (entry.isDirectory()) {
    throw new UserError(
      `${file} is a directory, and upload takes a single video file.`,
      "Upload each video in turn.",
    );
  }
  if (!entry.isFile()) {
    throw new UserError(`${file} is not a regular file.`);
  }
  return entry.size;
}

/** Video statuses that mean no bytes ever landed, so the shell is safe to delete. */
const EMPTY_VIDEO_STATUSES = new Set([
  0, // Created
  6, // UploadFailed
]);

/**
 * Whether a video is still an empty shell and can be cleaned up.
 *
 * Exported for testing: this is the guard that decides whether a failed upload
 * deletes anything at all.
 */
export function isEmptyVideoShell(status: number | undefined): boolean {
  return status !== undefined && EMPTY_VIDEO_STATUSES.has(status);
}

/**
 * Clean up after a failed byte upload, but only when nothing was stored.
 *
 * A lost or failed response does not prove the server rejected the bytes, so the
 * video's own status decides: an untouched shell is deleted, and anything else
 * (including a status that cannot be read) is kept and reported. Deleting on
 * ambiguity would throw away a good upload.
 */
const removeOrphanVideo = (
  client: StreamClient,
  libraryId: number,
  videoId: string,
) =>
  Effect.gen(function* () {
    const out = yield* Output;
    const read = yield* Effect.either(
      fromLegacy(() => fetchVideo(client, libraryId, videoId)),
    );
    if (read._tag === "Left") {
      yield* out.warn(
        `Upload failed, and the state of video ${videoId} could not be read (${read.left.message}); leaving it in place.`,
      );
      yield* out.dim("Check it with `bunny stream videos list`.");
      return;
    }
    const status = read.right.status;
    if (!isEmptyVideoShell(status)) {
      yield* out.warn(
        `Upload reported a failure, but video ${videoId} is ${videoStatusLabel(status)}, so the upload may have succeeded; leaving it in place.`,
      );
      yield* out.dim("Check it with `bunny stream videos list`.");
      return;
    }
    const removed = yield* Effect.either(
      fromLegacy(() => deleteVideo(client, libraryId, videoId)),
    );
    yield* out.warn(
      removed._tag === "Right"
        ? `Upload failed; removed the empty video ${videoId}.`
        : `Upload failed, and removing the empty video ${videoId} also failed: ${removed.left.message}`,
    );
  });

export const streamVideoUploadCommand = stream.nativeFlow<UploadArgs>()({
  command: "upload [file]",
  describe: "Upload a local video file to a Stream video library.",
  examples: [
    ["$0 stream videos upload ./video.mp4", "Upload to the linked library"],
    [
      "$0 stream videos upload",
      "Interactive: pick a video file from the current directory",
    ],
    [
      "$0 stream videos upload ./video.mp4 --lib 12345",
      "Upload to a specific library",
    ],
    [
      '$0 stream videos upload ./video.mp4 --title "Launch demo"',
      "Set the video title",
    ],
    [
      "$0 stream videos upload ./video.mp4 --collection 8a7b6c5d-...",
      "Upload into a collection",
    ],
    [
      "$0 stream videos upload ./video.mp4 --thumbnail-time 5000",
      "Grab the thumbnail from 5s in",
    ],
    [
      "$0 stream videos fetch https://example.com/video.mp4",
      "For a remote video, let bunny.net fetch it instead",
    ],
  ],

  run: ({
    file: fileArg,
    lib,
    title,
    collection,
    thumbnailTime,
    profile,
    output,
    verbose,
    apiKey,
  }) =>
    Effect.gen(function* () {
      const file = yield* localFileArg(fileArg, {
        output,
        noun: "video file",
        extensions: VIDEO_EXTENSIONS,
        usage: "bunny stream videos upload ./video.mp4",
      });
      const size = yield* fromLegacy(() => uploadFileSize(file));
      const resumable = uploadStrategy(size) === "tus";

      const { client, library, libraryId } = yield* streamLibraryContext({
        lib,
        profile,
        output,
        verbose,
        apiKey,
        offerLink: true,
      });
      // Resumable uploads sign with the library key instead of sending it, so read it up front.
      const streamKey = resumable
        ? yield* fromLegacy(() => libraryApiKey(library))
        : undefined;

      const wanted = videoTitle(file, title);
      const created = yield* spinning(`Creating video ${wanted}...`, () =>
        createVideo(client, libraryId, wanted, {
          collectionId: collection?.trim() || undefined,
          thumbnailTime,
        }),
      );

      yield* steered(
        `Uploading ${basename(file)} (${formatBytes(size)})...`,
        async (relabel) => {
          if (!resumable) {
            await uploadVideoFile(client, libraryId, created.guid, file);
            return;
          }
          relabel(
            `Uploading ${basename(file)} (0 B/${formatBytes(size)}, 0%) resumably...`,
          );
          await tusUpload({
            libraryId,
            apiKey: streamKey as string,
            videoId: created.guid,
            filePath: file,
            size,
            title: wanted,
            filetype: Bun.file(file).type || undefined,
            onProgress: (uploaded, total) => {
              const percent = Math.floor((uploaded / total) * 100);
              relabel(
                `Uploading ${basename(file)} (${formatBytes(uploaded)}/${formatBytes(total)}, ${percent}%) resumably...`,
              );
            },
          });
        },
      ).pipe(
        Effect.tapError(() =>
          removeOrphanVideo(client, libraryId, created.guid),
        ),
        Effect.tapDefect(() =>
          removeOrphanVideo(client, libraryId, created.guid),
        ),
      );

      const out = yield* Output;
      // The bytes are already stored, so a failed refresh falls back to the created video for the summary.
      const video = yield* spinning("Reading video status...", () =>
        fetchVideo(client, libraryId, created.guid),
      ).pipe(
        Effect.catchAll((failure) =>
          Effect.as(
            verbose
              ? out.debug(
                  `Could not refresh video ${created.guid}: ${failure.message}`,
                )
              : Effect.void,
            created,
          ),
        ),
      );
      if (output === "json") return video;

      yield* out.success(`Uploaded ${video.title} to ${library.Name}.`);
      yield* out.log(
        formatKeyValue(
          [
            { key: "Video ID", value: video.guid },
            { key: "Library", value: `${library.Name ?? ""} (${libraryId})` },
            { key: "Status", value: videoStatusLabel(video.status) },
            {
              key: "Direct play",
              value: directPlayUrl(libraryId, video.guid),
            },
            { key: "Size", value: formatBytes(size) },
          ],
          output,
        ),
      );
      yield* out.dim("Encoding continues in the background.");
      return video;
    }),
  json: (video) => video,
  errors: {},
});

export const streamVideoUploadLeaf = toLeaf(streamVideoUploadCommand, {
  positionals: {
    file: positional.string(
      "file",
      "Path to the local video file to upload (prompts if omitted)",
    ),
  },
  flags: {
    lib: libFlag,
    title: flag.string("title", "Video title (defaults to the file name)"),
    collection: flag.string(
      "collection",
      "Collection ID to put the video in (see `bunny stream collections list`)",
    ),
    thumbnailTime: flag.number(
      "thumbnail-time",
      "Video time in milliseconds to grab the main thumbnail from at ingest",
    ),
  },
});
