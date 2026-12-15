import { Effect } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import { requireConfirmable } from "@/core/effect/confirm.ts";
import { Declined } from "@/core/effect/define-effect-command.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { removeManifest } from "@/core/manifest.ts";
import { toLeaf } from "@/root/native.ts";
import { storage } from "./commands.ts";
import { STORAGE_MANIFEST } from "./constants.ts";
import { linkedZone } from "./zones.ts";

interface UnlinkArgs {
  force?: boolean;
}

type Unlinked =
  | { readonly unlinked: false }
  | { readonly unlinked: true; readonly id: number };

/** `bunny storage unlink`: removes `.bunny/storage.json` after a confirmation `--force` answers. */
export const storageUnlinkLeaf = toLeaf(
  storage.native<UnlinkArgs>()({
    command: "unlink",
    describe: `Remove .bunny/${STORAGE_MANIFEST}, unlinking this directory from its storage zone.`,
    examples: [
      ["$0 storage unlink", "Unlink after confirmation"],
      ["$0 storage unlink --force", "Skip the confirmation prompt"],
    ],
    prepare: (args) =>
      Effect.gen(function* () {
        const existing = yield* linkedZone;
        if (!existing.id) return { id: undefined };
        yield* requireConfirmable(args, {
          message: "Unlinking requires confirmation.",
          hint: "Re-run with --force to unlink non-interactively.",
        });
        if (!args.force) {
          const prompt = yield* Prompt;
          const confirmed = yield* prompt.gate({
            message: `Unlink from ${existing.name ?? existing.id}?`,
          });
          if (!confirmed) return Declined;
        }
        return { id: existing.id };
      }),
    program: ({ id }): Effect.Effect<Unlinked> =>
      id === undefined
        ? Effect.succeed({ unlinked: false })
        : Effect.sync(() => {
            removeManifest(STORAGE_MANIFEST);
            return { unlinked: true, id };
          }),
    render: (result) =>
      Effect.flatMap(Output, (output) =>
        result.unlinked
          ? output.success("Unlinked.")
          : output.log(
              `Nothing to unlink: no .bunny/${STORAGE_MANIFEST} in this tree.`,
            ),
      ),
    json: (result) =>
      result.unlinked
        ? { unlinked: true, id: result.id }
        : { unlinked: false, reason: "no-manifest" },
    jsonStyle: "compact",
    errors: {},
  }),
  {
    flags: {
      force: flag.boolean("force", "Skip the confirmation prompt", {
        alias: "f",
      }),
    },
  },
);
