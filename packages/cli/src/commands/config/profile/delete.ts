import { Effect } from "effect";
import {
  authCommands,
  CANCELLED,
  cancelled,
  exitUnlessDone,
} from "@/commands/auth/shared.ts";
import { deleteProfile, requireProfile } from "@/config/index.ts";
import { flag, positional, type Spec } from "@/core/cli-spec/spec.ts";
import { gateUnlessForced, requireConfirmable } from "@/core/effect/confirm.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";

export const profileDeleteLeaf = toLeaf(
  authCommands.nativeFlow<{ name: string; force?: boolean }>()({
    command: "delete <name>",
    aliases: ["rm"],
    describe: "Delete a configuration profile.",
    examples: [
      ["$0 config profile delete staging", "Delete after confirmation"],
      ["$0 config profile delete staging --force", "Skip the confirmation"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const { name, force } = args;
        yield* fromLegacy(() => requireProfile(name));
        yield* requireConfirmable(args, {
          message: `Deleting profile "${name}" requires confirmation.`,
          hint: "Re-run with --force to delete without a prompt.",
        });
        if (
          !(yield* gateUnlessForced(
            force,
            `Delete profile "${name}" and its stored API key?`,
          ))
        )
          return yield* cancelled("Cancelled.");
        deleteProfile(name);
        if (args.output !== "json")
          yield* (yield* Output).success(`Profile "${name}" deleted.`);
        return { profile: name, deleted: true };
      }),
    json: (result) => (result === CANCELLED ? { cancelled: true } : result),
    jsonStyle: "compact",
    exitCode: exitUnlessDone,
    errors: {},
  }),
  {
    positionals: {
      name: {
        ...positional.string("name", "Profile name"),
        required: true,
      } as Spec<string>,
    },
    flags: { force: flag.boolean("force", "Skip confirmation") },
  },
);
