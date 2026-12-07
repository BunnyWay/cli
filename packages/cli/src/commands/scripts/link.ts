import { Progress } from "@bunny.net/effect-kit";
import {
  linkDirectory,
  ScriptRepository,
  scriptIdFrom,
} from "@bunny.net/scripting";
import { Data, Effect, Option } from "effect";
import { requireLogin } from "@/core/effect/credential.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import type { GlobalArgs } from "@/core/types.ts";
import { InvalidScriptId, scripts } from "./family.ts";
import { readScriptsProject } from "./project-config.ts";
import { ScriptsProjectConfigured } from "./project-script.ts";

const COMMAND = "link";
const DESCRIPTION =
  "Link the current directory to an Edge Script. Refused in a project whose bunny.jsonc has a scripts section: set scripts.id there.";

const ARG_ID = "id";
const ARG_ID_DESCRIPTION = "Edge Script ID (skips interactive prompt)";

export interface LinkArgs {
  [ARG_ID]?: number;
}

/** Under `--output json` nobody picks: the id must be given. */
class LinkNeedsId extends Data.TaggedError("LinkNeedsId") {}

/** The account holds no script to pick from. */
class NoScriptsToLink extends Data.TaggedError("NoScriptsToLink") {}

/** `scripts link`, as a program over the family's services: what the command runs, and what its test runs on in-memory ones. */
export const runLink = (args: LinkArgs & Pick<GlobalArgs, "output">) =>
  Effect.gen(function* () {
    // Before the login, and before anything is fetched: in a project with a scripts section the script is the section's, and a link would be read by nothing.
    // With `--id`, a `bunny.jsonc` that cannot be read as one is passed over and the directory is linked, as it was before the family read the file (owner, 2026-12-03). With nothing typed it is the command's failure, as for every command.
    const configuration =
      args[ARG_ID] === undefined
        ? yield* readScriptsProject
        : yield* readScriptsProject.pipe(
            Effect.catchTags({
              ScriptsConfigInvalid: () => Effect.succeed(Option.none()),
              ProjectFileUnavailable: () => Effect.succeed(Option.none()),
            }),
          );
    if (Option.isSome(configuration)) {
      return yield* Effect.fail(
        new ScriptsProjectConfigured({
          path: configuration.value.path,
          id: configuration.value.id,
        }),
      );
    }
    yield* requireLogin;
    const repository = yield* ScriptRepository;
    const output = yield* Output;
    const given = args[ARG_ID];
    const linked = (script: { id: number; name: string }) =>
      Effect.as(
        args.output === "json"
          ? Effect.void
          : output.success(`Linked to ${script.name} (${script.id}).`),
        { id: script.id, name: script.name },
      );

    if (given !== undefined) {
      const id = yield* Option.match(scriptIdFrom(given), {
        onSome: Effect.succeed,
        onNone: () => Effect.fail(new InvalidScriptId({ given })),
      });
      const script = yield* Progress.step("Fetching Edge Script...")(
        repository.get(id),
      );
      yield* linkDirectory(script);
      return yield* linked(script);
    }

    if (args.output === "json") return yield* Effect.fail(new LinkNeedsId());

    // This command's own picker, not the one the other commands share: its question is its own, and the script listed is linked as listed, with no second read.
    const listed = yield* Progress.step("Fetching Edge Scripts...")(
      repository.list,
    );
    if (listed.length === 0) {
      return yield* Effect.fail(new NoScriptsToLink());
    }
    yield* output.info(`Found ${listed.length} Edge Scripts.`);
    yield* output.log();
    const prompt = yield* Prompt;
    const selected = yield* prompt.select({
      message: "Select script to link:",
      choices: listed.map((script) => ({
        title: `${script.name} (${script.id})`,
        value: script,
      })),
    });
    yield* linkDirectory(selected);
    return yield* linked(selected);
  });

/**
 * Link the current directory to an Edge Script.
 *
 * Saves the script ID and metadata into a local `.bunny/script.json`
 * manifest so subsequent commands (e.g. `scripts show`) can resolve
 * the script automatically.
 *
 * When `--id` is provided the script is fetched and linked immediately;
 * otherwise an interactive prompt lists all available scripts. Under
 * `--output json` nobody is asked, so `--id` is required.
 *
 * In a project whose `bunny.jsonc` has a `scripts` section the command
 * refuses, before the login: the script is the section's `id`, and
 * nothing reads a link there once it is set.
 *
 * @example
 * ```bash
 * # Interactive selection
 * bunny scripts link
 *
 * # Direct link by ID
 * bunny scripts link --id 12345
 *
 * # JSON output
 * bunny scripts link --id 12345 --output json
 * ```
 */
export const scriptsLinkCommand = scripts.flow<LinkArgs>()({
  command: COMMAND,
  describe: DESCRIPTION,
  examples: [
    ["$0 scripts link", "Interactive selection"],
    ["$0 scripts link --id 12345", "Direct link by ID"],
  ],

  builder: (yargs) =>
    yargs.option(ARG_ID, {
      type: "number",
      describe: ARG_ID_DESCRIPTION,
    }),

  run: runLink,

  json: (linked) => linked,

  errors: {
    LinkNeedsId: {
      message: "A script ID is required under --output json.",
      hint: "Pass --id <id>; `bunny scripts list` shows them.",
    },
    NoScriptsToLink: { message: "No Edge Scripts found in your account." },
    PromptUnanswered: { message: "Link cancelled." },
  },
});
