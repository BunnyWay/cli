import { Progress } from "@bunny.net/effect-kit";
import { type EnvEntry, listEnvironment } from "@bunny.net/scripting";
import { Effect, Option } from "effect";
import { scripts } from "@/commands/scripts/define.ts";
import { offerLink, selectScript } from "@/commands/scripts/select-script.ts";
import {
  LINK_FLAG,
  type ScriptSelectorArgs,
  SELECTOR_POSITIONALS,
} from "@/commands/scripts/selector-flags.ts";
import { Output } from "@/core/effect/output.ts";
import { formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";

const COMMAND = "list [id]";
const ALIASES = ["ls"] as const;
const DESCRIPTION =
  "List environment variables and secrets for an Edge Script.";

/** An entry as the JSON document and the table show it. The value is empty for a variable declared without one, and for every secret: a secret cannot be read. */
const document = (entry: EnvEntry) => ({
  id: entry.id,
  name: entry.name,
  value:
    entry._tag === "Variable" ? Option.getOrElse(entry.value, () => "") : "",
  secret: entry._tag === "Secret",
});

/**
 * List all environment variables and secrets for an Edge Script, as one
 * table sorted by name.
 *
 * @example
 * ```bash
 * # List for linked script
 * bunny scripts env list
 *
 * # List by script ID
 * bunny scripts env list 12345
 *
 * # Short alias
 * bunny scripts env ls
 *
 * # JSON output
 * bunny scripts env list --output json
 * ```
 */
export const scriptsEnvListLeaf = toLeaf(
  scripts.native<ScriptSelectorArgs>()({
    command: COMMAND,
    aliases: ALIASES,
    describe: DESCRIPTION,
    examples: [
      ["$0 scripts env list", "List for linked script"],
      ["$0 scripts env list 12345", "List by script ID"],
      ["$0 scripts env list --output json", "JSON output"],
    ],

    prepare: (args) => selectScript(args),

    program: ({ script }) =>
      Progress.step("Fetching environment variables...")(
        listEnvironment(script),
      ),

    render: (entries, args) =>
      Effect.flatMap(Output, (output) =>
        entries.length === 0
          ? output.info("No environment variables or secrets found.")
          : output.log(
              formatTable(
                ["ID", "Name", "Value", "Secret"],
                entries
                  .map(document)
                  .map((entry) => [
                    String(entry.id),
                    entry.name,
                    entry.value,
                    entry.secret ? "Yes" : "No",
                  ]),
                args.output,
              ),
            ),
      ),

    json: (entries) => entries.map(document),

    after: (_, selected, args) => offerLink(selected, args.link),

    errors: {
      PromptUnanswered: { message: "A script is required." },
    },
  }),
  { positionals: SELECTOR_POSITIONALS, flags: LINK_FLAG },
);
