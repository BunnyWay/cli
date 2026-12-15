import { Effect } from "effect";
import { deleteVideoCaption } from "@/commands/stream/caption-api.ts";
import {
  resolveVideoInteractive,
  streamLibraryContext,
} from "@/commands/stream/context.ts";
import {
  canPrompt,
  confirmUnlessForced,
  fromLegacy,
  refuse,
  spinning,
  stream,
} from "@/commands/stream/effect.ts";
import type { VideoModel } from "@/commands/stream/videos-api.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import type { OutputFormat } from "@/core/types.ts";
import { toLeaf } from "@/root/native.ts";
import { captionLanguage, languageRequired } from "./add.ts";

interface CaptionRemoveArgs {
  video?: string;
  lang?: string;
  lib?: string;
  force?: boolean;
}

const REMOVE_USAGE = "bunny stream videos captions remove <video> <lang>";

const requireLanguage = () =>
  fromLegacy((): never => {
    throw languageRequired(REMOVE_USAGE);
  });

/**
 * The caption language to remove: the argument, else picked from the video's
 * caption tracks; undefined when the pick is cancelled. Never prompts unattended or under --force.
 */
export const captionLanguageToRemove = (
  video: Pick<VideoModel, "title" | "captions">,
  lang: string | undefined,
  opts: { output?: OutputFormat; force?: boolean },
) =>
  Effect.gen(function* () {
    if (lang) return yield* fromLegacy(() => captionLanguage(lang));
    if (opts.force || !(yield* canPrompt(opts.output)))
      return yield* requireLanguage();

    const tracks = (video.captions ?? []).filter((c) => c.srclang);
    if (tracks.length === 0)
      return yield* refuse(`${video.title} has no captions to remove.`);
    const prompt = yield* Prompt;
    return yield* prompt
      .select({
        message: "Captions to remove:",
        choices: tracks.map((track) => ({
          title: track.label
            ? `${track.srclang} (${track.label})`
            : `${track.srclang}`,
          value: track.srclang as string | undefined,
        })),
      })
      .pipe(
        Effect.catchTag("PromptUnanswered", () => Effect.succeed(undefined)),
      );
  });

export const streamCaptionRemoveCommand =
  stream.nativeFlow<CaptionRemoveArgs>()({
    command: "remove [video] [lang]",
    aliases: ["delete", "rm"],
    describe: "Remove the captions for one language.",
    examples: [
      [
        "$0 stream videos captions remove 1a2b3c4d-... en",
        "Remove the English captions",
      ],
      [
        "$0 stream videos captions remove 1a2b3c4d-... en --force",
        "Skip confirmation",
      ],
      ["$0 stream videos captions remove", "Pick the video, then the language"],
      [
        "$0 stream videos captions remove 1a2b3c4d-... en --lib 12345",
        "A video in a specific library",
      ],
    ],
    run: ({ video: ref, lang, lib, force, profile, output, verbose, apiKey }) =>
      Effect.gen(function* () {
        // Validate a given code before any network call.
        if (lang) yield* fromLegacy(() => captionLanguage(lang));
        else if (force || !(yield* canPrompt(output)))
          return yield* requireLanguage();

        // Destructive, so --force disables the library picker too.
        const { client, libraryId } = yield* streamLibraryContext({
          lib,
          profile,
          output,
          verbose,
          apiKey,
          force,
        });
        const video = yield* resolveVideoInteractive(client, libraryId, ref, {
          output,
          force,
        });

        const out = yield* Output;
        const srclang = yield* captionLanguageToRemove(video, lang, {
          output,
          force,
        });
        if (!srclang) {
          yield* out.log("Cancelled.");
          return null;
        }

        const confirmed = yield* confirmUnlessForced(
          { force, output },
          {
            message: `Removing the ${srclang} captions needs a confirmation prompt.`,
            hint: "Re-run with --force to remove them non-interactively.",
          },
          `Remove the ${srclang} captions from ${video.title}?`,
        );
        if (!confirmed) {
          yield* out.log("Cancelled.");
          return null;
        }

        yield* spinning(`Removing ${srclang} captions...`, () =>
          deleteVideoCaption(client, libraryId, video.guid, srclang),
        );

        if (output !== "json")
          yield* out.success(
            `Removed the ${srclang} captions from ${video.title}.`,
          );
        return { id: video.guid, title: video.title, srclang, removed: true };
      }),
    json: (result) => result,
    errors: {},
  });

export const streamCaptionRemoveLeaf = toLeaf(streamCaptionRemoveCommand, {
  positionals: {
    video: positional.string(
      "video",
      "Video GUID (see `bunny stream videos list`; prompts if omitted)",
    ),
    lang: positional.string(
      "lang",
      "Language code of the captions to remove (prompts if omitted)",
    ),
  },
  flags: {
    lib: flag.string(
      "lib",
      "Video library ID (defaults to the linked library)",
      { alias: "library" },
    ),
    force: flag.boolean("force", "Skip confirmation prompt", { alias: "f" }),
  },
});
