import { Effect } from "effect";
import { scripts } from "@/commands/scripts/family.ts";
import { offerLink, selectScript } from "@/commands/scripts/select-script.ts";
import {
  type ScriptSelectorArgs,
  scriptIdOptionBuilder,
} from "@/commands/scripts/selector-flags.ts";
import {
  choosePush,
  pushDocument,
  pushErrors,
  pushExitCode,
  reportPush,
  runPush,
} from "./env-push.ts";

const COMMAND = "push [file]";
const DESCRIPTION = "Push a local .env file to an Edge Script.";

const ARG_FILE = "file";
const ARG_ALL = "all";
const ARG_SECRETS = "secrets";
const ARG_PLAIN = "plain";

interface PushArgs extends ScriptSelectorArgs {
  [ARG_FILE]?: string;
  [ARG_ALL]?: boolean;
  [ARG_SECRETS]?: string | string[];
  [ARG_PLAIN]?: string | string[];
}

/**
 * Push variables from a local `.env` file to an Edge Script.
 *
 * Interactively picks which variables to push and which of them are secrets,
 * defaulting the secret choice from the variable name. `--all` skips both
 * pickers; `--secrets` and `--plain` override the guess by name.
 *
 * @example
 * ```bash
 * # Pick what to push from the nearest .env
 * bunny scripts env push
 *
 * # Push everything in a specific file, no prompts
 * bunny scripts env push .env.production --all
 *
 * # Force the secret/plain split
 * bunny scripts env push --all --secrets BUNNY_STORAGE_PASSWORD --plain API_URL
 * ```
 */
export const scriptsEnvPushCommand = scripts.staged<PushArgs>()({
  command: COMMAND,
  describe: DESCRIPTION,
  examples: [
    ["$0 scripts env push", "Pick what to push from the nearest .env"],
    ["$0 scripts env push .env.production --all", "Push a whole file"],
    [
      "$0 scripts env push --all --secrets DB_TOKEN",
      "Push everything, storing DB_TOKEN encrypted",
    ],
  ],

  builder: (yargs) =>
    scriptIdOptionBuilder(
      yargs.positional(ARG_FILE, {
        type: "string",
        describe: "Path to the .env file (defaults to the nearest .env)",
      }),
    )
      .option(ARG_ALL, {
        type: "boolean",
        describe: "Push every variable in the file without prompting",
      })
      .option(ARG_SECRETS, {
        type: "string",
        describe:
          "Names to store as encrypted secrets (comma-separated or repeated)",
      })
      .option(ARG_PLAIN, {
        type: "string",
        describe:
          "Names to store as plain variables (comma-separated or repeated)",
      }),

  prepare: (args) =>
    Effect.gen(function* () {
      // The script first, then the file: a missing script is said before a missing file.
      const selected = yield* selectScript(args, "flag");
      const choice = yield* choosePush({
        file: args[ARG_FILE],
        all: args[ARG_ALL],
        secrets: args[ARG_SECRETS],
        plain: args[ARG_PLAIN],
        output: args.output,
      });
      return { selected, choice };
    }),

  program: ({ selected, choice }) => runPush(selected.script, choice),

  render: reportPush,

  json: pushDocument,

  exitCode: pushExitCode,

  after: (_, { selected }, args) => offerLink(selected, args.link),

  errors: {
    ...pushErrors,
    PromptUnanswered: { message: "A script is required." },
  },
});
