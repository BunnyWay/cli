import { Effect } from "effect";
import { confirmUnlessForced, stream } from "@/commands/stream/effect.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { requireConfirmable } from "@/core/effect/confirm.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { PLAYER_DEFAULTS, streamPlayerUpdate } from "@/tools/stream/index.ts";
import { resolveLibraryRef } from "../library-ref.ts";
import { runTool, toolContextFor } from "../tool-run.ts";

interface PlayerResetArgs {
  library?: string;
  force?: boolean;
}

const REFUSAL = {
  message: "Resetting the player needs confirmation.",
  hint: "Pass --force to reset without a prompt.",
};

export const streamLibraryPlayerResetCommand =
  stream.nativeFlow<PlayerResetArgs>()({
    command: "reset [library]",
    describe:
      "Reset a video library's player to the dashboard defaults (language, font, colours, captions, controls, speeds).",
    examples: [
      ["$0 stream libraries player reset my-library", "Reset after confirming"],
      [
        "$0 stream libraries player reset my-library --force",
        "Reset without asking",
      ],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const { library, output, force } = args;
        yield* requireConfirmable({ force, output }, REFUSAL);
        const ctx = yield* toolContextFor(args);
        const lib = yield* resolveLibraryRef(ctx, library, { output, force });
        const out = yield* Output;
        const approved = yield* confirmUnlessForced(
          { force, output },
          REFUSAL,
          `Reset the player for ${lib.name} to the default language, font, colours, captions, controls and speeds?`,
        );
        if (!approved) {
          yield* out.log("Cancelled.");
          return null;
        }
        const player = yield* runTool(
          "Resetting player settings...",
          streamPlayerUpdate,
          ctx,
          {
            library: lib.id,
            changes: {
              ...PLAYER_DEFAULTS,
              controls: [...PLAYER_DEFAULTS.controls],
            },
          },
        );
        if (output !== "json") {
          yield* out.success(
            `Reset the player for video library ${player.library} to the defaults.`,
          );
          yield* out.dim(
            "Heatmap, resumable position, compact controls, captions in playlist, custom HTML and player version were left as they are.",
          );
        }
        return player;
      }),
    json: (player) => player,
    errors: {},
  });

export const streamLibraryPlayerResetLeaf = toLeaf(
  streamLibraryPlayerResetCommand,
  {
    positionals: {
      library: positional.string("library", "Video library name or ID"),
    },
    flags: {
      force: flag.boolean("force", "Skip the confirmation prompt", {
        alias: "f",
      }),
    },
  },
);
