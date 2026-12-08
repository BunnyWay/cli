import { Progress } from "@bunny.net/effect-kit";
import {
  hostnamesOfZones,
  hostnameUrl,
  PullZoneId,
} from "@bunny.net/scripting/pullzone";
import { Effect, Option } from "effect";
import {
  hostnameDocument,
  kindLabel,
  orNull,
  scriptDocument,
  warnUnreadable,
} from "@/commands/scripts/documents.ts";
import { scripts } from "@/commands/scripts/family.ts";
import { offerLink, selectScript } from "@/commands/scripts/select-script.ts";
import {
  type ScriptSelectorArgs,
  scriptSelectorBuilder,
} from "@/commands/scripts/selector-flags.ts";
import { Output } from "@/core/effect/output.ts";
import { formatDateTime, formatKeyValue, formatTable } from "@/core/format.ts";

const COMMAND = "show [id]";
const DESCRIPTION = "Show details of an Edge Script.";

type ShowArgs = ScriptSelectorArgs;

/**
 * Show details of an Edge Script.
 *
 * Displays script metadata, linked pull zones, their hostnames, and
 * environment variables.
 *
 * When no ID is given it falls back to the project's script (`scripts.id`
 * of `bunny.jsonc`, else the linked one), then to an interactive picker
 * (offering to remember the script for next time).
 *
 * @example
 * ```bash
 * # Show the project's script
 * bunny scripts show
 *
 * # Show by ID
 * bunny scripts show 12345
 *
 * # JSON output
 * bunny scripts show --output json
 * ```
 */
export const scriptsShowCommand = scripts.staged<ShowArgs>()({
  command: COMMAND,
  describe: DESCRIPTION,
  examples: [
    ["$0 scripts show", "Show the project's script"],
    ["$0 scripts show 12345", "Show a specific script"],
    ["$0 scripts show --output json", "JSON output"],
  ],

  builder: (yargs) => scriptSelectorBuilder(yargs),

  // The hostnames are read here and not in `program`: a zone that cannot be read is said on stderr in every
  // format, JSON included, and only this stage may print.
  prepare: (args) =>
    Effect.gen(function* () {
      const selected = yield* selectScript(args);
      // Each linked pull zone's hostnames, custom domains and their SSL state included.
      const zones = yield* Progress.step("Fetching hostnames...")(
        hostnamesOfZones(
          selected.script.pullZones.map((zone) => PullZoneId.make(zone.id)),
        ),
      );
      yield* warnUnreadable(zones.unreadable, args.verbose);
      return { selected, zones };
    }),

  program: ({ selected, zones }) =>
    Effect.succeed({ script: selected.script, zones }),

  render: ({ script, zones }, args) =>
    Effect.gen(function* () {
      const output = yield* Output;
      yield* output.log(
        formatKeyValue(
          [
            { key: "ID", value: String(script.id) },
            { key: "Name", value: script.name },
            { key: "Type", value: kindLabel(script.kind) },
            {
              key: "Default Hostname",
              value: Option.getOrElse(script.defaultHostname, () => ""),
            },
            {
              key: "System Hostname",
              value: Option.getOrElse(script.systemHostname, () => ""),
            },
            {
              key: "Current Release",
              value: Option.match(script.currentRelease, {
                onNone: () => "—",
                onSome: String,
              }),
            },
            {
              key: "Last Modified",
              value: formatDateTime(Option.getOrNull(script.lastModified)),
            },
            {
              key: "Monthly Requests",
              value: String(script.monthly.requests),
            },
            {
              key: "Monthly CPU Time",
              value: `${script.monthly.cpuTimeMs}ms`,
            },
            {
              key: "Monthly Cost",
              value: `$${script.monthly.cost.toFixed(2)}`,
            },
          ],
          args.output,
        ),
      );

      if (script.pullZones.length > 0) {
        yield* output.log();
        yield* output.log("Linked Pull Zones:");
        yield* output.log(
          formatTable(
            ["ID", "Name", "Hostname"],
            script.pullZones.map((zone) => [
              String(zone.id),
              zone.name,
              zone.hostname,
            ]),
            args.output,
          ),
        );
      }

      if (zones.hostnames.length > 0) {
        yield* output.log();
        yield* output.log("Hostnames:");
        yield* output.log(
          formatTable(
            ["Hostname", "Type", "SSL", "Force SSL"],
            zones.hostnames.map((hostname) => [
              hostnameUrl(hostname),
              hostname.system ? "System" : "Custom",
              hostname.certified ? "Yes" : "No",
              hostname.forceSsl ? "Yes" : "No",
            ]),
            args.output,
          ),
        );
      }

      if (script.variables.length > 0) {
        yield* output.log();
        yield* output.log("Environment Variables:");
        yield* output.log(
          formatTable(
            ["ID", "Name", "Default Value", "Required"],
            script.variables.map((variable) => [
              String(variable.id),
              variable.name,
              Option.getOrElse(variable.defaultValue, () => ""),
              variable.required ? "Yes" : "No",
            ]),
            args.output,
          ),
        );
      }
    }),

  json: ({ script, zones }) => ({
    ...scriptDocument(script),
    variables: script.variables.map((variable) => ({
      id: variable.id,
      name: variable.name,
      defaultValue: orNull(variable.defaultValue),
      required: variable.required,
    })),
    hostnames: zones.hostnames.map(hostnameDocument),
  }),

  after: (_, { selected }, args) => offerLink(selected, args.link),

  errors: {
    PromptUnanswered: { message: "A script is required." },
  },
});
