import { Effect } from "effect";
import {
  canPrompt,
  fromLegacy,
  orRefuse,
  refuse,
  stream,
} from "@/commands/stream/effect.ts";
import { positional } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { type NativeLeaf, toLeaf } from "@/root/native.ts";
import type { ToolContext } from "@/tools/index.ts";
import {
  type PlayerChanges,
  streamPlayerGet,
  streamPlayerUpdate,
} from "@/tools/stream/index.ts";
import { resolveLibraryRef } from "../library-ref.ts";
import { runTool, toolContextFor } from "../tool-run.ts";
import {
  PLAYER_FLAGS,
  type PlayerFlags,
  playerChangesFromFlags,
  playerFlagsFrom,
  rewriteControlsArgs,
} from "./flags.ts";
import { formatPlayerSettings } from "./render.ts";

const FLAG_HINT =
  "Pass at least one of --language, --font, --color, --caption-color, --caption-background, --caption-size, --controls/--no-controls, --speeds, --custom-html, --heatmap, --remember-position, --compact-controls, --legacy-player, --player-version, --captions-in-playlist.";

/** Prefilled editor for the settings most worth prompting for; unchanged answers are dropped. */
const promptPlayerChanges = (ctx: ToolContext, library: number) =>
  Effect.gen(function* () {
    const current = yield* runTool(
      "Fetching player settings...",
      streamPlayerGet,
      ctx,
      { library },
    );
    const prompt = yield* Prompt;
    const cancelled = orRefuse("Update cancelled.");
    const color = yield* prompt
      .text({
        message: "Primary colour (hex):",
        initial: current.color ?? "#FF7755",
      })
      .pipe(cancelled);
    const language = yield* prompt
      .text({
        message: "UI language (ISO 639-1):",
        initial: current.language ?? "en",
      })
      .pipe(cancelled);
    const toggle = (message: string, initial: boolean) =>
      prompt.confirm({ message, initial }).pipe(cancelled);
    const answers = {
      heatmap: yield* toggle("Show the watch-time heatmap?", current.heatmap),
      rememberPosition: yield* toggle(
        "Resume where the viewer left off?",
        current.rememberPosition,
      ),
      compactControls: yield* toggle(
        "Compact controls?",
        current.compactControls,
      ),
    };

    const changes: PlayerChanges = {};
    if (color && color !== current.color) changes.color = color;
    if (language && language !== current.language) changes.language = language;
    for (const key of [
      "heatmap",
      "rememberPosition",
      "compactControls",
    ] as const) {
      if (answers[key] !== current[key]) changes[key] = answers[key];
    }
    return changes;
  });

interface PlayerUpdateArgs extends Omit<PlayerFlags, "controls"> {
  library?: string;
  controls?: string;
  noControls?: boolean;
}

export const streamLibraryPlayerUpdateCommand =
  stream.nativeFlow<PlayerUpdateArgs>()({
    command: "update [library]",
    describe: "Update a video library's player settings.",
    examples: [
      [
        '$0 stream libraries player update my-library --color "#FF7755" --heatmap',
        "Brand the player and show the heatmap",
      ],
      [
        "$0 stream libraries player update my-library --speeds 0.5,1.0,1.15,2.0",
        "Set playback speeds, including a custom one",
      ],
      [
        "$0 stream libraries player update my-library --no-controls",
        "Turn every player control off",
      ],
      ["$0 stream libraries player update my-library", "Edit interactively"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const fromFlags = yield* fromLegacy(() =>
          playerChangesFromFlags(playerFlagsFrom(args)),
        );
        const hasFlags = Object.keys(fromFlags).length > 0;
        if (!hasFlags && !(yield* canPrompt(args.output))) {
          return yield* refuse("No changes requested.", FLAG_HINT);
        }

        const ctx = yield* toolContextFor(args);
        const lib = yield* resolveLibraryRef(ctx, args.library, {
          output: args.output,
          offerLink: true,
        });
        const changes = hasFlags
          ? fromFlags
          : yield* promptPlayerChanges(ctx, lib.id);
        if (Object.keys(changes).length === 0) {
          return yield* refuse("No changes requested.", FLAG_HINT);
        }
        const player = yield* runTool(
          "Updating player settings...",
          streamPlayerUpdate,
          ctx,
          { library: lib.id, changes },
        );
        if (args.output !== "json") {
          const out = yield* Output;
          yield* out.success(
            `Updated player settings for video library ${player.library}.`,
          );
          yield* out.log(formatPlayerSettings(player, args.output));
        }
        return player;
      }),
    json: (player) => player,
    errors: {},
  });

const leaf = toLeaf(streamLibraryPlayerUpdateCommand, {
  positionals: {
    library: positional.string("library", "Video library name or ID"),
  },
  flags: PLAYER_FLAGS,
});

export const streamLibraryPlayerUpdateLeaf: NativeLeaf = {
  ...leaf,
  run: (path, args, globals) =>
    leaf.run(path, rewriteControlsArgs(args), globals),
};
