import { Effect } from "effect";
import {
  resolveVideoInteractive,
  streamLibraryContext,
} from "@/commands/stream/context.ts";
import { refuse, spinning, stream } from "@/commands/stream/effect.ts";
import {
  estimateTranscription,
  formatTranscriptionEstimate,
  outputLanguages,
} from "@/commands/stream/transcription-cost.ts";
import {
  reencodeVideo,
  videoStatusLabel,
} from "@/commands/stream/videos-api.ts";
import { Output } from "@/core/effect/output.ts";
import { formatKeyValue } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { libFlag, videoPositional } from "./specs.ts";

interface ReencodeArgs {
  video?: string;
  lib?: string;
}

export const streamVideoEncodeCommand = stream.nativeFlow<ReencodeArgs>()({
  command: "encode [video]",
  aliases: ["reencode"],
  describe: "Re-encode a video with the library's current encoding settings.",
  examples: [
    ["$0 stream videos encode 1a2b3c4d-...", "Re-encode one video"],
    ["$0 stream videos encode", "Pick a video interactively"],
    [
      "$0 stream videos encode 1a2b3c4d-... --lib 12345",
      "A video in a specific library",
    ],
  ],

  run: ({ video: ref, lib, profile, output, verbose, apiKey }) =>
    Effect.gen(function* () {
      const { client, library, libraryId } = yield* streamLibraryContext({
        lib,
        profile,
        output,
        verbose,
        apiKey,
        offerLink: true,
      });
      const video = yield* resolveVideoInteractive(client, libraryId, ref, {
        output,
      });

      // Re-encoding works from the stored original; without it the API answers 400.
      if (video.hasOriginal === false) {
        return yield* refuse(
          `${video.title} has no stored original file, so it can't be re-encoded.`,
          "Upload the video again; turn on --keep-original (bunny stream libraries update) to keep originals for new uploads.",
        );
      }

      // A transcribing library only transcribes again (billed separately) when its languages changed since.
      const autoTranscribe = library.EnableTranscribing ?? false;
      const out = yield* Output;

      // Re-encoding regenerates every rendition, so it is billed like a new encode.
      if (output !== "json") {
        yield* out.warn(
          "Re-encoding regenerates every output and is billed like the original encode (Premium Encoding rates apply on the premium tier).",
        );
        if (autoTranscribe) {
          const estimate = estimateTranscription(
            video.length,
            outputLanguages(undefined, library.TranscribingCaptionLanguages),
          );
          yield* out.warn(
            `Transcribing is on for this library. Re-encoding keeps the existing transcription and only transcribes again, billed separately, if the library's transcribing languages changed since this video was transcribed. If they did: ${formatTranscriptionEstimate(estimate)}`,
          );
        }
      }

      const updated = yield* spinning("Queueing re-encode...", () =>
        reencodeVideo(client, libraryId, video.guid),
      );
      const document = { ...updated, transcribingEnabled: autoTranscribe };
      if (output === "json") return document;

      yield* out.success(`Queued a re-encode of ${updated.title}.`);
      yield* out.log(
        formatKeyValue(
          [
            { key: "Video ID", value: updated.guid },
            { key: "Status", value: videoStatusLabel(updated.status) },
          ],
          output,
        ),
      );
      return document;
    }),
  json: (document) => document,
  errors: {},
});

const specs = {
  positionals: { video: videoPositional },
  flags: { lib: libFlag },
};

export const streamVideoEncodeLeaf = toLeaf(streamVideoEncodeCommand, specs);

/** The hidden `stream encode reencode` spelling. */
export const streamEncodeReencodeLeaf = toLeaf(
  { ...streamVideoEncodeCommand, command: "reencode [video]", aliases: [] },
  specs,
);
