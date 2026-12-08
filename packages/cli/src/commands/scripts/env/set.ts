import {
  type EntryToSet,
  envName,
  looksSecret,
  type PushOutcome,
} from "@bunny.net/scripting";
import { Data, Effect, type Option, Redacted } from "effect";
import { boundConfig, rerun } from "@/commands/scripts/config-flag.ts";
import { scripts } from "@/commands/scripts/family.ts";
import { offerLink, selectScript } from "@/commands/scripts/select-script.ts";
import {
  type ScriptSelectorArgs,
  scriptIdOptionBuilder,
} from "@/commands/scripts/selector-flags.ts";
import { requireLogin } from "@/core/effect/credential.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import type { GlobalArgs } from "@/core/types.ts";
import {
  choosePush,
  pushDocument,
  pushErrors,
  pushExitCode,
  reportPush,
  runPush,
  runSet,
} from "./env-push.ts";

const COMMAND = "set [name] [value]";
const DESCRIPTION = "Set an environment variable or secret for an Edge Script.";

const ARG_NAME = "name";
const ARG_NAME_DESCRIPTION = "Variable name (will be uppercased)";
const ARG_VALUE = "value";
const ARG_VALUE_DESCRIPTION = "Variable value";
const ARG_SECRET = "secret";
const ARG_SECRET_DESCRIPTION = "Store as an encrypted secret";
const ARG_FROM_FILE = "from-file";
const ARG_FROM_FILE_DESCRIPTION =
  "Push a .env file to the script, as `scripts env push` does";

export interface SetArgs extends ScriptSelectorArgs {
  [ARG_NAME]?: string;
  [ARG_VALUE]?: string;
  [ARG_SECRET]?: boolean;
  [ARG_FROM_FILE]?: string;
}

/** Under `--output json` nobody is asked: the name and the value must be given. */
class SetNeedsName extends Data.TaggedError("SetNeedsName")<{
  /** The file given to `--config`, from the working directory: the remedy passes it on. */
  readonly config: Option.Option<string>;
}> {}
class SetNeedsValue extends Data.TaggedError("SetNeedsValue")<{
  /** The file given to `--config`, from the working directory: the remedy passes it on. */
  readonly config: Option.Option<string>;
}> {}

/** The prompt for the name, or for the value, ended without an answer. */
class NameRequired extends Data.TaggedError("NameRequired") {}
class ValueRequired extends Data.TaggedError("ValueRequired") {}

/** `--from-file` was given with what applies to one variable only. */
class FromFileTakesNoName extends Data.TaggedError("FromFileTakesNoName")<{
  readonly file: string;
  /** The file given to `--config`, from the working directory: the remedy passes it on. */
  readonly config: Option.Option<string>;
}> {}
class FromFileTakesNoSecret extends Data.TaggedError("FromFileTakesNoSecret")<{
  readonly file: string;
  /** The file given to `--config`, from the working directory: the remedy passes it on. */
  readonly config: Option.Option<string>;
}> {}

/** What the command did: set one name, or pushed a file. */
type SetResult =
  | { readonly _tag: "Set"; readonly name: string; readonly secret: boolean }
  | {
      readonly _tag: "Pushed";
      readonly outcomes: ReadonlyArray<PushOutcome>;
    };

/** What `env set` does, as a program over the family's services: what the command runs, and what its test runs on in-memory ones. */
export const runEnvSet = (args: SetArgs & GlobalArgs) =>
  Effect.map(runSetFlow(args), (result): SetResult => result);

const runSetFlow = (args: SetArgs & GlobalArgs) =>
  Effect.gen(function* () {
    const output = yield* Output;
    const prompt = yield* Prompt;
    const json = args.output === "json";
    const fromFile = args[ARG_FROM_FILE];
    const givenName = args[ARG_NAME];
    const givenValue = args[ARG_VALUE];
    const givenSecret = args[ARG_SECRET];

    if (json && fromFile === undefined) {
      // Nobody is asked under JSON: said after the login check and before any request.
      yield* requireLogin;
      if (!givenName) {
        return yield* Effect.fail(
          new SetNeedsName({ config: yield* boundConfig }),
        );
      }
      if (givenValue === undefined) {
        return yield* Effect.fail(
          new SetNeedsValue({ config: yield* boundConfig }),
        );
      }
    }

    const selected = yield* selectScript(args, "flag");

    if (fromFile !== undefined) {
      if (givenName) {
        return yield* Effect.fail(
          new FromFileTakesNoName({
            file: fromFile,
            config: yield* boundConfig,
          }),
        );
      }
      if (givenSecret !== undefined) {
        return yield* Effect.fail(
          new FromFileTakesNoSecret({
            file: fromFile,
            config: yield* boundConfig,
          }),
        );
      }
      const choice = yield* choosePush({
        // An empty path means the nearest file, as with no path at all.
        ...(fromFile === "" ? {} : { file: fromFile }),
        output: args.output,
      });
      const outcomes = yield* runPush(selected.script, choice);
      if (!json) {
        yield* reportPush(outcomes, yield* boundConfig);
        yield* offerLink(selected, args.link);
      }
      return { _tag: "Pushed", outcomes } satisfies SetResult;
    }

    const typedName =
      givenName ||
      (yield* prompt
        .text({ message: "Variable name:" })
        .pipe(Effect.mapError(() => new NameRequired())));
    if (!typedName) return yield* Effect.fail(new NameRequired());

    // A value given without --secret is a plain variable, whatever the name looks like. Asked only when
    // the value is asked too, and a cancelled question means no.
    const secret =
      givenSecret ??
      (givenValue === undefined
        ? yield* prompt
            .confirm({
              message: "Is this a secret?",
              initial: looksSecret(typedName),
            })
            .pipe(Effect.orElseSucceed(() => false))
        : false);

    const name = envName(typedName);
    const missing = () => new ValueRequired();
    const entry: EntryToSet = secret
      ? {
          secret,
          name,
          value:
            givenValue === undefined
              ? yield* prompt
                  .password({ message: "Secret value:" })
                  .pipe(Effect.mapError(missing))
              : Redacted.make(givenValue),
        }
      : {
          secret,
          name,
          value:
            givenValue ??
            (yield* prompt
              .text({ message: "Variable value:" })
              .pipe(Effect.mapError(missing))),
        };

    // The script was read once, when it was selected: only its secrets are fetched here.
    yield* runSet(selected.script, entry);

    if (!json) {
      yield* output.success(
        entry.secret
          ? `Secret "${name}" set successfully.`
          : `Variable "${name}" set to "${entry.value}".`,
      );
      yield* offerLink(selected, args.link);
    }
    return { _tag: "Set", name, secret } satisfies SetResult;
  });

/** How a missing name or value under JSON reads: each remedy runs `env set`, with `--config` when the run was given a file. */
export const needsErrors = {
  SetNeedsName: (failure: SetNeedsName) => ({
    message: "A variable name is required under --output json.",
    hint: `Pass the name and the value: \`${rerun("env set <name> <value>", failure.config)}\`.`,
  }),
  SetNeedsValue: (failure: SetNeedsValue) => ({
    message: "A variable value is required under --output json.",
    hint: `Pass the value: \`${rerun("env set <name> <value>", failure.config)}\`.`,
  }),
};

/** How `--from-file` with a name or with `--secret` reads: each remedy runs `env push`, with `--config` when the run was given a file. */
export const fromFileErrors = {
  FromFileTakesNoName: (failure: FromFileTakesNoName) => ({
    message:
      "--from-file sets every variable in the file, so it takes no name.",
    hint: `Drop the name, or run \`${rerun(`env push ${failure.file}`, failure.config)}\`.`,
  }),
  FromFileTakesNoSecret: (failure: FromFileTakesNoSecret) => ({
    message: "--secret applies to one variable, not a whole file.",
    hint: `Name the encrypted ones with \`${rerun(`env push ${failure.file || ".env"} --secrets DB_TOKEN,API_KEY`, failure.config)}\`.`,
  }),
};

/**
 * Set an environment variable or secret for an Edge Script.
 *
 * Prompts for a missing name, value and kind, except under `--output json`,
 * where the name and the value are required.
 * Secret values are masked during input. The name is automatically
 * uppercased. Errors if a variable/secret with the same name exists
 * as the opposite type.
 *
 * @example
 * ```bash
 * # Set a plain variable
 * bunny scripts env set MY_VAR "hello world"
 *
 * # Set a secret
 * bunny scripts env set API_KEY "sk-..." --secret
 *
 * # Interactive mode
 * bunny scripts env set
 *
 * # Specify script ID
 * bunny scripts env set MY_VAR "value" --id 12345
 * ```
 */
export const scriptsEnvSetCommand = scripts.flow<SetArgs>()({
  command: COMMAND,
  describe: DESCRIPTION,
  examples: [
    ['$0 scripts env set MY_VAR "hello"', "Set a plain variable"],
    ['$0 scripts env set API_KEY "sk-…" --secret', "Set a secret"],
    [
      "$0 scripts env set --from-file .env",
      "Push a .env file, as `scripts env push` does",
    ],
    ["$0 scripts env set", "Interactive mode"],
  ],

  builder: (yargs) =>
    scriptIdOptionBuilder(
      yargs
        .positional(ARG_NAME, {
          type: "string",
          describe: ARG_NAME_DESCRIPTION,
        })
        .positional(ARG_VALUE, {
          type: "string",
          describe: ARG_VALUE_DESCRIPTION,
        }),
    )
      .option(ARG_SECRET, {
        type: "boolean",
        describe: ARG_SECRET_DESCRIPTION,
      })
      .option(ARG_FROM_FILE, {
        type: "string",
        describe: ARG_FROM_FILE_DESCRIPTION,
      }),

  run: runEnvSet,

  json: (result) =>
    result._tag === "Pushed"
      ? pushDocument(result.outcomes)
      : { name: result.name, secret: result.secret },

  exitCode: (result) =>
    result._tag === "Pushed" ? pushExitCode(result.outcomes) : 0,

  errors: {
    ...pushErrors,
    ...needsErrors,
    NameRequired: { message: "Variable name is required." },
    ValueRequired: { message: "Variable value is required." },
    ...fromFileErrors,
    EnvNameConflict: (failure) => ({
      message:
        failure.heldAs === "Variable"
          ? `A variable named "${failure.name}" already exists. Remove it first to set it as a secret.`
          : `A secret named "${failure.name}" already exists. Remove it first to set it as a variable.`,
    }),
    PromptUnanswered: { message: "A script is required." },
  },
});
