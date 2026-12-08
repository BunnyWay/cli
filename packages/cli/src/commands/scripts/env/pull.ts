import { pullEnvironment, pulledEnvFile } from "@bunny.net/scripting";
import { Effect, Option } from "effect";
import { boundConfig } from "@/commands/scripts/config-flag.ts";
import { scripts } from "@/commands/scripts/family.ts";
import { printablePath } from "@/commands/scripts/project-config.ts";
import { offerLink, selectScript } from "@/commands/scripts/select-script.ts";
import {
  type ScriptSelectorArgs,
  scriptSelectorBuilder,
} from "@/commands/scripts/selector-flags.ts";
import { gateUnlessForced } from "@/core/effect/confirm.ts";
import { Declined } from "@/core/effect/define-effect-command.ts";
import { Output } from "@/core/effect/output.ts";

const COMMAND = "pull [id]";
const DESCRIPTION = "Pull environment variables to a local .env file.";

const ARG_FORCE = "force";
const ARG_FORCE_ALIAS = "f";
const ARG_FORCE_DESCRIPTION = "Overwrite existing .env file without prompting";

interface PullArgs extends ScriptSelectorArgs {
  [ARG_FORCE]?: boolean;
}

/** The `.env` file as a sentence names it. For a run given its file, it is in that file's directory, whose name came from the person's argument: escaped where it holds a character that is not seen or that changes how a line reads. Found by the search, it is printed as it always was. */
const shownEnvFile = (path: string) =>
  Effect.map(boundConfig, (config) =>
    Option.isSome(config) ? printablePath(path) : path,
  );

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
 * # Pull for the project's script
 * bunny scripts env pull
 *
 * # Pull by script ID
 * bunny scripts env pull 12345
 *
 * # Overwrite without prompting
 * bunny scripts env pull --force
 * ```
 */
export const scriptsEnvPullCommand = scripts.staged<PullArgs>()({
  command: COMMAND,
  describe: DESCRIPTION,
  examples: [
    ["$0 scripts env pull", "Pull for the project's script"],
    ["$0 scripts env pull 12345", "Pull by script ID"],
    ["$0 scripts env pull --force", "Overwrite without prompting"],
  ],

  builder: (yargs) =>
    scriptSelectorBuilder(yargs).option(ARG_FORCE, {
      alias: ARG_FORCE_ALIAS,
      type: "boolean",
      default: false,
      describe: ARG_FORCE_DESCRIPTION,
    }),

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
          `File ${yield* shownEnvFile(file.path)} already exists. Overwrite?`,
        );
        if (!overwrite) return Declined;
      }
      return { selected, write: true };
    }),

  program: ({ selected, write }) =>
    Effect.map(
      write
        ? Effect.flatMap(
            pullEnvironment(selected.script.variables),
            // The path is carried to what is printed as a sentence names it.
            Effect.transposeMapOption(shownEnvFile),
          )
        : Effect.succeedNone,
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
});
