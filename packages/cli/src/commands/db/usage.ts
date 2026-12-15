import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { UserError } from "@/core/errors.ts";
import {
  formatBytes,
  formatDate,
  formatKeyValue,
  progressBar,
} from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import { databaseIdPositional, db, withChoices } from "./commands.ts";
import { ARG_DATABASE_ID } from "./constants.ts";
import { dbClient } from "./credentials.ts";
import { resolveDbId } from "./resolve-db.ts";

const PERIODS = ["24h", "7d", "30d", "this-month"] as const;

/**
 * Parse a period shorthand into a `from` Date.
 * Supported: 24h, 7d, 30d, this-month (default).
 */
function parsePeriod(period: string): Date {
  const now = new Date();

  switch (period) {
    case "24h":
      return new Date(now.getTime() - 24 * 60 * 60 * 1000);
    case "7d":
      return new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    case "30d":
      return new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    case "this-month":
      return new Date(now.getFullYear(), now.getMonth(), 1);
    default:
      throw new UserError(
        `Invalid period: "${period}"`,
        "Use 24h, 7d, 30d, or this-month.",
      );
  }
}

/** Sum all datapoints in a chart's data array. */
function sumDatapoints(data: (string | number)[][]): number {
  return data.reduce((sum, point) => sum + (Number(point[1]) || 0), 0);
}

/** Format a number with locale-appropriate thousand separators. */
function formatNumber(n: number): string {
  return n.toLocaleString();
}

interface UsageArgs {
  readonly databaseId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly period?: string;
}

/** The time range the flags ask for: `--from`/`--to`, else `--period` (default this month). */
function timeRange(args: UsageArgs): { fromDate: Date; toDate: Date } {
  const now = new Date();
  if (args.from) {
    const fromDate = new Date(args.from);
    if (Number.isNaN(fromDate.getTime())) {
      throw new UserError(`Invalid --from date: "${args.from}"`);
    }
    const toDate = args.to ? new Date(args.to) : now;
    if (Number.isNaN(toDate.getTime())) {
      throw new UserError(`Invalid --to date: "${args.to}"`);
    }
    return { fromDate, toDate };
  }
  return { fromDate: parsePeriod(args.period ?? "this-month"), toDate: now };
}

/** `bunny db usage`: rows read and written, queries, latency and storage over a time range. */
export const dbUsageLeaf = toLeaf(
  db.native<UsageArgs>()({
    command: `usage [${ARG_DATABASE_ID}]`,
    describe: "Show usage statistics for a database.",
    examples: [
      ["$0 db usage", "Current month usage"],
      ["$0 db usage --period 7d", "Last 7 days"],
      ["$0 db usage --from 2026-01-01 --to 2026-01-31", "Custom date range"],
      ["$0 db usage --output json", "JSON output for scripting"],
    ],
    prepare: (args) =>
      Effect.gen(function* () {
        const client = yield* dbClient(args);
        const range = yield* fromLegacy(() => timeRange(args));
        const resolved = yield* resolveDbId(client, args.databaseId);
        return { client, resolved, ...range };
      }),
    program: ({ client, resolved, fromDate, toDate }) =>
      Progress.step("Fetching usage data...")(
        fromLegacy(async () => {
          const databaseId = resolved.id;
          const [statsResult, dbResult] = await Promise.all([
            client.GET("/v2/databases/{db_id}/statistics", {
              params: {
                path: { db_id: databaseId },
                query: {
                  from: fromDate.toISOString(),
                  to: toDate.toISOString(),
                },
              },
            }),
            client.GET("/v2/databases/{db_id}", {
              params: { path: { db_id: databaseId } },
            }),
          ]);
          const stats = statsResult.data;
          if (!stats) throw new UserError("Could not fetch usage statistics.");

          const latencyPoints = Object.values(
            stats.latency.data as Record<
              string,
              { data: (string | number)[][] }
            >,
          )
            .flatMap((region) => region.data)
            .filter((point) => Number(point[1]) > 0);
          const avgLatency =
            latencyPoints.length > 0
              ? latencyPoints.reduce(
                  (sum, point) => sum + Number(point[1]),
                  0,
                ) / latencyPoints.length
              : 0;

          const database = dbResult.data?.db;
          return {
            databaseId,
            source: resolved.source,
            name: database?.name,
            fromDate,
            toDate,
            rowsRead: sumDatapoints(stats.row_read_count.data),
            rowsWritten: sumDatapoints(stats.row_write_count.data),
            queries: sumDatapoints(stats.query_count.data),
            avgLatency,
            sizeBytes: database?.current_size_bytes ?? 0,
            maxBytes: database?.size_max_bytes ?? 0,
          };
        }),
      ),
    render: (usage, { output }) =>
      Effect.gen(function* () {
        const sizeFraction =
          usage.maxBytes > 0 ? usage.sizeBytes / usage.maxBytes : 0;
        const sizePercent = Math.round(sizeFraction * 100);
        const currentSize = formatBytes(usage.sizeBytes);
        const maxSize = formatBytes(usage.maxBytes);
        const label = usage.name
          ? `${usage.name} (${usage.databaseId})`
          : usage.databaseId;

        const out = yield* Output;
        yield* out.info(`Usage for ${label}`);
        yield* out.dim(
          `  ${formatDate(usage.fromDate)} – ${formatDate(usage.toDate)}`,
        );
        if (usage.source === "env") yield* out.dim("  Resolved from .env");
        else if (usage.source === "manifest")
          yield* out.dim("  Resolved from .bunny/database.json");
        yield* out.log();
        yield* out.log(
          formatKeyValue(
            [
              { key: "Rows read", value: formatNumber(usage.rowsRead) },
              { key: "Rows written", value: formatNumber(usage.rowsWritten) },
              { key: "Queries", value: formatNumber(usage.queries) },
              { key: "Avg latency", value: `${usage.avgLatency.toFixed(1)}ms` },
              {
                key: "Storage",
                value:
                  output === "text"
                    ? `${currentSize} / ${maxSize}  ${progressBar(sizeFraction)}  ${sizePercent}%`
                    : `${currentSize} / ${maxSize} (${sizePercent}%)`,
              },
            ],
            output,
          ),
        );
      }),
    json: (usage) => {
      const sizeFraction =
        usage.maxBytes > 0 ? usage.sizeBytes / usage.maxBytes : 0;
      return {
        db_id: usage.databaseId,
        name: usage.name ?? null,
        from: usage.fromDate.toISOString(),
        to: usage.toDate.toISOString(),
        rows_read: usage.rowsRead,
        rows_written: usage.rowsWritten,
        queries: usage.queries,
        avg_latency_ms: Math.round(usage.avgLatency * 100) / 100,
        storage: {
          current: usage.sizeBytes,
          max: usage.maxBytes,
          current_formatted: formatBytes(usage.sizeBytes),
          max_formatted: formatBytes(usage.maxBytes),
          percent: Math.round(sizeFraction * 100),
        },
      };
    },
    errors: {},
  }),
  {
    positionals: { databaseId: databaseIdPositional },
    flags: {
      from: flag.string("from", "Start date (ISO date or date-time)"),
      to: flag.string("to", "End date (ISO date or date-time)"),
      period: withChoices(
        flag.string("period", "Time range shorthand (default: this-month)"),
        PERIODS,
      ),
    },
  },
);
