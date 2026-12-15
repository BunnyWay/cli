import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { formatKeyValue, formatTable } from "@/core/format.ts";
import { renderBarChart, sumChart } from "@/core/stats.ts";
import { toLeaf } from "@/root/native.ts";
import { zoneStatistics } from "../api.ts";
import { dns, refuse } from "../effect.ts";
import { queryTypeLabel } from "../query-types.ts";
import { selectZone, zoneId } from "../select.ts";
import { DOMAIN_POSITIONAL } from "../specs.ts";

interface StatsArgs {
  readonly domain?: string;
  readonly from?: string;
  readonly to?: string;
}

/** A date as typed, or nothing; one that does not read is refused before any request. */
const dateOf = (flagName: string, value: string | undefined) => {
  if (value === undefined) return Effect.succeed(undefined);
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? refuse(
        `Invalid --${flagName} date "${value}".`,
        "Use YYYY-MM-DD, e.g. 2026-05-01.",
      )
    : Effect.succeed(date);
};

/** `bunny dns zones stats`: query totals and a chart of queries by type. */
export const zoneStatsLeaf = toLeaf(
  dns.nativeFlow<StatsArgs>()({
    command: "stats [domain]",
    describe: "Show DNS query statistics for a zone.",
    examples: [
      ["$0 dns zones stats example.com", "Statistics for the last 30 days"],
      [
        "$0 dns zones stats example.com --from 2026-05-01 --to 2026-05-31",
        "Statistics for a date range",
      ],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const dateFrom = yield* dateOf("from", args.from);
        const dateTo = yield* dateOf("to", args.to);
        const zone = yield* selectZone(args.domain, {
          output: args.output,
          offerLink: true,
        });
        const data = yield* Progress.step("Fetching statistics...")(
          zoneStatistics(zoneId(zone), {
            ...(dateFrom ? { dateFrom } : {}),
            ...(dateTo ? { dateTo } : {}),
          }),
        );
        if (args.output === "json") return data;

        const output = yield* Output;
        const period =
          args.from || args.to
            ? `${args.from ?? "..."} → ${args.to ?? "today"}`
            : "last 30 days";
        yield* output.log(
          formatKeyValue(
            [
              { key: "Zone", value: zone.Domain ?? "" },
              { key: "Period", value: period },
              {
                key: "Total queries",
                value: (data.TotalQueriesServed ?? 0).toLocaleString(),
              },
              {
                key: "Normal queries",
                value: sumChart(data.NormalQueriesServedChart).toLocaleString(),
              },
              {
                key: "Smart queries",
                value: sumChart(data.SmartQueriesServedChart).toLocaleString(),
              },
            ],
            args.output,
          ),
        );

        const byType = Object.entries(data.QueriesByTypeChart ?? {})
          .map(([code, count]): [string, number] => [
            queryTypeLabel(code),
            count,
          ])
          .sort((a, b) => b[1] - a[1]);
        if (byType.length > 0) {
          yield* output.log("");
          yield* output.dim("  Queries by type");
          yield* output.log(
            args.output === "text"
              ? renderBarChart(byType)
              : formatTable(
                  ["Type", "Queries"],
                  byType.map(([type, count]) => [type, String(count)]),
                  args.output,
                ),
          );
        }
        return data;
      }),
    json: (data) => data,
    errors: {},
  }),
  {
    positionals: { domain: DOMAIN_POSITIONAL },
    flags: {
      from: flag.string(
        "from",
        "Start date (YYYY-MM-DD); defaults to 30 days ago",
      ),
      to: flag.string("to", "End date (YYYY-MM-DD); defaults to today"),
    },
  },
);
