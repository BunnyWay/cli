import { Effect } from "effect";
import {
  STREAM_MANIFEST,
  type StreamLibraryManifest,
} from "@/commands/stream/constants.ts";
import {
  canPrompt,
  orRefuse,
  refuse,
  spinning,
} from "@/commands/stream/effect.ts";
import { maybeLinkLibrary } from "@/commands/stream/interactive.ts";
import { resolveReplicationRegions } from "@/commands/stream/library/replication-regions.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { loadManifest } from "@/core/manifest.ts";
import type { OutputFormat } from "@/core/types.ts";
import type { ToolContext } from "@/tools/index.ts";
import {
  type StreamLibrary,
  streamLibrariesCreate,
  streamLibrariesList,
  streamLibrariesResolve,
} from "@/tools/stream/index.ts";

const chooseNewLibrary = (existing: number, offerCreate: boolean | undefined) =>
  Effect.gen(function* () {
    if (!offerCreate) return false;
    if (existing === 0) return true;
    const prompt = yield* Prompt;
    const mode = yield* prompt
      .select({
        message: "Import into:",
        choices: [
          { title: "A new video library", value: "new" as const },
          { title: "An existing video library", value: "existing" as const },
        ],
        initial: 0,
      })
      .pipe(orRefuse("A video library is required."));
    return mode === "new";
  });

const pickLibrary = (libraries: StreamLibrary[]) =>
  Effect.gen(function* () {
    if (libraries.length === 0) {
      return yield* refuse(
        "No video libraries found.",
        'Create one with "bunny stream libraries create <name>".',
      );
    }
    const prompt = yield* Prompt;
    return yield* prompt
      .select({
        message: "Video library:",
        choices: libraries.map((lib) => ({ title: lib.name, value: lib })),
      })
      .pipe(orRefuse("A video library is required."));
  });

const createImportLibrary = (
  ctx: ToolContext,
  output: OutputFormat | undefined,
) =>
  Effect.gen(function* () {
    const prompt = yield* Prompt;
    const value = yield* prompt
      .text({ message: "Name for the new video library:" })
      .pipe(orRefuse("A library name is required."));
    const name = value.trim();
    if (!name) return yield* refuse("A library name is required.");

    const regions = yield* resolveReplicationRegions(undefined, output);
    const library = yield* spinning("Creating video library...", () =>
      streamLibrariesCreate.invoke(ctx, { name, regions }),
    );
    const out = yield* Output;
    yield* out.success(
      `Created video library ${library.name} (ID: ${library.id}).`,
    );
    return library;
  });

/** The library an import goes into: a name or ID, the linked directory, else picked or created when a person is there. */
export const resolveImportLibrary = (
  ctx: ToolContext,
  ref: string | undefined,
  opts: {
    output?: OutputFormat;
    offerLink?: boolean;
    offerCreate?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    if (ref) {
      return yield* spinning("Resolving video library...", () =>
        streamLibrariesResolve.invoke(ctx, { library: ref }),
      );
    }

    // A linked library stands in for an explicit ref, even unattended.
    const manifest = loadManifest<StreamLibraryManifest>(STREAM_MANIFEST);
    if (manifest.id) {
      const linkedId = manifest.id;
      return yield* spinning("Loading linked video library...", () =>
        streamLibrariesResolve.invoke(ctx, { library: String(linkedId) }),
      );
    }

    if (!(yield* canPrompt(opts.output))) {
      return yield* refuse(
        "A video library is required.",
        "Pass --library <name|id>, or link one with `bunny stream libraries link`.",
      );
    }

    const libraries = yield* spinning("Fetching video libraries...", () =>
      streamLibrariesList.invoke(ctx, {}),
    );
    const library: StreamLibrary = (yield* chooseNewLibrary(
      libraries.length,
      opts.offerCreate,
    ))
      ? yield* createImportLibrary(ctx, opts.output)
      : yield* pickLibrary(libraries);
    // The picker only runs interactively, so the link offer can't taint machine output.
    if (opts.offerLink)
      yield* maybeLinkLibrary({ Id: library.id, Name: library.name });
    return library;
  });
