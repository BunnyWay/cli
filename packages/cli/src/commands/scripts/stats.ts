import { Progress } from "@bunny.net/effect-kit";
import {
  type InvalidStatisticsDate,
  reportStatistics,
  type StatisticsQuery,
  statisticsInstant,
} from "@bunny.net/scripting";
import { Effect, Option } from "effect";
import { instant, orNull } from "@/commands/scripts/documents.ts";
import { scripts } from "@/commands/scripts/family.ts";
import { offerLink, selectScript } from "@/commands/scripts/select-script.ts";
import {
  ARG_ID_DESCRIPTION,
  ARG_LINK_DESCRIPTION,
  type ScriptSelectorArgs,
} from "@/commands/scripts/selector-flags.ts";
import { flag, positional, type Specs } from "@/core/cli-spec/spec.ts";
import { yargsBuilder } from "@/core/cli-spec/yargs.ts";
import { requireLogin } from "@/core/effect/credential.ts";
import { toYargs } from "@/core/effect/define-effect-command.ts";
import { Output } from "@/core/effect/output.ts";
import { formatKeyValue, formatTable } from "@/core/format.ts";
import { formatBucketLabel, renderBarChart } from "@/core/stats.ts";

interface StatsArgs extends ScriptSelectorArgs {
  from?: string;
  to?: string;
  hourly?: boolean;
}

/** A start or an end as typed, read as an instant; absent when the flag was not given. */
const given = (value: string | undefined) =>
  value === undefined
    ? Effect.succeed(Option.none<Date>())
    : Effect.map(statisticsInstant(value), Option.some);

/**
 * Show usage statistics for an Edge Script.
 *
 * Displays request, CPU, and cost totals over the period, plus a per-bucket
 * requests-served bar chart. When no ID is given it falls back to the linked
 * script from the local manifest, then to an interactive picker (offering to
 * link the directory for next time).
 *
 * `--from` and `--to` take a date (`2026-05-01`, midnight UTC) or an ISO
 * 8601 date and time (`2026-05-01T10:00`, UTC unless it carries a zone).
 *
 * @example
 * ```bash
 * # Stats for the linked script, or pick one interactively (last 30 days)
 * bunny scripts stats
 *
 * # Stats for a specific script over a date range
 * bunny scripts stats 12345 --from 2026-05-01 --to 2026-05-31
 *
 * # Hourly grouping, JSON output
 * bunny scripts stats 12345 --hourly --output json
 * ```
 */
export const scriptsStats = scripts.native<StatsArgs>()({
  command: "stats [id]",
  describe: "Show usage statistics for an Edge Script.",
  examples: [
    ["$0 scripts stats", "Stats for the linked script (last 30 days)"],
    [
      "$0 scripts stats 12345 --from 2026-05-01 --to 2026-05-31",
      "Stats over a date range",
    ],
    ["$0 scripts stats 12345 --hourly", "Hourly grouping"],
  ],

  prepare: (args) =>
    Effect.gen(function* () {
      yield* requireLogin;
      // Before any request: a date that cannot be read is refused without asking the API anything.
      const query: StatisticsQuery = {
        from: yield* given(args.from),
        to: yield* given(args.to),
        grouping:
          args.hourly === undefined
            ? Option.none()
            : Option.some(args.hourly ? "hour" : "day"),
      };
      return { selected: yield* selectScript(args), query };
    }),

  program: ({ selected, query }) =>
    Effect.map(
      Progress.step("Fetching statistics...")(
        reportStatistics(selected.script.id, query),
      ),
      (report) => ({ report, query, script: selected.script }),
    ),

  render: ({ report, script }, args) =>
    Effect.gen(function* () {
      const output = yield* Output;
      const hourly = args.hourly ?? false;
      // The period is shown as it was typed.
      const period =
        args.from || args.to
          ? `${args.from ?? "…"} → ${args.to ?? "today"}`
          : "last 30 days";
      yield* output.log(
        formatKeyValue(
          [
            { key: "Script", value: script.name },
            { key: "Period", value: period },
            {
              key: "Total Requests",
              value: report.totalRequests.toLocaleString(),
            },
            {
              key: "Total CPU",
              value: `${report.totalCpuTimeMs.toLocaleString()}ms`,
            },
            {
              key: "Avg CPU / Execution",
              value: `${report.averageCpuTimeMs.toFixed(2)}ms`,
            },
            {
              key: "Total Cost",
              value: `$${report.totalMonthlyCost.toFixed(2)}`,
            },
          ],
          args.output,
        ),
      );

      const requests = report.buckets.flatMap((bucket) =>
        Option.match(bucket.requests, {
          onNone: () => [],
          onSome: (count): Array<[string, number]> => [[bucket.time, count]],
        }),
      );
      if (requests.length === 0) return;
      yield* output.log("");
      yield* output.dim("  Requests served");
      yield* output.log(
        args.output === "text"
          ? renderBarChart(
              requests.map(([time, count]) => [
                formatBucketLabel(time, hourly),
                count,
              ]),
            )
          : formatTable(
              ["Bucket", "Requests"],
              requests.map(([time, count]) => [time, String(count)]),
              args.output,
            ),
      );
    }),

  json: ({ report, query }) => ({
    from: instant(query.from),
    to: instant(query.to),
    hourly: Option.contains(query.grouping, "hour"),
    totalRequests: report.totalRequests,
    totalCpuTimeMs: report.totalCpuTimeMs,
    averageCpuTimeMs: report.averageCpuTimeMs,
    totalMonthlyCost: report.totalMonthlyCost,
    buckets: report.buckets.map((bucket) => ({
      time: bucket.time,
      requests: orNull(bucket.requests),
      averageCpuTimeMs: orNull(bucket.averageCpuTimeMs),
      totalCpuTimeMs: orNull(bucket.totalCpuTimeMs),
    })),
  }),

  after: (_, { selected }, args) => offerLink(selected, args.link),

  errors: {
    PromptUnanswered: { message: "A script is required." },
    InvalidStatisticsDate: (failure: InvalidStatisticsDate) => ({
      message: `--from and --to do not accept "${failure.given}".`,
      hint: "Write YYYY-MM-DD, or YYYY-MM-DDTHH:MM with optional seconds and an optional zone (Z or +02:00). A time without a zone is UTC.",
    }),
  },
});

/** Its flags and positional, as data: the yargs builder, the native parser and the help all come from here. */
export const STATS_SPECS = {
  positionals: { id: positional.number("id", ARG_ID_DESCRIPTION) },
  flags: {
    link: flag.boolean("link", ARG_LINK_DESCRIPTION),
    from: flag.string(
      "from",
      "Start: YYYY-MM-DD, or an ISO 8601 date and time (UTC unless it has a zone); defaults to 30 days ago",
    ),
    to: flag.string(
      "to",
      "End: YYYY-MM-DD, or an ISO 8601 date and time (UTC unless it has a zone); defaults to today",
    ),
    hourly: flag.boolean(
      "hourly",
      "Group statistics by hour instead of by day",
    ),
  },
} satisfies Specs;

/** The same command on yargs, for `bunny scripts --help` and any entry that still parses with yargs. */
export const scriptsStatsCommand = toYargs(
  scriptsStats,
  yargsBuilder(STATS_SPECS),
);
