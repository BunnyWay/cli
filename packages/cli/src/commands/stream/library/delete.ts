import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { call } from "@/catalogue/operation.ts";
import {
  STREAM_MANIFEST,
  type StreamLibraryManifest,
} from "@/commands/stream/constants.ts";
import {
  confirmUnlessForced,
  fromLegacy,
  spinning,
  stream,
} from "@/commands/stream/effect.ts";
import { resolveLibraryInteractive } from "@/commands/stream/interactive.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { loadManifest, removeManifest } from "@/core/manifest.ts";
import { toLeaf } from "@/root/native.ts";

interface LibraryDeleteArgs {
  library?: string;
  force?: boolean;
}

export const streamLibraryDeleteCommand =
  stream.nativeFlow<LibraryDeleteArgs>()({
    command: "delete [library]",
    aliases: ["rm", "remove"],
    describe: "Delete a Stream video library and all of its videos.",
    examples: [
      ["$0 stream libraries delete my-library", "Delete a video library"],
      ["$0 stream libraries delete my-library --force", "Skip confirmation"],
      ["$0 stream libraries delete", "Pick a library interactively"],
    ],
    run: ({ library, force, profile, output, verbose, apiKey }) =>
      Effect.gen(function* () {
        // Destructive: --force must not silently delete a picked library, so it disables the picker.
        const lib = yield* resolveLibraryInteractive(library, {
          output,
          force,
        });

        const confirmed = yield* confirmUnlessForced(
          { force, output },
          {
            message: `Deleting "${lib.Name}" needs a confirmation prompt.`,
            hint: "Re-run with --force to delete non-interactively.",
          },
          `Delete video library ${lib.Name} and all ${lib.VideoCount ?? 0} video(s)? This cannot be undone.`,
        );
        const out = yield* Output;
        if (!confirmed) {
          yield* out.log("Cancelled.");
          return null;
        }

        yield* Progress.step("Deleting video library...")(
          call("stream.libraries.delete", { path: { id: lib.Id as number } }),
        );

        // Drop a manifest that pointed at the deleted library so later commands don't resolve a ghost.
        const manifest = loadManifest<StreamLibraryManifest>(STREAM_MANIFEST);
        const unlinked = manifest.id === lib.Id;
        if (unlinked) removeManifest(STREAM_MANIFEST);

        if (output !== "json") {
          yield* out.success(`Deleted video library ${lib.Name}.`);
          if (unlinked)
            yield* out.dim(`Removed stale .bunny/${STREAM_MANIFEST}.`);
        }
        return { id: lib.Id, name: lib.Name, removed: true };
      }),
    json: (result) => result,
    errors: {},
  });

export const streamLibraryDeleteLeaf = toLeaf(streamLibraryDeleteCommand, {
  positionals: {
    library: positional.string("library", "Video library name or ID"),
  },
  flags: {
    force: flag.boolean("force", "Skip confirmation prompt", { alias: "f" }),
  },
});
