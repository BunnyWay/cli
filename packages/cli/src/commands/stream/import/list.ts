import { stripAnsi } from "@bunny.net/stream-import";
import { Effect } from "effect";
import { fromLegacy, stream, syncOutput } from "@/commands/stream/effect.ts";
import { withImportSource } from "@/commands/stream/import-setup.ts";
import { resolveConfig } from "@/config/index.ts";
import { flag } from "@/core/cli-spec/spec.ts";
import { formatBytes, formatDuration, formatTable } from "@/core/format.ts";
import { toolContext } from "@/core/tool-context.ts";
import type { OutputFormat } from "@/core/types.ts";
import { toLeaf } from "@/root/native.ts";
import {
  type ImportListing,
  MAX_PLAN_LIMIT,
  SOURCE_IDS,
  streamImportList,
} from "@/tools/stream/index.ts";

interface ListArgs {
  source?: string;
  folder?: string;
  videos?: boolean;
  bucket?: string;
  prefix?: string;
  includeTs?: boolean;
  requestTimeout?: number;
}

type Say = Effect.Effect.Success<typeof syncOutput>;

function renderListing(
  say: Say,
  listing: ImportListing,
  output: OutputFormat,
): void {
  if (listing.videos) {
    say.log(
      formatTable(
        ["ID", "Name", "Folder", "Duration", "Size"],
        listing.videos.map((v) => [
          v.sourceId,
          stripAnsi(v.name),
          stripAnsi(v.folder ?? ""),
          v.duration ? formatDuration(v.duration) : "",
          v.size ? formatBytes(v.size) : "",
        ]),
        output,
      ),
    );
    if (listing.truncated) {
      // Only suggest a flag the source accepts: flat sources reject --folder.
      const narrow =
        listing.source === "s3"
          ? " Narrow it with --prefix."
          : listing.supportsFolders
            ? " Narrow it with --folder."
            : "";
      say.dim(
        `Showing the first ${listing.videos.length.toLocaleString("en-US")} videos, the most one listing returns.${narrow}`,
      );
    }
    return;
  }
  if (!listing.supportsFolders) {
    say.info("This source has no folders. Use --videos to list its videos.");
    return;
  }
  say.log(
    formatTable(
      ["ID", "Name", "Videos"],
      listing.folders.map((f) => [
        f.id,
        stripAnsi(f.name),
        String(f.videoCount),
      ]),
      output,
    ),
  );
  if (listing.uncategorized > 0)
    say.dim(`${listing.uncategorized} videos are not in a folder.`);
  say.dim(
    `Import one folder with bunny stream import --source ${listing.source} --folder <id>`,
  );
}

export const streamImportListCommand = stream.nativeFlow<ListArgs>()({
  command: "list",
  describe: "Browse a source's folders and videos before importing.",
  examples: [
    ["$0 stream import list --source vimeo", "Folders and their IDs"],
    [
      "$0 stream import list --source vimeo --videos",
      "Every video, with the folder it is in",
    ],
    [
      "$0 stream import list --source vimeo --folder 12345",
      "The videos in one folder",
    ],
    [
      "$0 stream import list --source s3 --bucket my-videos --prefix 2024/ --videos",
      "The videos under one S3 prefix",
    ],
  ],
  // The tool runs inside the credential flow, so saved credentials can be dropped or typed ones saved around the call.
  run: (args) =>
    Effect.gen(function* () {
      const config = yield* fromLegacy(() =>
        resolveConfig(args.profile, args.apiKey, args.verbose),
      );
      const baseCtx = toolContext(config, { verbose: args.verbose });
      const { result } = yield* withImportSource(
        baseCtx,
        args,
        args.output,
        "Listing source content...",
        (ctx, plugin) =>
          streamImportList.invoke(ctx, {
            source: plugin.id,
            folder: args.folder,
            videos: args.videos,
            bucket: args.bucket,
            prefix: args.prefix,
            includeTs: args.includeTs,
            requestTimeout: args.requestTimeout,
            limit: MAX_PLAN_LIMIT,
          }),
      );
      if (args.output !== "json")
        renderListing(yield* syncOutput, result, args.output);
      return result;
    }),
  json: (result) => result,
  errors: {},
});

export const streamImportListLeaf = toLeaf(streamImportListCommand, {
  flags: {
    source: {
      ...flag.string("source", "Source platform", { alias: "s" }),
      choices: SOURCE_IDS,
    },
    videos: flag.boolean("videos", "List videos instead of folders"),
    folder: flag.string("folder", "List the videos in one source folder"),
    bucket: flag.string("bucket", "S3 bucket override"),
    prefix: flag.string("prefix", "S3 prefix override"),
    includeTs: flag.boolean("include-ts", "S3: list .ts files too"),
    requestTimeout: flag.number(
      "request-timeout",
      "Seconds before one HTTP request gives up (1-3600)",
    ),
  },
});
