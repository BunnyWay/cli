import { Progress } from "@bunny.net/effect-kit";
import { ScriptRepository } from "@bunny.net/scripting";
import { Effect } from "effect";
import { kindLabel, scriptDocument } from "@/commands/scripts/documents.ts";
import { scripts } from "@/commands/scripts/family.ts";
import { requireLogin } from "@/core/effect/credential.ts";
import { toYargs } from "@/core/effect/define-effect-command.ts";
import { Output } from "@/core/effect/output.ts";
import { formatTable } from "@/core/format.ts";

const COMMAND = "list";
const DESCRIPTION = "List all Edge Scripts.";

/**
 * List all Edge Scripts in the account.
 *
 * Fetches standalone and middleware scripts (excludes DNS scripts) and
 * displays them in a table with linked pull zone information.
 *
 * @example
 * ```bash
 * bunny scripts list
 *
 * # Short alias
 * bunny scripts ls
 *
 * # JSON output
 * bunny scripts list --output json
 * ```
 */
export const scriptsList = scripts.native()({
  command: COMMAND,
  aliases: ["ls"],
  describe: DESCRIPTION,
  examples: [
    ["$0 scripts list", "List all Edge Scripts"],
    ["$0 scripts list --output json", "JSON output"],
  ],

  prepare: () => Effect.as(requireLogin, {}),

  program: () =>
    Progress.step("Fetching Edge Scripts...")(
      Effect.flatMap(ScriptRepository, (repository) => repository.list),
    ),

  render: (listed, args) =>
    Effect.flatMap(Output, (output) =>
      listed.length === 0
        ? output.info("No Edge Scripts found.")
        : output.log(
            formatTable(
              ["ID", "Name", "Type", "Pull Zone"],
              listed.map((script) => [
                String(script.id),
                script.name,
                kindLabel(script.kind),
                script.pullZones
                  .map((zone) => `${zone.hostname} (${zone.id})`)
                  .join(", "),
              ]),
              args.output,
            ),
          ),
    ),

  json: (listed) => listed.map(scriptDocument),

  errors: {},
});

/** The same command on yargs, for `bunny scripts --help` and any entry that still parses with yargs. */
export const scriptsListCommand = toYargs(scriptsList);
