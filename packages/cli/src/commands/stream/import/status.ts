import { stripAnsi } from "@bunny.net/stream-import";
import { Effect } from "effect";
import {
  fromLegacy,
  steered,
  stream,
  syncOutput,
} from "@/commands/stream/effect.ts";
import { cliImportError } from "@/commands/stream/import-setup.ts";
import { resolveConfig } from "@/config/index.ts";
import { flag } from "@/core/cli-spec/spec.ts";
import { bunny } from "@/core/colors.ts";
import { UserError } from "@/core/errors.ts";
import { formatBytes, formatTable, formatTimeAgo } from "@/core/format.ts";
import { toolContext } from "@/core/tool-context.ts";
import { toLeaf } from "@/root/native.ts";
import { extendToolContext } from "@/tools/index.ts";
import {
  requireSource,
  SavedImportError,
  SOURCE_IDS,
  streamImportStatus,
} from "@/tools/stream/index.ts";
import { resolveImportLibrary } from "./library.ts";

interface StatusArgs {
  library?: string;
  source?: string;
}

const statusError = (error: unknown): Error | undefined => {
  if (!(error instanceof SavedImportError)) return cliImportError(error);
  const hint =
    error.sources.length > 1
      ? `Pass --source <${error.sources.join("|")}> to pick one.`
      : `Start one with \`bunny stream import --library ${error.libraryId}${error.source ? ` --source ${error.source}` : ""}\`.`;
  return new UserError(error.message, hint);
};

export const streamImportStatusCommand = stream.nativeFlow<StatusArgs>()({
  command: "status",
  describe: "Show how far Bunny has got with a queued import.",
  examples: [
    [
      "$0 stream import status --library 12345 --source vimeo",
      "Progress of the Vimeo import into library 12345",
    ],
    ["$0 stream import status --output json", "The same, as JSON"],
  ],
  run: (args) =>
    Effect.gen(function* () {
      const { output } = args;
      const config = yield* fromLegacy(() =>
        resolveConfig(args.profile, args.apiKey, args.verbose),
      );
      const ctx = toolContext(config, { verbose: args.verbose });
      const library = yield* resolveImportLibrary(ctx, args.library, {
        output,
        offerLink: true,
      });
      const result = yield* steered("Checking with Bunny...", (relabel) =>
        streamImportStatus
          .invoke(extendToolContext(ctx, { onProgress: relabel }), {
            library: String(library.id),
            source: args.source,
          })
          .catch((error) => {
            throw statusError(error) ?? error;
          }),
      );
      if (output === "json") return result;

      const say = yield* syncOutput;
      const { videos } = result;
      const label = requireSource(result.source).label;
      const decorated = output === "text" || output === "table";
      if (decorated) say.log(bunny.bold(`${label} to ${result.library.name}`));
      say.log(
        formatTable(
          ["Video", "Bunny status", "Encoded", "Size", "Queued"],
          videos.map((r) => [
            stripAnsi(r.name),
            r.bunnyStatus,
            `${r.encodeProgress}%`,
            r.size ? formatBytes(r.size) : "",
            formatTimeAgo(r.queuedAt),
          ]),
          output,
        ),
      );
      if (decorated) say.log("");
      say.info(
        `${result.completed} finished, ${result.processing} processing, ${result.failed} failed.`,
      );
      if (result.stalled > 0) {
        say.warn(
          `${result.stalled} videos have been processing with no data for over ${result.stalledAfterMinutes} minutes. If that persists, Bunny's fetch may have failed silently: re-run the import with --retry-stalled to delete and fetch them again.`,
        );
      }
      const failed = videos.filter((r) => r.status === "failed");
      if (failed.length > 0) {
        for (const r of failed) say.error(`${stripAnsi(r.name)}: ${r.error}`);
        say.info(
          `Retry with ${bunny(`bunny stream import --library ${result.library.id} --source ${result.source} --resume`)}`,
        );
      }
      return result;
    }),
  json: (result) => result,
  exitCode: (result) => (result.failed > 0 ? 1 : 0),
  errors: {},
});

export const streamImportStatusLeaf = toLeaf(streamImportStatusCommand, {
  flags: {
    library: flag.string(
      "library",
      "Destination video library name or ID (defaults to the linked library)",
      { alias: "lib" },
    ),
    source: {
      ...flag.string(
        "source",
        "Source platform (defaults to the only one with a saved import)",
        { alias: "s" },
      ),
      choices: SOURCE_IDS,
    },
  },
});
