/**
 * A Stream library's videos. The object (its actions and fields, that
 * `upload` reads a local file and reaches the web, that the library comes
 * from bunny.jsonc's `stream` section) is data in generator/overlay/stream.ts
 * → the IR. What data can't say is here:
 *
 * - `stream.videos.upload`: make the video and send its bytes over TUS,
 *   resuming from the server's offset; or have Stream fetch a URL.
 * - `stream.videos.transcribe`: estimate the cost, say it, then queue it.
 * - `stream.videos.embed`: the player URL and iframe, signed with the pull zone's token key.
 */
import type { Handlers } from "../kernel/from-ir.ts";
import { Transcription, UploadedVideo, VideoEmbed } from "./model.ts";
import { embedVideo, transcribeVideo, uploadVideo } from "./usecases.ts";

export * from "./model.ts";
export {
  embedVideo,
  TUS_CHUNK,
  TUS_ENDPOINT,
  TUS_MAX_CHUNK,
  transcribeVideo,
  tusHeaders,
  tusUpload,
  uploadVideo,
} from "./usecases.ts";

export const handlers: Handlers = {
  outputs: { UploadedVideo, Transcription, VideoEmbed },
  actions: {
    "stream.videos.upload": (_, id, input) => uploadVideo(id, input),
    "stream.videos.transcribe": (_, id, input) => transcribeVideo(id, input),
    "stream.videos.embed": (_, id, input) => embedVideo(id, input),
  },
};
