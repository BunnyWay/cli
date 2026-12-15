import { Effect } from "effect";
import {
  STREAM_MANIFEST,
  type StreamLibraryManifest,
} from "@/commands/stream/constants.ts";
import { canPrompt, refuse, stream } from "@/commands/stream/effect.ts";
import { flag } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { loadManifest, removeManifest } from "@/core/manifest.ts";
import { toLeaf } from "@/root/native.ts";

interface UnlinkArgs {
  force?: boolean;
}

type UnlinkResult =
  | { unlinked: false; reason: "no-manifest" }
  | { unlinked: true; id: number }
  | null;

export const streamLibraryUnlinkCommand = stream.nativeFlow<UnlinkArgs>()({
  command: "unlink",
  describe: `Remove .bunny/${STREAM_MANIFEST}, unlinking this directory from its video library.`,
  examples: [
    ["$0 stream libraries unlink", "Unlink after confirmation"],
    ["$0 stream libraries unlink --force", "Skip the confirmation prompt"],
  ],
  run: ({ force, output }) =>
    Effect.gen(function* () {
      const out = yield* Output;
      const existing = loadManifest<StreamLibraryManifest>(STREAM_MANIFEST);

      if (!existing.id) {
        if (output !== "json")
          yield* out.log(
            `Nothing to unlink: no .bunny/${STREAM_MANIFEST} in this tree.`,
          );
        return { unlinked: false, reason: "no-manifest" } as UnlinkResult;
      }

      if (!force) {
        // Non-interactive (json output or no TTY) can't answer the prompt; require --force instead of silently no-op.
        if (!(yield* canPrompt(output))) {
          return yield* refuse(
            "Unlinking requires confirmation.",
            "Re-run with --force to unlink non-interactively.",
          );
        }
        const prompt = yield* Prompt;
        const confirmed = yield* prompt.gate({
          message: `Unlink from ${existing.name ?? existing.id}?`,
        });
        if (!confirmed) {
          yield* out.log("Unlink cancelled.");
          return null as UnlinkResult;
        }
      }

      removeManifest(STREAM_MANIFEST);
      if (output !== "json") yield* out.success("Unlinked.");
      return { unlinked: true, id: existing.id } as UnlinkResult;
    }),
  json: (result: UnlinkResult) => result,
  jsonStyle: "compact",
  errors: {},
});

export const streamLibraryUnlinkLeaf = toLeaf(streamLibraryUnlinkCommand, {
  flags: {
    force: flag.boolean("force", "Skip the confirmation prompt", {
      alias: "f",
    }),
  },
});
