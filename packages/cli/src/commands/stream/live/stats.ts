import { defineToolCommand } from "@/core/define-tool-command.ts";
import { formatKeyValue, formatTable } from "@/core/format.ts";
import { logger } from "@/core/logger.ts";
import { formatBucketLabel, renderBarChart } from "@/core/stats.ts";
import type { OutputFormat } from "@/core/types.ts";
import {
  type LiveEncodingStats,
  streamLiveStats,
} from "@/tools/stream/index.ts";
import {
  LIVE_DOCS_EPILOGUE,
  parseTimeFlag,
  resolveLiveLibrary,
  withLibOption,
} from "./shared.ts";

function minutes(seconds: number): string {
  return `${(seconds / 60).toLocaleString(undefined, { maximumFractionDigits: 1 })} min`;
}

function sortedRows(values: Record<string, number>): string[][] {
  return Object.entries(values)
    .sort(([, a], [, b]) => b - a)
    .map(([key, seconds]) => [key, minutes(seconds)]);
}

/** The encoding minutes per daily or hourly UTC bucket, oldest first; null when there are none. */
export function formatEncodingChart(
  stats: Pick<LiveEncodingStats, "hourly" | "total">,
  output: OutputFormat,
): string | null {
  const buckets = Object.entries(stats.total.chart).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  if (buckets.length === 0) return null;
  const title = `Encoding minutes by ${stats.hourly ? "hour" : "day"} (UTC):`;
  const body =
    output === "text"
      ? renderBarChart(
          buckets.map(([bucket, seconds]) => [
            formatBucketLabel(bucket, stats.hourly),
            Math.round(seconds / 6) / 10,
          ]),
        )
      : formatTable(
          [stats.hourly ? "Hour" : "Day", "Encoding"],
          buckets.map(([bucket, seconds]) => [bucket, minutes(seconds)]),
          output,
        );
  return `${title}\n${body}`;
}

export const streamLiveStatsCommand = defineToolCommand({
  tool: streamLiveStats,
  command: "stats",
  describe:
    "Show a library's live encoding minutes per day (or hour), split by primary and backup encoder, stream, codec and resolution.",
  examples: [
    ["$0 stream live stats", "The last 14 days for the linked library"],
    ["$0 stream live stats --from 2026-11-01 --to 2026-11-30", "A date range"],
    [
      "$0 stream live stats --stream 0f4e5d6c-... --hourly",
      "One stream, hourly",
    ],
  ],
  // Amounts are written "USD 0.020": yargs replaces "$0" in help text with the program name.
  epilogue: `Live encoding is billed per minute while an encoder is publishing, in Preview as well as Live, at the rate for the highest output resolution enabled in the library's encoding settings, whatever the encoder sends: SD (480p and below) USD 0.020, HD (720p-1080p) USD 0.030, UHD (1440p-2160p) USD 0.090 per minute. Primary and backup encoders are billed separately, so an hour with a backup counts as two. CDN bandwidth and storage are billed on top.\n\n${LIVE_DOCS_EPILOGUE}`,
  progress: "Fetching live statistics...",

  builder: (yargs) =>
    withLibOption(yargs)
      .option("from", {
        type: "string",
        describe: "Start date or time, ISO 8601 UTC (default: 14 days ago)",
      })
      .option("to", {
        type: "string",
        describe: "End date or time, ISO 8601 UTC (default: now)",
      })
      .option("hourly", {
        type: "boolean",
        default: false,
        describe: "Hourly buckets (within the last 30 days)",
      })
      .option("stream", {
        type: "string",
        array: true,
        describe: "Only these live stream IDs (repeatable, up to 50)",
      }),

  prepare: async (args, ctx) => {
    const from = args.from ? parseTimeFlag(args.from, "from") : undefined;
    const to = args.to ? parseTimeFlag(args.to, "to") : undefined;
    const library = await resolveLiveLibrary(ctx, args.lib, {
      output: args.output,
      offerLink: true,
    });
    const streams = args.stream
      ?.flatMap((s) => String(s).split(","))
      .map((s) => s.trim())
      .filter(Boolean);
    return {
      input: {
        library: library.id,
        from,
        to,
        hourly: args.hourly,
        streams: streams?.length ? streams : undefined,
      },
    };
  },

  render: (stats, { output }) => {
    logger.log(
      formatKeyValue(
        [
          { key: "Total", value: minutes(stats.total.totalSeconds) },
          {
            key: "Primary encoders",
            value: minutes(stats.primary.totalSeconds),
          },
          { key: "Backup encoders", value: minutes(stats.backup.totalSeconds) },
        ],
        output,
      ),
    );
    const chart = formatEncodingChart(stats, output);
    if (chart) {
      logger.log();
      logger.log(chart);
    }
    for (const [title, header, values] of [
      ["By stream", "Live stream", stats.total.byStream],
      ["By resolution", "Resolution", stats.total.byResolution],
      ["By codec", "Codec", stats.total.byCodec],
    ] as const) {
      const rows = sortedRows(values);
      if (rows.length === 0) continue;
      logger.log();
      logger.log(`${title}:`);
      logger.log(formatTable([header, "Encoding"], rows, output));
    }
  },
});
