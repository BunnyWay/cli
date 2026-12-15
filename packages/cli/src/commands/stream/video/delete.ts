import { Effect } from "effect";
import {
  resolveVideoInteractive,
  streamLibraryContext,
} from "@/commands/stream/context.ts";
import {
  confirmUnlessForced,
  spinning,
  stream,
} from "@/commands/stream/effect.ts";
import { deleteVideo } from "@/commands/stream/videos-api.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { forceFlag, libFlag, videoPositional } from "./specs.ts";

interface VideoDeleteArgs {
  video?: string;
  lib?: string;
  force?: boolean;
}

export const streamVideoDeleteCommand = stream.nativeFlow<VideoDeleteArgs>()({
  command: "delete [video]",
  aliases: ["rm", "remove"],
  describe: "Delete a video from a Stream video library.",
  examples: [
    ["$0 stream videos delete 1a2b3c4d-...", "Delete a video by GUID"],
    ["$0 stream videos delete 1a2b3c4d-... --force", "Skip confirmation"],
    ["$0 stream videos delete", "Pick a video interactively"],
    [
      "$0 stream videos delete 1a2b3c4d-... --lib 12345",
      "A video in a specific library",
    ],
  ],
  run: ({ video: ref, lib, force, profile, output, verbose, apiKey }) =>
    Effect.gen(function* () {
      // Destructive: no link offer, and --force disables both pickers rather than deleting a picked video.
      const { client, libraryId } = yield* streamLibraryContext({
        lib,
        profile,
        output,
        verbose,
        apiKey,
        force,
      });
      const video = yield* resolveVideoInteractive(client, libraryId, ref, {
        output,
        force,
      });
      const confirmed = yield* confirmUnlessForced(
        { force, output },
        {
          message: `Deleting "${video.title}" needs a confirmation prompt.`,
          hint: "Re-run with --force to delete non-interactively.",
        },
        `Delete video ${video.title}? This cannot be undone.`,
      );
      const out = yield* Output;
      if (!confirmed) {
        yield* out.log("Cancelled.");
        return null;
      }
      yield* spinning("Deleting video...", () =>
        deleteVideo(client, libraryId, video.guid),
      );
      if (output !== "json")
        yield* out.success(`Deleted video ${video.title}.`);
      return { id: video.guid, title: video.title, removed: true };
    }),
  json: (result) => result,
  errors: {},
});

export const streamVideoDeleteLeaf = toLeaf(streamVideoDeleteCommand, {
  positionals: { video: videoPositional },
  flags: { lib: libFlag, force: forceFlag() },
});
