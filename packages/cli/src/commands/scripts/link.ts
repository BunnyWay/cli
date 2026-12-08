import { Progress } from "@bunny.net/effect-kit";
import {
  recordExistingHere,
  ScriptRepository,
  type ScriptSummary,
  scriptIdFrom,
} from "@bunny.net/scripting";
import { Data, Effect, Option } from "effect";
import { requireLogin } from "@/core/effect/credential.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import type { GlobalArgs } from "@/core/types.ts";
import { boundConfig } from "./config-flag.ts";
import { InvalidScriptId, scripts } from "./family.ts";
import {
  DnsScriptNotLinked,
  judgedHere,
  LinkNotRecorded,
  linkErrors,
  linkedSays,
} from "./link-record.ts";
import { type ConfigArgs, configOption } from "./selector-flags.ts";

const COMMAND = "link";
const DESCRIPTION =
  "Link the current directory to an Edge Script, as scripts.id in its bunny.jsonc.";

const ARG_ID = "id";
const ARG_ID_DESCRIPTION = "Edge Script ID (skips interactive prompt)";

export interface LinkArgs extends ConfigArgs {
  [ARG_ID]?: number;
}

/** Under `--output json` nobody picks: the id must be given. */
class LinkNeedsId extends Data.TaggedError("LinkNeedsId") {}

/** The account holds no script to pick from. */
class NoScriptsToLink extends Data.TaggedError("NoScriptsToLink") {}

/**
 * `scripts link`, as a program over the family's services: what the
 * command runs, and what its test runs on in-memory ones.
 *
 * In order:
 *
 * 1. The run's file (the working directory's `bunny.jsonc`, or the file
 *    given to `--config`) and `.bunny/script.json` are judged
 *    (`judgedHere`), with the file above found by name only when none is
 *    here and no file was given: a refusal fails the command with
 *    `LinkRefused`, before the login is looked at and before anything is
 *    sent. Given a file, no `.bunny/script.json` is read or removed.
 * 2. The login.
 * 3. The script: with `--id`, an id no script can have is refused, then it
 *    is fetched; without, the id is required under JSON, else the listing
 *    and the pick. The listing holds no DNS script.
 * 4. The write (`recordExistingHere`), in one region an interrupt does not
 *    cut, with every line said inside it: `Linked to` (text only), the
 *    `Wrote` line and the warnings. A DNS script fails the command with
 *    `DnsScriptNotLinked`, nothing written; a write that did not happen
 *    fails it with `LinkNotRecorded`, after its warning.
 */
export const runLink = (args: LinkArgs & Pick<GlobalArgs, "output">) =>
  Effect.gen(function* () {
    const given = args[ARG_ID];
    // The id the directory is judged with, when it is one a script can have: `--id 0` is none here, and is refused after the login, as before.
    const typed = given === undefined ? Option.none() : scriptIdFrom(given);
    const prepared = yield* judgedHere(typed);
    const config = yield* boundConfig;
    yield* requireLogin;
    const repository = yield* ScriptRepository;
    const output = yield* Output;

    let script: ScriptSummary;
    if (given !== undefined) {
      const id = yield* Option.match(scriptIdFrom(given), {
        onSome: Effect.succeed,
        onNone: () => Effect.fail(new InvalidScriptId({ given })),
      });
      script = yield* Progress.step("Fetching Edge Script...")(
        repository.get(id),
      );
    } else {
      if (args.output === "json") return yield* Effect.fail(new LinkNeedsId());
      // This command's own picker, not the one the other commands share: its question is its own, and the script listed is recorded as listed, with no second read.
      const listed = yield* Progress.step("Fetching Edge Scripts...")(
        repository.list,
      );
      if (listed.length === 0) {
        return yield* Effect.fail(new NoScriptsToLink());
      }
      yield* output.info(`Found ${listed.length} Edge Scripts.`);
      yield* output.log();
      const prompt = yield* Prompt;
      script = yield* prompt.select({
        message: "Select script to link:",
        choices: listed.map((listedScript) => ({
          title: `${listedScript.name} (${listedScript.id})`,
          value: listedScript,
        })),
      });
    }

    const recorded = yield* recordExistingHere(
      prepared.recordable,
      script,
      linkedSays(output, {
        text: args.output !== "json",
        from: prepared.directory,
        above: prepared.above,
        asked: typed,
        caller: "link",
        config,
      }),
    );
    switch (recorded.kind) {
      case "dns-script":
        return yield* Effect.fail(
          new DnsScriptNotLinked({ id: recorded.id, config }),
        );
      case "not-written":
        // The script asked for: bunny.net may have answered another.
        return yield* Effect.fail(
          new LinkNotRecorded({
            id: Option.getOrElse(typed, () => script.id),
            config,
          }),
        );
      case "written":
      case "already":
        return { id: script.id, name: script.name };
    }
  });

/**
 * Link the current directory to an Edge Script: its id is written as
 * `scripts.id` into the working directory's `bunny.jsonc`, with `name` and
 * `type` where the section has none. The file is made when there is none,
 * and gains a section when it has none; a file above is never written. No
 * `.bunny/script.json` is written, and one here is removed. With
 * `--config <path>` it writes that file, of any name, making it when its
 * directory exists, and reads and removes no `.bunny/script.json`.
 *
 * When `--id` is provided the script is fetched and recorded; otherwise an
 * interactive prompt lists the account's scripts. Under `--output json`
 * nobody is asked, so `--id` is required.
 *
 * Beside a section that names a script (unless `--id` names that one, when
 * it writes nothing), a file it cannot use, or one it cannot write, the
 * command refuses before the login. A DNS script is refused once it is
 * read.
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
    configOption(
      yargs.option(ARG_ID, {
        type: "number",
        describe: ARG_ID_DESCRIPTION,
      }),
      "record",
    ),

  run: runLink,

  json: (linked) => linked,

  errors: {
    ...linkErrors,
    LinkNeedsId: {
      message: "A script ID is required under --output json.",
      hint: "Pass --id <id>; `bunny scripts list` shows them.",
    },
    NoScriptsToLink: { message: "No Edge Scripts found in your account." },
    PromptUnanswered: { message: "Link cancelled." },
  },
});
