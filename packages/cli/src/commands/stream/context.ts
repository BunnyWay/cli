import { Effect } from "effect";
import { resolveConfig } from "@/config/index.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import type { GlobalArgs, OutputFormat } from "@/core/types.ts";
import type { VideoLibraryModel } from "./api.ts";
import { canPrompt, fromLegacy, orRefuse, refuse, spinning } from "./effect.ts";
import { resolveLibraryInteractive } from "./interactive.ts";
import {
  connectStreamLibrary,
  fetchVideo,
  fetchVideos,
  type StreamClient,
  type VideoModel,
  videoStatusLabel,
} from "./videos-api.ts";

export interface StreamLibraryContext {
  library: VideoLibraryModel;
  libraryId: number;
  client: StreamClient;
}

/**
 * The preamble every video, collection, caption, and paid command shares: resolve the library
 * (`--lib`, then the linked directory, then a picker), then open a Stream client authenticated
 * with that library's own API key.
 */
export const streamLibraryContext = (
  args: Pick<GlobalArgs, "profile" | "output" | "verbose" | "apiKey"> & {
    lib?: string;
    offerLink?: boolean;
    /** Destructive commands pass their --force so it disables the picker. */
    force?: boolean;
  },
) =>
  Effect.gen(function* () {
    const config = yield* fromLegacy(() =>
      resolveConfig(args.profile, args.apiKey, args.verbose),
    );
    const library = yield* resolveLibraryInteractive(args.lib, {
      output: args.output,
      offerLink: args.offerLink,
      force: args.force,
    });
    const client = yield* fromLegacy(() =>
      connectStreamLibrary(library, { config, verbose: args.verbose }),
    );
    return {
      library,
      libraryId: library.Id as number,
      client,
    } satisfies StreamLibraryContext;
  });

/**
 * Resolve a video by GUID, or let the person pick one from the library when no
 * reference is given. Never prompts unattended, under JSON or with `force`.
 */
export const resolveVideoInteractive = (
  client: StreamClient,
  libraryId: number,
  ref: string | undefined,
  opts: { output?: OutputFormat; force?: boolean } = {},
) =>
  Effect.gen(function* () {
    if (ref) {
      return yield* spinning("Resolving video...", () =>
        fetchVideo(client, libraryId, ref),
      );
    }

    if (opts.force || !(yield* canPrompt(opts.output))) {
      return yield* refuse(
        "A video is required.",
        "Pass the video GUID, which `bunny stream videos list` prints.",
      );
    }

    const videos = yield* spinning("Fetching videos...", () =>
      fetchVideos(client, libraryId),
    );
    if (videos.length === 0) {
      return yield* refuse(
        "No videos found in this library.",
        'Add one with "bunny stream videos upload <file>".',
      );
    }

    const prompt = yield* Prompt;
    const picked: VideoModel = yield* prompt
      .select({
        message: "Video:",
        choices: videos.map((video) => ({
          title: `${video.title} (${videoStatusLabel(video.status)})`,
          value: video,
        })),
      })
      .pipe(orRefuse("A video is required."));
    // The listing returns full video models, so the picked one needs no re-fetch.
    return picked;
  });
