import { pullEnvironment, pulledEnvFile } from "@bunny.net/scripting";
import { Effect, Option } from "effect";
import { scripts } from "@/commands/scripts/define.ts";
import { offerLink, selectScript } from "@/commands/scripts/select-script.ts";
import {
  LINK_FLAG,
  type ScriptSelectorArgs,
  SELECTOR_POSITIONALS,
} from "@/commands/scripts/selector-flags.ts";
import { flag } from "@/core/cli-spec/spec.ts";
import { gateUnlessForced } from "@/core/effect/confirm.ts";
import { Declined } from "@/core/effect/define-effect-command.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";

const COMMAND = "pull [id]";
const DESCRIPTION = "Pull environment variables to a local .env file.";

const ARG_FORCE = "force";
const ARG_FORCE_ALIAS = "f";
const ARG_FORCE_DESCRIPTION = "Overwrite existing .env file without prompting";

interface PullArgs extends ScriptSelectorArgs {
  [ARG_FORCE]?: boolean;
}

const SECRETS_WARNING =
  "Secrets are not included — their values cannot be read from the API.";

/**
 * Pull environment variables from an Edge Script to a local `.bunny/.env` file.
 *
 * Writes each variable as a `NAME=VALUE` line. Secrets are not included
 * because their values cannot be read back from the API.
 *
 * @example
 * ```bash
 * # Pull for linked script
 * bunny scripts env pull
 *
 * # Pull by script ID
 * bunny scripts env pull 12345
 *
 * # Overwrite without prompting
 * bunny scripts env pull --force
 * ```
 */
export const scriptsEnvPullLeaf = toLeaf(
  scripts.native<PullArgs>()({
    command: COMMAND,
    describe: DESCRIPTION,
    examples: [
      ["$0 scripts env pull", "Pull for linked script"],
      ["$0 scripts env pull 12345", "Pull by script ID"],
      ["$0 scripts env pull --force", "Overwrite without prompting"],
    ],

    prepare: (args) =>
      Effect.gen(function* () {
        const selected = yield* selectScript(args);
        const { variables } = selected.script;
        // Under JSON the variables are printed and nothing is written; with none there is nothing to write.
        if (args.output === "json" || variables.length === 0) {
          return { selected, write: false };
        }
        const file = yield* pulledEnvFile;
        if (file.exists) {
          const overwrite = yield* gateUnlessForced(
            args[ARG_FORCE],
            `File ${file.path} already exists. Overwrite?`,
          );
          if (!overwrite) return Declined;
        }
        return { selected, write: true };
      }),

    program: ({ selected, write }) =>
      Effect.map(
        write ? pullEnvironment(selected.script.variables) : Effect.succeedNone,
        (written) => ({ variables: selected.script.variables, written }),
      ),

    render: ({ variables, written }) =>
      Effect.gen(function* () {
        const output = yield* Output;
        yield* Option.match(written, {
          onNone: () => output.info("No environment variables found."),
          onSome: (path) =>
            output.success(`Wrote ${variables.length} variable(s) to ${path}`),
        });
        yield* output.warn(SECRETS_WARNING);
      }),

    json: ({ variables }) =>
      variables.map((variable) => ({
        name: variable.name,
        value: Option.getOrElse(variable.defaultValue, () => ""),
      })),

    after: (_, { selected }, args) => offerLink(selected, args.link),

    errors: {
      PromptUnanswered: (failure) =>
        failure.operation === "select"
          ? { message: "A script is required." }
          : {
              message:
                "Confirmation required, but stdin is not an interactive terminal.",
              hint: "Re-run with --force to skip the confirmation.",
            },
    },
  }),
  {
    positionals: SELECTOR_POSITIONALS,
    flags: {
      ...LINK_FLAG,
      [ARG_FORCE]: {
        ...flag.boolean(ARG_FORCE, ARG_FORCE_DESCRIPTION, {
          alias: ARG_FORCE_ALIAS,
        }),
        default: false,
      },
    },
  },
);
