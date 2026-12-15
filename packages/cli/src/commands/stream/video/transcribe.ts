import { Effect } from "effect";
import {
  resolveVideoInteractive,
  streamLibraryContext,
} from "@/commands/stream/context.ts";
import { fromLegacy, spinning, stream } from "@/commands/stream/effect.ts";
import { parseCsvFlag } from "@/commands/stream/library/flags.ts";
import {
  autoTranscriptionPending,
  estimateTranscription,
  formatTranscriptionEstimate,
  outputLanguages,
} from "@/commands/stream/transcription-cost.ts";
import {
  type TranscribeSettings,
  transcribeVideo,
} from "@/commands/stream/videos-api.ts";
import { type ResolvedConfig, resolveConfig } from "@/config/index.ts";
import { flag } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { toolContext } from "@/core/tool-context.ts";
import { toLeaf } from "@/root/native.ts";
import { assertLanguages, streamLanguagesList } from "@/tools/stream/index.ts";
import { libFlag, videoPositional } from "./specs.ts";

interface TranscribeArgs {
  video?: string;
  lib?: string;
  targetLanguages?: string;
  sourceLanguage?: string;
  generateTitle?: boolean;
  generateDescription?: boolean;
  generateChapters?: boolean;
  generateMoments?: boolean;
  overwrite?: boolean;
}

export const TRANSCRIBE_BILLING_NOTE =
  "Transcription is billed at $0.10 per language-minute of audio, for the source-language transcript and for each target language.";

/**
 * The transcribe body: only the settings that were asked for.
 *
 * Everything omitted falls back to the library's transcribing defaults, so an
 * empty body is a valid "just transcribe it" request.
 */
export function transcribeSettings(args: TranscribeArgs): TranscribeSettings {
  const settings: TranscribeSettings = {};

  if (args.targetLanguages !== undefined) {
    const languages = parseCsvFlag(args.targetLanguages);
    if (languages.length > 0) settings.targetLanguages = languages;
  }
  const source = args.sourceLanguage?.trim();
  if (source) settings.sourceLanguage = source;

  if (args.generateTitle !== undefined)
    settings.generateTitle = args.generateTitle;
  if (args.generateDescription !== undefined)
    settings.generateDescription = args.generateDescription;
  if (args.generateChapters !== undefined)
    settings.generateChapters = args.generateChapters;
  if (args.generateMoments !== undefined)
    settings.generateMoments = args.generateMoments;

  return settings;
}

/** Check output languages against the live list (`GET /videolibrary/languages`) before anything is billed. */
const checkLanguages = (
  config: ResolvedConfig,
  codes: readonly string[] | null | undefined,
  verbose: boolean,
) =>
  Effect.gen(function* () {
    if (!codes?.length) return;
    const languages = yield* spinning("Checking languages...", () =>
      streamLanguagesList.invoke(toolContext(config, { verbose }), {}),
    );
    yield* fromLegacy(() => assertLanguages(codes, languages, "transcribing"));
  });

export const streamVideoTranscribeCommand = stream.nativeFlow<TranscribeArgs>()(
  {
    command: "transcribe [video]",
    describe: "Transcribe a video's audio into captions (paid).",
    examples: [
      [
        "$0 stream videos transcribe 1a2b3c4d-...",
        "Transcribe with the library defaults",
      ],
      [
        "$0 stream videos transcribe 1a2b3c4d-... --target-languages en,de",
        "Transcribe into two languages",
      ],
      [
        "$0 stream videos transcribe 1a2b3c4d-... --source-language en --generate-title",
        "Name the spoken language and generate a title",
      ],
      [
        "$0 stream videos transcribe 1a2b3c4d-... --generate-description --generate-chapters --generate-moments",
        "Also generate a description, chapters, and moments",
      ],
      [
        "$0 stream videos transcribe 1a2b3c4d-... --lib 12345",
        "A video in a specific library",
      ],
      [
        "$0 stream videos transcribe 1a2b3c4d-... --overwrite",
        "Overwrite the existing transcription, overriding the library defaults",
      ],
    ],

    run: (args) =>
      Effect.gen(function* () {
        const {
          video: ref,
          lib,
          overwrite,
          profile,
          output,
          verbose,
          apiKey,
        } = args;
        const settings = transcribeSettings(args);
        const config = yield* fromLegacy(() =>
          resolveConfig(profile, apiKey, verbose),
        );
        yield* checkLanguages(config, settings.targetLanguages, verbose);

        // --overwrite re-runs a billed transcription, so both resolutions refuse instead of prompting.
        const { client, library, libraryId } = yield* streamLibraryContext({
          lib,
          profile,
          output,
          verbose,
          apiKey,
          offerLink: true,
          force: overwrite,
        });
        const video = yield* resolveVideoInteractive(client, libraryId, ref, {
          output,
          force: overwrite,
        });
        const out = yield* Output;

        // Right after an upload, a transcribing library is about to do this itself, so say so before billing.
        if (output !== "json" && autoTranscriptionPending(library, video)) {
          yield* out.warn(
            `This library transcribes automatically, and ${video.title} is still encoding. A fresh upload is transcribed on its own once encoding finishes (a re-encode only if the library's transcribing languages changed), so transcribing it now may bill the transcription twice.`,
          );
        }

        // Text runs see the cost before the request; json output stays machine-clean.
        if (output !== "json") {
          const estimate = estimateTranscription(
            video.length,
            outputLanguages(
              settings.targetLanguages,
              library.TranscribingCaptionLanguages,
            ),
            settings.sourceLanguage,
          );
          yield* out.warn(
            `${TRANSCRIBE_BILLING_NOTE} ${formatTranscriptionEstimate(estimate)}`,
          );
        }

        const status = yield* spinning("Queueing transcription...", () =>
          transcribeVideo(client, libraryId, video.guid, settings, {
            force: overwrite,
          }),
        );
        const document = {
          id: video.guid,
          title: video.title,
          queued: true,
          overwrite: Boolean(overwrite),
          ...settings,
          ...status,
        };
        if (output === "json") return document;

        yield* out.success(`Queued transcription for ${video.title}.`);
        yield* out.dim(
          "Once it finishes, the Captions row of `bunny stream videos show` lists the new languages.",
        );
        return document;
      }),
    json: (document) => document,
    errors: {},
  },
);

export const streamVideoTranscribeLeaf = toLeaf(streamVideoTranscribeCommand, {
  positionals: { video: videoPositional },
  flags: {
    lib: libFlag,
    targetLanguages: flag.string(
      "target-languages",
      "Target languages, comma-separated ISO 639-1 codes (e.g. en,de)",
    ),
    sourceLanguage: flag.string(
      "source-language",
      "Language spoken in the video, as an ISO 639-1 code",
    ),
    generateTitle: flag.boolean(
      "generate-title",
      "Generate the video title from the transcript",
    ),
    generateDescription: flag.boolean(
      "generate-description",
      "Generate the video description from the transcript",
    ),
    generateChapters: flag.boolean(
      "generate-chapters",
      "Generate chapters from the transcript",
    ),
    generateMoments: flag.boolean(
      "generate-moments",
      "Generate moments from the transcript",
    ),
    overwrite: flag.boolean(
      "overwrite",
      "Overwrite the existing transcription and override the library's transcribing defaults (sent as the API's force flag)",
    ),
  },
});
