import { Progress } from "@bunny.net/effect-kit";
import {
  deleteScript,
  resolveScript,
  ScriptRepository,
  scriptIdFrom,
} from "@bunny.net/scripting";
import { Effect, Option } from "effect";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { requireConfirmable } from "@/core/effect/confirm.ts";
import { requireLogin } from "@/core/effect/credential.ts";
import { Declined } from "@/core/effect/define-effect-command.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { toLeaf } from "@/root/native.ts";
import { InvalidScriptId, scripts } from "./define.ts";

const COMMAND = "delete [id]";
const DESCRIPTION = "Delete an Edge Script.";

const ARG_ID = "id";
const ARG_FORCE = "force";

interface DeleteArgs {
  [ARG_ID]?: number;
  [ARG_FORCE]?: boolean;
}

/**
 * Permanently delete an Edge Script.
 *
 * This is a destructive, irreversible operation. The script and all its
 * deployments, environment variables, and secrets will be permanently removed.
 *
 * Requires two confirmations unless `--force` is passed:
 * 1. A yes/no confirmation prompt
 * 2. Typing the script name to verify
 *
 * Under `--output json` nobody is asked, so `--force` is required.
 *
 * @example
 * ```bash
 * # Interactive — double confirmation
 * bunny scripts delete 12345
 *
 * # Delete linked script
 * bunny scripts delete
 *
 * # Skip confirmation prompts
 * bunny scripts delete 12345 --force
 *
 * # JSON output for scripting
 * bunny scripts delete 12345 --force --output json
 * ```
 */
export const scriptsDeleteLeaf = toLeaf(
  scripts.native<DeleteArgs>()({
    command: COMMAND,
    aliases: ["rm"],
    describe: DESCRIPTION,
    examples: [
      ["$0 scripts delete 12345", "Interactive — double confirmation"],
      ["$0 scripts delete", "Delete linked script"],
      ["$0 scripts delete 12345 --force", "Skip confirmation"],
    ],

    prepare: (args) =>
      Effect.gen(function* () {
        // The id is settled before the login is looked at, as it always was: a missing id is reported to someone logged out too.
        const given = args[ARG_ID];
        const asked =
          given === undefined
            ? Option.none()
            : Option.some(
                yield* Option.match(scriptIdFrom(given), {
                  onSome: Effect.succeed,
                  onNone: () => Effect.fail(new InvalidScriptId({ given })),
                }),
              );
        const id = yield* resolveScript(asked);
        yield* requireLogin;
        const repository = yield* ScriptRepository;
        const script = yield* Progress.step("Fetching Edge Script...")(
          repository.get(id),
        );
        yield* requireConfirmable(args, {
          message: `Deleting "${script.name}" needs a confirmation prompt.`,
          hint: "Re-run with --force to delete non-interactively.",
        });
        if (!args[ARG_FORCE]) {
          const prompt = yield* Prompt;
          const sure =
            (yield* prompt.gate({
              message: `Delete Edge Script "${script.name}" (${script.id})? This cannot be undone.`,
            })) && (yield* prompt.typedGate(script.name));
          if (!sure) return Declined;
        }
        return script;
      }),

    program: (script) =>
      Effect.as(
        Progress.step("Deleting Edge Script...")(deleteScript(script.id)),
        script,
      ),

    render: (script) =>
      Effect.flatMap(Output, (output) =>
        output.success(`Edge Script "${script.name}" (${script.id}) deleted.`),
      ),

    json: (script) => ({ id: script.id, deleted: true }),

    errors: {
      ConfirmationNeedsForce: (failure) => ({
        message: failure.message,
        hint: failure.hint,
      }),
      PromptUnanswered: {
        message:
          "Confirmation required, but stdin is not an interactive terminal.",
        hint: "Re-run with --force to skip the confirmation.",
      },
    },
  }),
  {
    positionals: {
      [ARG_ID]: positional.number(
        ARG_ID,
        "Edge Script ID (uses linked script if omitted)",
      ),
    },
    flags: {
      [ARG_FORCE]: {
        ...flag.boolean(ARG_FORCE, "Skip confirmation prompts", { alias: "f" }),
        default: false,
      },
    },
  },
);
