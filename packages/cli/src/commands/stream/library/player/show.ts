import { Effect } from "effect";
import { stream } from "@/commands/stream/effect.ts";
import { positional } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { streamPlayerGet } from "@/tools/stream/index.ts";
import { resolveLibraryRef } from "../library-ref.ts";
import { runTool, toolContextFor } from "../tool-run.ts";
import { formatPlayerSettings } from "./render.ts";

interface PlayerShowArgs {
  library?: string;
}

export const streamLibraryPlayerShowCommand =
  stream.nativeFlow<PlayerShowArgs>()({
    command: "show [library]",
    describe: "Show a video library's player settings.",
    examples: [
      ["$0 stream libraries player show my-library", "Show player settings"],
      ["$0 stream libraries player show", "Use the linked library"],
      [
        "$0 stream libraries player show my-library --output json",
        "JSON output",
      ],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const ctx = yield* toolContextFor(args);
        const lib = yield* resolveLibraryRef(ctx, args.library, {
          output: args.output,
        });
        const player = yield* runTool(
          "Fetching player settings...",
          streamPlayerGet,
          ctx,
          { library: lib.id },
        );
        if (args.output !== "json") {
          const out = yield* Output;
          yield* out.log(formatPlayerSettings(player, args.output));
        }
        return player;
      }),
    json: (player) => player,
    errors: {},
  });

export const streamLibraryPlayerShowLeaf = toLeaf(
  streamLibraryPlayerShowCommand,
  {
    positionals: {
      library: positional.string("library", "Video library name or ID"),
    },
  },
);
