import { Effect } from "effect";
import {
  resolveVideoInteractive,
  streamLibraryContext,
} from "@/commands/stream/context.ts";
import { stream } from "@/commands/stream/effect.ts";
import {
  directPlayUrl,
  formatDuration,
  type VideoModel,
  videoStatusLabel,
} from "@/commands/stream/videos-api.ts";
import { Output } from "@/core/effect/output.ts";
import { formatBytes, formatDateTime, formatKeyValue } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { libFlag, videoPositional } from "./specs.ts";

interface VideoShowArgs {
  video?: string;
  lib?: string;
}

/**
 * The caption languages on a video, as a count plus their codes.
 *
 * `stream transcribe` and `stream smart` point here to check their results, so
 * the row has to say what is actually present.
 */
export function captionSummary(video: VideoModel): string {
  const captions = video.captions ?? [];
  if (captions.length === 0) return "—";
  const codes = captions
    .map((caption) => caption.srclang ?? "?")
    .filter(Boolean);
  return `${captions.length} (${codes.join(", ")})`;
}

export const streamVideoShowCommand = stream.nativeFlow<VideoShowArgs>()({
  command: "show [video]",
  describe: "Show details for a video.",
  examples: [
    ["$0 stream videos show 1a2b3c4d-...", "Show a video by GUID"],
    ["$0 stream videos show", "Pick a video interactively"],
    ["$0 stream videos show 1a2b3c4d-... --output json", "JSON output"],
    [
      "$0 stream videos show 1a2b3c4d-... --lib 12345",
      "A video in a specific library",
    ],
  ],
  run: ({ video: ref, lib, profile, output, verbose, apiKey }) =>
    Effect.gen(function* () {
      const { client, libraryId } = yield* streamLibraryContext({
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
      if (output === "json") return video;

      const out = yield* Output;
      yield* out.log(
        formatKeyValue(
          [
            { key: "ID", value: video.guid },
            { key: "Title", value: video.title },
            { key: "Status", value: videoStatusLabel(video.status) },
            { key: "Size", value: formatBytes(video.storageSize ?? 0) },
            { key: "Length", value: formatDuration(video.length) },
            { key: "Resolutions", value: video.availableResolutions || "—" },
            { key: "Captions", value: captionSummary(video) },
            { key: "Views", value: String(video.views ?? 0) },
            { key: "Collection", value: video.collectionId || "—" },
            { key: "Direct play", value: directPlayUrl(libraryId, video.guid) },
            { key: "Uploaded", value: formatDateTime(video.dateUploaded) },
          ],
          output,
        ),
      );
      return video;
    }),
  json: (video) => video,
  errors: {},
});

export const streamVideoShowLeaf = toLeaf(streamVideoShowCommand, {
  positionals: { video: videoPositional },
  flags: { lib: libFlag },
});
