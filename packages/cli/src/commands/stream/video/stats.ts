import { Effect } from "effect";
import {
  resolveVideoInteractive,
  streamLibraryContext,
} from "@/commands/stream/context.ts";
import { fromLegacy, spinning, stream } from "@/commands/stream/effect.ts";
import {
  fetchVideoHeatmap,
  fetchVideoPlayData,
  fetchVideoStatistics,
  formatDuration,
  type VideoStatisticsModel,
  videoStatusLabel,
} from "@/commands/stream/videos-api.ts";
import { flag } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { UserError } from "@/core/errors.ts";
import { formatKeyValue, formatTable } from "@/core/format.ts";
import type { OutputFormat } from "@/core/types.ts";
import { toLeaf } from "@/root/native.ts";
import { libFlag, videoPositional } from "./specs.ts";

interface StatsArgs {
  video?: string;
  lib?: string;
  heatmap?: boolean;
  playData?: boolean;
  from?: string;
  to?: string;
  hourly?: boolean;
}

/** Which of the three mutually exclusive views was requested. */
export function statsView(args: {
  heatmap?: boolean;
  playData?: boolean;
}): "stats" | "heatmap" | "play-data" {
  if (args.heatmap && args.playData) {
    throw new UserError(
      "Pass either --heatmap or --play-data, not both.",
      "They are separate views of the same video.",
    );
  }
  if (args.heatmap) return "heatmap";
  if (args.playData) return "play-data";
  return "stats";
}

// Charts arrive as { timestamp: value } maps; total them for the summary.
function total(chart: { [key: string]: number } | null | undefined): number {
  return Object.values(chart ?? {}).reduce((sum, value) => sum + value, 0);
}

function topCountries(
  counts: { [key: string]: number } | null | undefined,
  limit = 5,
): string[][] {
  return Object.entries(counts ?? {})
    .sort(([, a], [, b]) => b - a)
    .slice(0, limit)
    .map(([country, value]) => [country, String(value)]);
}

const renderStats = (stats: VideoStatisticsModel, output: OutputFormat) =>
  Effect.gen(function* () {
    const out = yield* Output;
    yield* out.log(
      formatKeyValue(
        [
          { key: "Views", value: String(total(stats.viewsChart)) },
          {
            key: "Watch time",
            value: formatDuration(total(stats.watchTimeChart)),
          },
          {
            key: "Countries",
            value: String(Object.keys(stats.countryViewCounts ?? {}).length),
          },
        ],
        output,
      ),
    );
    const countries = topCountries(stats.countryViewCounts);
    if (countries.length > 0) {
      yield* out.log("");
      yield* out.log(formatTable(["Country", "Views"], countries, output));
    }
  });

export const streamVideoStatsCommand = stream.nativeFlow<StatsArgs>()({
  command: "stats [video]",
  describe:
    "Show view statistics, the watch heatmap, or play data for a video.",
  examples: [
    ["$0 stream videos stats 1a2b3c4d-...", "Views and watch time"],
    [
      "$0 stream videos stats 1a2b3c4d-... --from 2026-08-01 --to 2026-08-31",
      "Statistics for a date range",
    ],
    [
      "$0 stream videos stats 1a2b3c4d-... --from 2026-08-01 --to 2026-08-01 --hourly",
      "Hourly buckets for one day",
    ],
    [
      "$0 stream videos stats 1a2b3c4d-... --lib 12345",
      "A video in a specific library",
    ],
    ["$0 stream videos stats 1a2b3c4d-... --heatmap", "Watch heatmap instead"],
    [
      "$0 stream videos stats 1a2b3c4d-... --play-data",
      "Player URLs and playback settings instead",
    ],
  ],

  run: (args) =>
    Effect.gen(function* () {
      const { video: ref, lib, profile, output, verbose, apiKey } = args;
      const view = yield* fromLegacy(() => statsView(args));

      const { client, libraryId } = yield* streamLibraryContext({
        lib,
        profile,
        output,
        verbose,
        apiKey,
        offerLink: true,
      });
      const video = yield* resolveVideoInteractive(client, libraryId, ref, {
        output,
      });
      const out = yield* Output;

      if (view === "heatmap") {
        const heatmap = yield* spinning("Fetching heatmap...", () =>
          fetchVideoHeatmap(client, libraryId, video.guid),
        );
        if (output === "json") return heatmap as unknown;
        const points = Object.entries(heatmap.heatmap ?? {});
        if (points.length === 0) {
          yield* out.info("No heatmap data yet for this video.");
          return heatmap;
        }
        yield* out.log(
          formatTable(
            ["Segment", "Intensity"],
            points.map(([segment, value]) => [segment, String(value)]),
            output,
          ),
        );
        yield* out.dim(
          "Intensity is relative: 100 is the most-watched segment.",
        );
        return heatmap;
      }

      if (view === "play-data") {
        const play = yield* spinning("Fetching play data...", () =>
          fetchVideoPlayData(client, libraryId, video.guid),
        );
        if (output === "json") return play;
        yield* out.log(
          formatKeyValue(
            [
              { key: "Library", value: play.libraryName ?? "—" },
              { key: "Playlist URL", value: play.videoPlaylistUrl ?? "—" },
              { key: "Fallback URL", value: play.fallbackUrl ?? "—" },
              { key: "Original URL", value: play.originalUrl ?? "—" },
              { key: "Thumbnail URL", value: play.thumbnailUrl ?? "—" },
              { key: "Preview URL", value: play.previewUrl ?? "—" },
              { key: "Captions path", value: play.captionsPath ?? "—" },
              {
                key: "Token auth",
                value: play.tokenAuthEnabled ? "Enabled" : "Disabled",
              },
              { key: "DRM", value: play.enableDRM ? "Enabled" : "Disabled" },
              {
                key: "Video status",
                value: videoStatusLabel(play.video?.status),
              },
            ],
            output,
          ),
        );
        return play;
      }

      const stats = yield* spinning("Fetching statistics...", () =>
        fetchVideoStatistics(client, libraryId, {
          videoGuid: video.guid,
          dateFrom: args.from,
          dateTo: args.to,
          hourly: args.hourly,
        }),
      );
      if (output === "json") return stats;
      yield* out.log(`${video.title} (${video.guid})`);
      yield* renderStats(stats, output);
      return stats;
    }),
  json: (document: unknown) => document,
  errors: {},
});

export const streamVideoStatsLeaf = toLeaf(streamVideoStatsCommand, {
  positionals: { video: videoPositional },
  flags: {
    lib: libFlag,
    heatmap: flag.boolean(
      "heatmap",
      "Show the watch heatmap instead of the statistics",
    ),
    playData: flag.boolean(
      "play-data",
      "Show playback data instead of the statistics",
    ),
    from: flag.string(
      "from",
      "Start of the range (UTC date-time); defaults to 30 days ago",
    ),
    to: flag.string("to", "End of the range (UTC date-time); defaults to now"),
    hourly: flag.boolean("hourly", "Report hourly instead of daily buckets"),
  },
});
