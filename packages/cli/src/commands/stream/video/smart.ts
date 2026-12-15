import { Effect } from "effect";
import {
  resolveVideoInteractive,
  streamLibraryContext,
} from "@/commands/stream/context.ts";
import {
  canPrompt,
  fromLegacy,
  refuse,
  spinning,
  stream,
} from "@/commands/stream/effect.ts";
import {
  AUTO_CAPTION_HINT,
  captionLanguages,
  resolveSmartSource,
} from "@/commands/stream/smart-source.ts";
import {
  hasCaptions,
  offerTranscription,
} from "@/commands/stream/smart-transcribe.ts";
import {
  type SmartGenerateModel,
  smartGenerateVideo,
  transcribeVideo,
} from "@/commands/stream/videos-api.ts";
import { flag } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { UserError } from "@/core/errors.ts";
import { toLeaf } from "@/root/native.ts";
import { forceFlag, libFlag, videoPositional } from "./specs.ts";

interface SmartArgs {
  video?: string;
  lib?: string;
  title?: boolean;
  description?: boolean;
  chapters?: boolean;
  moments?: boolean;
  sourceLanguage?: string;
  transcribe?: boolean;
  force?: boolean;
}

/**
 * The generation request, requiring at least one thing to generate.
 *
 * The API would accept an all-false body and do nothing, which bills nothing but
 * reads as success, so it is refused here.
 */
export function smartGenerateBody(args: SmartArgs): SmartGenerateModel {
  const body: SmartGenerateModel = {};
  if (args.title) body.generateTitle = true;
  if (args.description) body.generateDescription = true;
  if (args.chapters) body.generateChapters = true;
  if (args.moments) body.generateMoments = true;

  if (Object.keys(body).length === 0) {
    throw new UserError(
      "Nothing to generate.",
      "Pass at least one of --title, --description, --chapters, --moments.",
    );
  }

  const source = args.sourceLanguage?.trim();
  if (source) body.sourceLanguage = source;
  return body;
}

export const streamVideoSmartCommand = stream.nativeFlow<SmartArgs>()({
  command: "smart [video]",
  describe:
    "Generate a title, description, chapters, or moments from a video's transcript (paid).",
  examples: [
    [
      "$0 stream videos smart 1a2b3c4d-... --title --description",
      "Generate a title and description",
    ],
    [
      "$0 stream videos smart 1a2b3c4d-... --chapters --moments",
      "Generate chapters and moments",
    ],
    [
      "$0 stream videos smart 1a2b3c4d-... --chapters --source-language de --lib 12345",
      "Generate from the German captions of a video in a specific library",
    ],
    [
      "$0 stream videos smart 1a2b3c4d-... --chapters --transcribe",
      "Transcribe a captionless video first (billed per language-minute)",
    ],
    [
      "$0 stream videos smart 1a2b3c4d-... --title --force",
      "Never fall back to a picker; the library and video must be named",
    ],
  ],

  run: (args) =>
    Effect.gen(function* () {
      const {
        video: ref,
        lib,
        force,
        transcribe,
        profile,
        output,
        verbose,
        apiKey,
      } = args;
      const body = yield* fromLegacy(() => smartGenerateBody(args));

      // --force is picker-only here, so a paid run never targets a guessed video.
      const { client, library, libraryId } = yield* streamLibraryContext({
        lib,
        profile,
        output,
        verbose,
        apiKey,
        offerLink: true,
        force,
      });
      const video = yield* resolveVideoInteractive(client, libraryId, ref, {
        output,
        force,
      });
      const out = yield* Output;

      // No transcript: offer to transcribe first; the same generate flags ride on the transcribe request.
      if (!hasCaptions(video)) {
        const settings = yield* offerTranscription(video, library, body, {
          output,
          transcribe,
        });
        if (!settings) {
          yield* out.info(
            `Nothing was sent. Add captions you already have with "bunny stream videos captions add", then re-run.`,
          );
          return null;
        }
        const status = yield* spinning("Queueing transcription...", () =>
          transcribeVideo(client, libraryId, video.guid, settings),
        );
        if (output !== "json")
          yield* out.success(
            `Queued transcription for ${video.title}; the requested fields are generated from the new transcript.`,
          );
        return {
          id: video.guid,
          title: video.title,
          queued: true,
          transcribing: true,
          ...settings,
          ...status,
        };
      }

      // The API matches sourceLanguage exactly and otherwise takes the first track, so pick the track here.
      const source = resolveSmartSource(
        captionLanguages(video),
        args.sourceLanguage,
      );
      if ("choose" in source) {
        if (force || !(yield* canPrompt(output))) {
          return yield* refuse(
            `${video.title} has captions in several languages: ${source.choose.join(", ")}.`,
            `Pick the transcript to use with --source-language, e.g. --source-language ${source.choose[0]}. ${AUTO_CAPTION_HINT}`,
          );
        }
        const prompt = yield* Prompt;
        const language = yield* prompt
          .select({
            message: "Captions to generate from:",
            choices: source.choose.map((code) => ({
              title: code,
              value: code,
            })),
          })
          .pipe(Effect.orElseSucceed(() => undefined));
        if (!language) {
          yield* out.log("Cancelled.");
          return null;
        }
        body.sourceLanguage = language;
      } else {
        body.sourceLanguage = source.language;
        if (output !== "json" && source.reason === "matched") {
          yield* out.dim(
            `No ${args.sourceLanguage?.trim()} captions; using ${source.language} instead.`,
          );
        }
      }

      const status = yield* spinning("Queueing smart generation...", () =>
        smartGenerateVideo(client, libraryId, video.guid, body),
      );
      if (output !== "json") {
        yield* out.success(`Queued smart generation for ${video.title}.`);
        yield* out.dim(
          "Results land on the video itself; `bunny stream videos show --output json` carries the per-feature status while it runs.",
        );
      }
      return {
        id: video.guid,
        title: video.title,
        queued: true,
        ...body,
        ...status,
      };
    }),
  json: (document) => document,
  errors: {},
});

export const streamVideoSmartLeaf = toLeaf(streamVideoSmartCommand, {
  positionals: { video: videoPositional },
  flags: {
    lib: libFlag,
    title: flag.boolean("title", "Generate the title"),
    description: flag.boolean("description", "Generate the description"),
    chapters: flag.boolean("chapters", "Generate chapters"),
    moments: flag.boolean("moments", "Generate moments"),
    sourceLanguage: flag.string(
      "source-language",
      "Caption track to generate from, e.g. en. Auto-generated captions are labelled <code>-auto (e.g. en-auto); en falls back to en-auto when that's the only English track. Omitted: the -auto transcript is used, or you're asked when there are several. With no captions, the spoken language to transcribe",
    ),
    transcribe: {
      ...flag.boolean(
        "transcribe",
        "If the video has no captions, transcribe it first without asking (paid; required to do so unattended)",
      ),
      default: false,
    },
    force: {
      ...forceFlag(
        "Disable the library and video pickers, so the run only ever acts on what you named",
      ),
      default: false,
    },
  },
});
