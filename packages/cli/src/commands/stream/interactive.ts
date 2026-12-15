import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { loadManifest, saveManifest } from "@/core/manifest.ts";
import type { OutputFormat } from "@/core/types.ts";
import {
  fetchLibraries,
  fetchLibrary,
  resolveLibrary,
  type VideoLibraryModel,
} from "./api.ts";
import { STREAM_MANIFEST, type StreamLibraryManifest } from "./constants.ts";
import { canPrompt, orRefuse, refuse } from "./effect.ts";

/** Write `.bunny/stream.json` pointing at the library. */
export function writeStreamManifest(
  library: Pick<VideoLibraryModel, "Id" | "Name">,
): void {
  saveManifest<StreamLibraryManifest>(STREAM_MANIFEST, {
    id: library.Id ?? 0,
    name: library.Name ?? undefined,
  });
}

/** Offer to remember a library picked from the prompt; a no-op if the person declines. */
export const maybeLinkLibrary = (
  library: Pick<VideoLibraryModel, "Id" | "Name">,
) =>
  Effect.gen(function* () {
    const prompt = yield* Prompt;
    const link = yield* prompt.offer({
      message: `Link this directory to ${library.Name}?`,
    });
    if (!link) return;
    writeStreamManifest(library);
    const output = yield* Output;
    yield* output.success(
      `Linked this directory to video library ${library.Name}.`,
    );
  });

/**
 * Resolve a video library by name or ID, then the linked directory, then a
 * picker. With `offerLink`, a picked library is offered as this directory's
 * link; `ignoreManifest` always picks. Never prompts unattended, under JSON or
 * with `force`: it refuses instead.
 */
export const resolveLibraryInteractive = (
  ref: string | undefined,
  opts: {
    output?: OutputFormat;
    force?: boolean;
    offerLink?: boolean;
    ignoreManifest?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    if (ref) {
      return yield* Progress.step("Resolving video library...")(
        resolveLibrary(ref),
      );
    }

    // A library linked via `bunny stream libraries link` stands in for an explicit ref, even unattended.
    if (!opts.ignoreManifest) {
      const manifest = loadManifest<StreamLibraryManifest>(STREAM_MANIFEST);
      if (manifest.id) {
        const id = manifest.id;
        return yield* Progress.step("Loading linked video library...")(
          fetchLibrary(id),
        );
      }
    }

    if (opts.force || !(yield* canPrompt(opts.output))) {
      return yield* refuse(
        "A library is required.",
        "Pass a library name or ID, use --lib where applicable, or link one with `bunny stream libraries link`.",
      );
    }

    const libraries = yield* Progress.step("Fetching video libraries...")(
      fetchLibraries,
    );
    if (libraries.length === 0) {
      return yield* refuse(
        "No video libraries found.",
        'Create one with "bunny stream libraries create <name>".',
      );
    }

    const prompt = yield* Prompt;
    const id = yield* prompt
      .select({
        message: "Video library:",
        choices: libraries.map((lib) => ({
          title: lib.Name ?? "",
          value: lib.Id ?? 0,
        })),
      })
      .pipe(orRefuse("A library is required."));

    const library = yield* Progress.step("Loading video library...")(
      fetchLibrary(id),
    );
    // The picker only runs interactively, so the link offer can't taint machine output.
    if (opts.offerLink) yield* maybeLinkLibrary(library);
    return library;
  });
