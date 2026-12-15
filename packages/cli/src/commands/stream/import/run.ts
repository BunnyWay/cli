import {
  assertFolderSupported,
  DEFAULT_CONCURRENCY,
  DEFAULT_MIGRATION_TIMEOUT,
  DEFAULT_PROCESSING_TIMEOUT,
  DEFAULT_REQUEST_TIMEOUT,
  MAX_PRESIGNED_URL_TTL_SECONDS,
  MIN_PRESIGNED_URL_TTL_SECONDS,
  type SourcePlugin,
  stripAnsi,
} from "@bunny.net/stream-import";
import { Effect } from "effect";
import {
  canPrompt,
  confirmUnlessForced,
  fromLegacy,
  steered,
  stream,
  syncOutput,
} from "@/commands/stream/effect.ts";
import {
  cliImportError,
  withImportSource,
} from "@/commands/stream/import-setup.ts";
import { resolveConfig } from "@/config/index.ts";
import { flag } from "@/core/cli-spec/spec.ts";
import { bunny } from "@/core/colors.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { UserError } from "@/core/errors.ts";
import { formatBytes, formatDuration, formatKeyValue } from "@/core/format.ts";
import { toolContext } from "@/core/tool-context.ts";
import type { OutputFormat } from "@/core/types.ts";
import { toLeaf } from "@/root/native.ts";
import { extendToolContext } from "@/tools/index.ts";
import {
  type ImportPlan,
  type ImportRun,
  importPacing,
  importSize,
  MAX_PLAN_LIMIT,
  requireSource,
  SOURCE_IDS,
  SOURCES,
  streamImportPlan,
  streamImportRun,
} from "@/tools/stream/index.ts";
import { resolveImportLibrary } from "./library.ts";
import { pacingNotice, retryPacing, slowResumeFlags } from "./pacing.ts";

type Say = Effect.Effect.Success<typeof syncOutput>;

interface ImportArgs {
  library?: string;
  source?: string;
  folder?: string;
  dryRun?: boolean;
  resume?: boolean;
  wait?: boolean;
  force?: boolean;
  /** Undefined unless passed, so a large import can pick the source's gentler default. */
  concurrency?: number;
  delay?: number;
  bucket?: string;
  prefix?: string;
  urlTtl?: number;
  includeTs?: boolean;
  cleanFailed?: boolean;
  retryStalled?: boolean;
  requestTimeout?: number;
  processingTimeout?: number;
  videoTimeout?: number;
}

/**
 * The flag defaults, for callers that run the import without going through
 * the command line (`library create`). Concurrency, delay and request timeout are left
 * out on purpose: they depend on the import's size (see `importPacing`).
 */
export const IMPORT_FLAG_DEFAULTS = {
  videoTimeout: DEFAULT_MIGRATION_TIMEOUT / 1000,
  processingTimeout: DEFAULT_PROCESSING_TIMEOUT / 1000,
};

function assertRange(
  value: number | undefined,
  min: number,
  max: number,
  flag: string,
): void {
  if (value === undefined) return;
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new UserError(
      `${flag} must be an integer between ${min} and ${max}.`,
    );
  }
}

// Greedy word wrap with a hanging indent, so the help renderer leaves the lines alone.
function wrap(words: string[], indent: number, width = 78): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    if (line && indent + line.length + word.length + 1 > width) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines.map((l, i) => (i === 0 ? l : `${" ".repeat(indent)}${l}`));
}

/** The `--help` epilogue: each source's credential variables, generated from the registry so it cannot drift. */
export function credentialsHelp(): string {
  const width = Math.max(...SOURCE_IDS.map((id) => id.length)) + 2;
  const names = (fields: SourcePlugin["credentials"]) =>
    fields.map((f) => [f.env, ...(f.fallbackEnv ?? [])].join(" or "));
  const lines = SOURCES.flatMap((plugin) => {
    const required = names(plugin.credentials.filter((f) => f.required));
    const optional = names(plugin.credentials.filter((f) => !f.required));
    const words = [
      ...required.map((n, i) => (i < required.length - 1 ? `${n},` : n)),
      ...(optional.length
        ? [
            "(optional:",
            ...optional.map((n, i) =>
              i < optional.length - 1 ? `${n},` : `${n})`,
            ),
          ]
        : []),
    ];
    return `  ${plugin.id.padEnd(width)}${wrap(words, width + 2).join("\n")}`;
  });
  return [
    "Source credentials are read from these environment variables:",
    ...lines,
  ].join("\n");
}

function statusCommand(libraryId: number, source: string): string {
  return `bunny stream import status --library ${libraryId} --source ${source}`;
}

// Carries --include-ts, since a resume without it would rediscover the bucket without the .ts files and fail their entries.
function resumeCommand(
  result: ImportRun,
  library?: string,
  includeTs?: boolean,
): string {
  const id = result.library?.id ?? library;
  const flag = id === undefined ? "" : ` --library ${id}`;
  const folder = result.folder ? ` --folder ${result.folder}` : "";
  const ts = includeTs ? " --include-ts" : "";
  return `bunny stream import${flag} --source ${result.source}${folder}${ts} --resume`;
}

// Titles and spacing are for people; csv and markdown output stays pure table.
function decorated(output: OutputFormat): boolean {
  return output === "text" || output === "table";
}

function renderSummary(
  say: Say,
  plan: ImportPlan,
  sourceLabel: string,
  output: OutputFormat,
): void {
  const { library, summary } = plan;
  const entries = [
    { key: "Library", value: `${library.name} (${library.id})` },
    {
      key: "Source",
      value: `${sourceLabel}: ${summary.totalVideos} videos in ${summary.totalFolders} folders`,
    },
    { key: "Already imported", value: String(summary.alreadyMigrated) },
  ];
  if (summary.processingOnBunny > 0)
    entries.push({
      key: "Processing on Bunny",
      value: String(summary.processingOnBunny),
    });
  if (summary.failedOnBunny > 0)
    entries.push({
      key: "Failed on Bunny",
      value: `${summary.failedOnBunny} (will be imported again)`,
    });
  if (summary.failedForGoodList.length > 0)
    entries.push({
      key: "Cannot import",
      value: `${summary.failedForGoodList.length} (Bunny rejected them; --clean-failed tries again)`,
    });
  if (summary.stalledOnBunny > 0)
    entries.push({
      key: "Stalled on Bunny",
      value: String(summary.stalledOnBunny),
    });
  entries.push({ key: "To import", value: String(summary.newVideos) });
  if (summary.totalDuration > 0)
    entries.push({
      key: "Duration",
      value: formatDuration(summary.totalDuration),
    });
  if (summary.totalSize > 0)
    entries.push({ key: "Size", value: formatBytes(summary.totalSize) });

  if (decorated(output)) say.log(bunny.bold(`${sourceLabel} to Bunny Stream`));
  say.log(formatKeyValue(entries, output));
  if (decorated(output)) say.log("");
  if (summary.unsupportedList.length > 0) {
    say.warn(
      `${summary.unsupportedList.length} videos are beyond Bunny's limits and will fail:`,
    );
    for (const video of summary.unsupportedList)
      say.warn(`  - ${stripAnsi(video.name)}: ${video.reason}`);
    if (decorated(output)) say.log("");
  }
}

/** The dry-run plan: every video that would be imported, grouped by the collection it would land in. */
function renderPlan(say: Say, { summary }: ImportPlan): void {
  const byFolder = new Map<string | null, string[]>();
  for (const video of summary.newVideosList) {
    const list = byFolder.get(video.folder) ?? [];
    list.push(video.name);
    byFolder.set(video.folder, list);
  }

  say.log(bunny.bold("Import plan"));
  for (const [folder, names] of byFolder) {
    say.log(
      `${stripAnsi(folder ?? "(no collection)")} (${names.length} videos)`,
    );
    for (const name of names) say.log(`  - ${stripAnsi(name)}`);
  }
  if (summary.newVideos > summary.newVideosList.length) {
    say.log(`...and ${summary.newVideos - summary.newVideosList.length} more.`);
  }
  if (summary.alreadyMigrated > 0) {
    say.log("");
    say.log(`${summary.alreadyMigrated} already imported, skipped.`);
  }
}

function renderResult(
  say: Say,
  result: ImportRun,
  output: OutputFormat,
  libraryArg?: string,
  includeTs?: boolean,
): void {
  const { library, failed } = result;
  const libraryName = library?.name ?? "the library";

  for (const warning of result.warnings) say.warn(warning);
  if (decorated(output)) say.log("");
  if (result.status === "paused") {
    say.warn(
      `Import interrupted: ${result.queued} videos queued so far into ${libraryName}.`,
    );
  } else if (result.waited) {
    if (decorated(output)) say.log(bunny.bold("Import complete"));
    say.log(
      formatKeyValue(
        [
          { key: "Completed", value: String(result.completed) },
          { key: "Failed", value: String(failed.length) },
          { key: "Elapsed", value: formatDuration(result.elapsedMs / 1000) },
        ],
        output,
      ),
    );
  } else if (result.processing > 0) {
    say.success(
      `Queued ${result.processing} videos into ${libraryName}. Bunny is fetching and encoding them now.`,
    );
    if (library)
      say.info(
        `Check progress with ${bunny(statusCommand(library.id, result.source))}`,
      );
  }

  if (failed.length > 0) {
    say.log("");
    for (const m of failed) say.error(`${stripAnsi(m.name)}: ${m.error}`);
  }
  const missing = failed.filter((f) => f.missingAtSource).length;
  const givenUp = failed.filter((f) => !f.retryable).length - missing;
  if (givenUp > 0)
    say.info(
      `${givenUp} cannot be retried as they are: Bunny rejected them or they failed 3 times. Add --clean-failed to delete their copies and try again.`,
    );
  if (missing > 0)
    say.info(
      `${missing} are no longer listed at the source. Restore them there, then add --clean-failed to try again.`,
    );
  const rejected = failed.filter((f) => f.sourceRejected);
  if (rejected.length > 0) {
    // Retrying at the same pace usually fails the same way.
    say.warn(
      `${rejected.length} failed to import. Try slowing down the import using delay or concurrency.`,
    );
    say.info(
      `Wait a while, then resume more slowly: ${bunny(`${resumeCommand(result, libraryArg, includeTs)}${slowResumeFlags(rejected, result.pacing)}`)}`,
    );
  } else if (failed.length > givenUp + missing || result.status === "paused")
    say.info(
      `Resume with ${bunny(resumeCommand(result, libraryArg, includeTs))}`,
    );
}

/** Argument errors that should not wait on a library lookup or a credential check. */
function validate(args: ImportArgs): void {
  assertRange(args.concurrency, 1, 20, "--concurrency");
  if (
    args.delay !== undefined &&
    (!Number.isFinite(args.delay) || args.delay < 0 || args.delay > 600)
  )
    throw new UserError("--delay must be between 0 and 600 seconds.");
  assertRange(args.requestTimeout, 1, 3600, "--request-timeout");
  assertRange(args.videoTimeout, 60, 86400, "--video-timeout");
  assertRange(args.processingTimeout, 60, 86400, "--processing-timeout");
  assertRange(
    args.urlTtl,
    MIN_PRESIGNED_URL_TTL_SECONDS,
    MAX_PRESIGNED_URL_TTL_SECONDS,
    "--url-ttl",
  );
  if (args.source)
    assertFolderSupported(requireSource(args.source), args.folder);
}

/** Run `work` with Ctrl-C aborting `controller`, so the tool stops cleanly and returns what it has done. */
async function abortable<T>(
  controller: AbortController,
  work: () => Promise<T>,
): Promise<T> {
  const interrupt = () => controller.abort();
  process.once("SIGINT", interrupt);
  try {
    return await work();
  } finally {
    process.off("SIGINT", interrupt);
  }
}

/** What one run ended with: a plan that stopped before importing, a cancel, or the import's result. */
type Outcome =
  | { readonly kind: "plan"; readonly document: unknown }
  | { readonly kind: "cancelled" }
  | { readonly kind: "run"; readonly result: ImportRun };

export const streamImportRunCommand = stream.nativeFlow<ImportArgs>()({
  command: "import",
  describe: "Import videos into a Stream library.",
  examples: [
    [
      "$0 stream import --source vimeo",
      "Interactive: prompts for anything missing",
    ],
    [
      "$0 stream import --library 12345 --source vimeo --dry-run",
      "Show the plan without importing",
    ],
    [
      "$0 stream import --library 12345 --source s3 --bucket my-videos --prefix 2024/ --force",
      "Unattended S3 import; credentials from the environment",
    ],
    [
      "$0 stream import --library 12345 --source vimeo --wait",
      "Stay until Bunny has encoded every video",
    ],
    [
      "$0 stream import --source vimeo --resume",
      "Continue an interrupted import",
    ],
    [
      "$0 stream import --library 12345 --source vimeo --folder 67890 --concurrency 10",
      "Import one folder, ten videos at a time",
    ],
    [
      "$0 stream import --library 12345 --source s3 --include-ts --url-ttl 86400",
      "Import .ts files too, with pre-signed URLs valid for a day",
    ],
    [
      "$0 stream import --source vimeo --resume --clean-failed --retry-stalled",
      "Retry failed and zero-byte videos from the last run",
    ],
    [
      "$0 stream import --library 12345 --source vimeo --wait --processing-timeout 7200",
      "Give each encode up to two hours",
    ],
    [
      "$0 stream import --library 12345 --source vimeo --request-timeout 120 --video-timeout 10800",
      "Raise the timeouts for a slow source or large files",
    ],
  ],
  epilogue: credentialsHelp(),
  run: (args) =>
    Effect.gen(function* () {
      const { output } = args;
      yield* fromLegacy(() => validate(args));
      const config = yield* fromLegacy(() =>
        resolveConfig(args.profile, args.apiKey, args.verbose),
      );
      const controller = new AbortController();
      const baseCtx = toolContext(config, {
        verbose: args.verbose,
        signal: controller.signal,
      });
      const say = yield* syncOutput;

      const library = yield* resolveImportLibrary(baseCtx, args.library, {
        output,
        offerLink: !args.dryRun,
        offerCreate: !args.dryRun && !args.resume,
      });
      const targetFor = (source: string) => ({
        library: String(library.id),
        source,
        folder: args.folder,
        resume: args.resume,
        bucket: args.bucket,
        prefix: args.prefix,
        urlTtl: args.urlTtl,
        includeTs: args.includeTs,
        cleanFailed: args.cleanFailed,
        retryStalled: args.retryStalled,
        requestTimeout: args.requestTimeout,
      });
      const dryRun = Boolean(args.dryRun);
      // The CLI is not a model context, so its lists go up to the tool's maximum.
      const {
        plugin,
        env,
        result: plan,
      } = yield* withImportSource(
        baseCtx,
        args,
        output,
        "Resolving video library...",
        (stepCtx, plugin) =>
          streamImportPlan.invoke(stepCtx, {
            ...targetFor(plugin.id),
            concurrency: args.concurrency,
            delay: args.delay,
            limit: MAX_PLAN_LIMIT,
          }),
      );
      const target = targetFor(plugin.id);
      const { summary } = plan;
      if (plan.folderFromSavedRun)
        say.info(`Resuming the import of folder ${plan.folder}.`);
      // Sized to this import: a large one from a source with a large-library profile is paced unless the flags say otherwise.
      const pacing = importPacing(
        plugin,
        importSize(summary, args.resume),
        args,
      );

      // Every exit before the run prints this one shape; `outcome` says which exit it was.
      const planned = (
        outcome: "no_videos" | "nothing_new" | "dry_run",
      ): Outcome => ({
        kind: "plan",
        document: {
          outcome,
          library: plan.library,
          source: plan.source,
          folder: plan.folder,
          dryRun,
          truncated: plan.truncated,
          summary,
          pacing: plan.pacing,
        },
      });

      if (output !== "json") renderSummary(say, plan, plugin.label, output);

      if (summary.totalVideos === 0) {
        if (output !== "json") say.warn(`No videos found at ${plugin.label}.`);
        return planned("no_videos");
      }

      // Nothing to hand over: either it is all done, or Bunny is still working and only --wait has a reason to stay.
      if (
        summary.newVideos === 0 &&
        !(args.wait && summary.processingOnBunny > 0)
      ) {
        if (output !== "json") {
          if (summary.processingOnBunny > 0) {
            say.info(
              `Nothing new to import; ${summary.processingOnBunny} videos are still processing on Bunny.`,
            );
            say.info(
              `Check progress with ${bunny(statusCommand(library.id, plugin.id))}, or re-run with --wait.`,
            );
          } else if (summary.failedForGoodList.length > 0) {
            say.info(
              `Nothing new to import; Bunny rejected ${summary.failedForGoodList.length} videos. Re-run with --clean-failed to delete their copies and try again.`,
            );
          } else say.success("Everything is already imported.");
        }
        return planned("nothing_new");
      }

      if (output !== "json") {
        const notice = pacingNotice(pacing, args, summary.newVideos);
        for (const line of notice.warn) say.warn(line);
        for (const line of notice.info) say.dim(line);
      }

      if (dryRun) {
        if (output !== "json") {
          renderPlan(say, plan);
          say.log("");
          say.info("Dry run. Remove --dry-run to import for real.");
        }
        return planned("dry_run");
      }

      if (summary.newVideos > 0) {
        const deleting =
          args.cleanFailed || args.retryStalled
            ? ", deleting their failed or stuck Bunny copies first"
            : "";
        const confirmed = yield* confirmUnlessForced(
          { force: args.force, output },
          {
            message: `Importing ${summary.newVideos} videos needs a confirmation prompt.`,
            hint: "Re-run with --force to import without a prompt, or --dry-run to only show the plan.",
          },
          `Import ${summary.newVideos} videos into ${library.name}${deleting}?`,
        );
        if (!confirmed) {
          say.log("Cancelled.");
          return { kind: "cancelled" } satisfies Outcome;
        }
      }

      const runCtx = extendToolContext(baseCtx, { env });
      let input: Parameters<typeof streamImportRun.invoke>[1] | undefined = {
        ...target,
        concurrency: pacing.concurrency,
        delay: pacing.delay,
        requestTimeout: pacing.requestTimeout,
        wait: args.wait,
        videoTimeout: args.videoTimeout,
        processingTimeout: args.processingTimeout,
        expectedCount: summary.newVideos > 0 ? summary.newVideos : undefined,
      };
      let result: ImportRun | undefined;
      while (input !== undefined) {
        const passInput = input;
        // Uninterruptible, so a Ctrl-C lets the tool stop and its partial result print before the command exits 130.
        result = yield* Effect.uninterruptible(
          Effect.gen(function* () {
            const passed: ImportRun = yield* steered(
              "Importing...",
              (relabel) =>
                abortable(controller, () =>
                  streamImportRun.invoke(
                    extendToolContext(runCtx, { onProgress: relabel }),
                    passInput,
                  ),
                ).catch((error) => {
                  throw cliImportError(error) ?? error;
                }),
            );
            if (output !== "json")
              renderResult(say, passed, output, args.library, args.includeTs);
            else if (controller.signal.aborted)
              say.log(JSON.stringify(runDocument(passed), null, 2));
            return passed;
          }),
        );
        input = undefined;
        // An interrupted run is never offered again.
        if (controller.signal.aborted || output === "json") break;
        const retryable = result.failed.filter((f) => f.retryable).length;
        if (retryable === 0 || args.force || !(yield* canPrompt(output))) break;
        // Fetches failed at this pace, or the run slowed itself down, so a retry goes one at a time with a wider gap.
        const slower =
          result.failed.some((f) => f.retryable && f.sourceRejected) ||
          result.pacing.finalDelay > result.pacing.delay
            ? retryPacing(result.pacing)
            : undefined;
        const prompt = yield* Prompt;
        const retry = yield* prompt.offer({
          message: slower
            ? `${retryable} videos failed. Retry them now, more slowly (one at a time, ${slower.delay}s apart)?`
            : `${retryable} videos failed. Retry them now?`,
        });
        if (retry)
          input = {
            ...passInput,
            ...slower,
            resume: true,
            expectedCount: undefined,
          };
      }
      return { kind: "run", result: result as ImportRun } satisfies Outcome;
    }),
  json: (outcome) =>
    outcome.kind === "plan"
      ? outcome.document
      : outcome.kind === "run"
        ? runDocument(outcome.result)
        : null,
  exitCode: (outcome) =>
    outcome.kind === "run" && outcome.result.failed.length > 0 ? 1 : 0,
  errors: {},
});

function runDocument(result: ImportRun) {
  return {
    outcome: result.status === "paused" ? "paused" : "imported",
    ...result,
  };
}

/** The run's flags; `import/index.ts` reads which take a value. */
export const IMPORT_RUN_FLAGS = {
  library: flag.string(
    "library",
    "Destination video library name or ID (defaults to the linked library)",
    { alias: "lib" },
  ),
  source: {
    ...flag.string("source", "Source platform", { alias: "s" }),
    choices: SOURCE_IDS,
  },
  folder: flag.string(
    "folder",
    "Import one source folder only (sources with folders)",
  ),
  dryRun: flag.boolean(
    "dry-run",
    "Show what would be imported without changing anything",
  ),
  resume: flag.boolean(
    "resume",
    "Continue the saved import for this source and library",
  ),
  wait: flag.boolean(
    "wait",
    "Stay until Bunny has encoded every video (default: return once they are queued)",
  ),
  force: flag.boolean("force", "Skip the confirmation prompt", { alias: "f" }),
  concurrency: flag.number(
    "concurrency",
    `Videos to hand to Bunny in parallel (1-20; default ${DEFAULT_CONCURRENCY}, lower for a large Vimeo import)`,
    { alias: "c" },
  ),
  delay: flag.number(
    "delay",
    "Seconds between starting two videos (0-600; default 0, 10 for a large Vimeo import). Slows the import down",
  ),
  bucket: flag.string("bucket", "S3 bucket override"),
  prefix: flag.string("prefix", "S3 prefix override"),
  urlTtl: flag.number(
    "url-ttl",
    `S3 pre-signed URL lifetime in seconds (${MIN_PRESIGNED_URL_TTL_SECONDS}-${MAX_PRESIGNED_URL_TTL_SECONDS})`,
  ),
  includeTs: flag.boolean(
    "include-ts",
    "S3: import .ts files too (off by default: HLS buckets hold thousands of segments)",
  ),
  cleanFailed: flag.boolean(
    "clean-failed",
    "Delete failed Bunny copies before importing again, and retry videos Bunny rejected",
  ),
  retryStalled: flag.boolean(
    "retry-stalled",
    "Delete and import again videos stuck at zero bytes on Bunny (see `status`)",
  ),
  requestTimeout: flag.number(
    "request-timeout",
    `Seconds before one HTTP request gives up (1-3600; default ${DEFAULT_REQUEST_TIMEOUT / 1000}, 120 for a large Vimeo import)`,
  ),
  videoTimeout: {
    ...flag.number(
      "video-timeout",
      "Seconds before one video's hand-off to Bunny, or its encode wait with --wait, gives up (60-86400)",
    ),
    default: IMPORT_FLAG_DEFAULTS.videoTimeout,
  },
  processingTimeout: {
    ...flag.number(
      "processing-timeout",
      "With --wait: seconds to wait for Bunny to encode one video; raises --video-timeout when larger (60-86400)",
    ),
    default: IMPORT_FLAG_DEFAULTS.processingTimeout,
  },
};

export const streamImportRunLeaf = toLeaf(streamImportRunCommand, {
  flags: IMPORT_RUN_FLAGS,
});
