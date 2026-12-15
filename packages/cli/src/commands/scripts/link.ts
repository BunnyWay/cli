import { Progress } from "@bunny.net/effect-kit";
import {
  linkDirectory,
  ScriptRepository,
  scriptIdFrom,
} from "@bunny.net/scripting";
import { Data, Effect, Option } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import { requireLogin } from "@/core/effect/credential.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { toLeaf } from "@/root/native.ts";
import { InvalidScriptId, scripts } from "./define.ts";

const COMMAND = "link";
const DESCRIPTION = "Link the current directory to an Edge Script.";

const ARG_ID = "id";
const ARG_ID_DESCRIPTION = "Edge Script ID (skips interactive prompt)";

interface LinkArgs {
  [ARG_ID]?: number;
}

/** Under `--output json` nobody picks: the id must be given. */
class LinkNeedsId extends Data.TaggedError("LinkNeedsId") {}

/** The account holds no script to pick from. */
class NoScriptsToLink extends Data.TaggedError("NoScriptsToLink") {}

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
export const scriptsLinkLeaf = toLeaf(
  scripts.nativeFlow<LinkArgs>()({
    command: COMMAND,
    describe: DESCRIPTION,
    examples: [
      ["$0 scripts link", "Interactive selection"],
      ["$0 scripts link --id 12345", "Direct link by ID"],
    ],

    run: (args) =>
      Effect.gen(function* () {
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

        if (args.output === "json")
          return yield* Effect.fail(new LinkNeedsId());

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
      }),

    json: (linked) => linked,

    errors: {
      LinkNeedsId: {
        message: "A script ID is required under --output json.",
        hint: "Pass --id <id>; `bunny scripts list` shows them.",
      },
      NoScriptsToLink: { message: "No Edge Scripts found in your account." },
      PromptUnanswered: { message: "Link cancelled." },
    },
  }),
  { flags: { [ARG_ID]: flag.number(ARG_ID, ARG_ID_DESCRIPTION) } },
);
