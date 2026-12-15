import { Effect } from "effect";
import { streamLibraryContext } from "@/commands/stream/context.ts";
import { spinning, stream } from "@/commands/stream/effect.ts";
import {
  fetchVideos,
  formatDuration,
  videoStatusLabel,
} from "@/commands/stream/videos-api.ts";
import { flag } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { formatBytes, formatDateTime, formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { libFlag } from "./specs.ts";

interface VideoListArgs {
  lib?: string;
  search?: string;
  collection?: string;
}

export const streamVideoListCommand = stream.nativeFlow<VideoListArgs>()({
  command: "list",
  aliases: ["ls"],
  describe: "List the videos in a Stream video library.",
  examples: [
    ["$0 stream videos list", "List videos in the linked library"],
    ["$0 stream videos list --lib 12345", "List videos in a specific library"],
    ["$0 stream videos list --search launch", "Filter by title"],
    [
      "$0 stream videos list --collection 8a7b6c5d-...",
      "Only videos in one collection",
    ],
    [
      "$0 stream videos upload ./video.mp4",
      "Videos are added with upload or fetch; there is no video create",
    ],
  ],
  run: ({ lib, search, collection, profile, output, verbose, apiKey }) =>
    Effect.gen(function* () {
      const { client, libraryId } = yield* streamLibraryContext({
        lib,
        profile,
        output,
        verbose,
        apiKey,
        offerLink: true,
      });
      const videos = yield* spinning("Fetching videos...", () =>
        fetchVideos(client, libraryId, {
          search,
          collection: collection?.trim() || undefined,
        }),
      );
      if (output === "json") return videos;

      const out = yield* Output;
      if (videos.length === 0) {
        yield* out.info("No videos found.");
        yield* out.dim("Add one with `bunny stream videos upload <file>`.");
        return videos;
      }
      yield* out.log(
        formatTable(
          ["ID", "Title", "Status", "Size", "Length", "Views", "Uploaded"],
          videos.map((video) => [
            video.guid,
            video.title,
            videoStatusLabel(video.status),
            formatBytes(video.storageSize ?? 0),
            formatDuration(video.length),
            String(video.views ?? 0),
            formatDateTime(video.dateUploaded),
          ]),
          output,
        ),
      );
      return videos;
    }),
  json: (videos) => videos,
  errors: {},
});

export const streamVideoListLeaf = toLeaf(streamVideoListCommand, {
  flags: {
    lib: libFlag,
    search: flag.string("search", "Only list videos matching this search term"),
    collection: flag.string(
      "collection",
      "Only list videos in this collection ID (see `bunny stream collections list`)",
    ),
  },
});
