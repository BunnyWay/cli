import { Effect } from "effect";
import {
  canPrompt,
  orRefuse,
  refuse,
  spinning,
} from "@/commands/stream/effect.ts";
import { maybeLinkLibrary } from "@/commands/stream/interactive.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { loadManifest } from "@/core/manifest.ts";
import type { OutputFormat } from "@/core/types.ts";
import type { ToolContext } from "@/tools/index.ts";
import {
  type LibrarySummary,
  streamLibrariesList,
  streamLibrariesResolve,
} from "@/tools/stream/index.ts";
import { STREAM_MANIFEST, type StreamLibraryManifest } from "../constants.ts";

/**
 * Resolve a library for the tool-backed `library` subcommands (`player`,
 * `security`): explicit name or ID, then the linked directory, then a picker.
 * Every lookup goes through `src/tools/`.
 */
export const resolveLibraryRef = (
  ctx: ToolContext,
  ref: string | undefined,
  opts: { output?: OutputFormat; force?: boolean; offerLink?: boolean } = {},
) =>
  Effect.gen(function* () {
    if (ref) {
      return yield* spinning("Resolving video library...", () =>
        streamLibrariesResolve.invoke(ctx, { library: ref }),
      );
    }

    // A library linked via `bunny stream libraries link` stands in for an explicit ref, even unattended.
    const manifest = loadManifest<StreamLibraryManifest>(STREAM_MANIFEST);
    if (manifest.id) {
      const id = manifest.id;
      return yield* spinning("Loading linked video library...", () =>
        streamLibrariesResolve.invoke(ctx, { library: String(id) }),
      );
    }

    if (opts.force || !(yield* canPrompt(opts.output))) {
      return yield* refuse(
        "A library is required.",
        "Pass a library name or ID, or link one with `bunny stream libraries link`.",
      );
    }

    const libraries = yield* spinning("Fetching video libraries...", () =>
      streamLibrariesList.invoke(ctx, {}),
    );
    if (libraries.length === 0) {
      return yield* refuse(
        "No video libraries found.",
        'Create one with "bunny stream libraries create <name>".',
      );
    }

    const prompt = yield* Prompt;
    const picked: LibrarySummary = yield* prompt
      .select({
        message: "Video library:",
        choices: libraries.map((lib) => ({ title: lib.name, value: lib })),
      })
      .pipe(orRefuse("A library is required."));

    if (opts.offerLink)
      yield* maybeLinkLibrary({ Id: picked.id, Name: picked.name });
    return picked;
  });
