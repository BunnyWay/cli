import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { call } from "@/catalogue/operation.ts";
import {
  toLibraryModel,
  toSafeVideoLibrary,
  type VideoLibraryModel,
  type VideoLibraryUpdateModel,
} from "@/commands/stream/api.ts";
import {
  canPrompt,
  fromLegacy,
  orRefuse,
  refuse,
  spinning,
  stream,
} from "@/commands/stream/effect.ts";
import { resolveLibraryInteractive } from "@/commands/stream/interactive.ts";
import { resolveConfig } from "@/config/index.ts";
import { flag, list, positional } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { toolContext } from "@/core/tool-context.ts";
import { toLeaf } from "@/root/native.ts";
import { streamLibrariesAddRegions } from "@/tools/stream/index.ts";
import {
  hasLibrarySettingsFlags,
  LIBRARY_SETTINGS_FLAGS,
  type LibrarySettingsArgs,
  librarySettingsFromFlags,
  librarySettingsWarnings,
  parseCsvFlag,
  RESOLUTION_CHOICES,
} from "./flags.ts";
import { checkTranscribingLanguages } from "./language-check.ts";

interface LibraryUpdateArgs extends LibrarySettingsArgs {
  library?: string;
  force?: boolean;
  contentTagging?: boolean;
  addReplicationRegions?: ReadonlyArray<string>;
}

const FLAG_HINT =
  "Pass at least one of --name, --encoding-tier, --jit/--no-jit, --codecs, --resolutions, --mp4-fallback, --early-play, --keep-original, --multi-audio, --content-tagging, --transcribing/--no-transcribing, --transcribing-languages, --transcribing-title, --transcribing-description, --transcribing-chapters, --transcribing-moments, --add-replication-regions.";

function hasAnyFlag(args: LibraryUpdateArgs): boolean {
  return (
    args.name !== undefined ||
    args.contentTagging !== undefined ||
    args.addReplicationRegions !== undefined ||
    hasLibrarySettingsFlags(args)
  );
}

/**
 * Interactive editor for the handful of settings worth prompting for.
 *
 * Prefilled from the library's current values, so accepting every answer is a
 * no-op edit rather than a rewrite. A cancel aborts the whole edit.
 */
const promptSettings = (library: VideoLibraryModel) =>
  Effect.gen(function* () {
    const current = (library.EnabledResolutions ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
    const prompt = yield* Prompt;
    const cancelled = orRefuse("Update cancelled.");
    const toggle = (message: string, initial: boolean) =>
      prompt.confirm({ message, initial }).pipe(cancelled);

    const name = yield* prompt
      .text({ message: "Library name:", initial: library.Name ?? "" })
      .pipe(cancelled);
    const resolutions = yield* prompt
      .multiselect({
        message: "Enabled resolutions (space to toggle):",
        choices: RESOLUTION_CHOICES.map((resolution) => ({
          title: resolution,
          value: resolution as string,
          selected: current.includes(resolution),
        })),
      })
      .pipe(cancelled);
    const answers = {
      keepOriginal: yield* toggle(
        "Keep original files (needed for Early-Play and re-encoding)?",
        library.KeepOriginalFiles ?? false,
      ),
      mp4Fallback: yield* toggle(
        "MP4 fallback for players without HLS (adds storage)?",
        library.EnableMP4Fallback ?? false,
      ),
      contentTagging: yield* toggle(
        "Content tagging?",
        library.EnableContentTagging ?? false,
      ),
      transcribing: yield* toggle(
        "Automatic transcribing (billed per use)?",
        library.EnableTranscribing ?? false,
      ),
    };

    const settings: VideoLibraryUpdateModel = {};
    const trimmed = name.trim();
    if (trimmed && trimmed !== library.Name) settings.Name = trimmed;
    // At least one resolution must stay enabled, so an empty pick is left alone.
    const resolutionsChanged =
      resolutions.length !== current.length ||
      resolutions.some((resolution) => !current.includes(resolution));
    if (resolutions.length > 0 && resolutionsChanged)
      settings.EnabledResolutions = resolutions.join(",");
    if (answers.transcribing !== (library.EnableTranscribing ?? false))
      settings.EnableTranscribing = answers.transcribing;
    const toggles = [
      ["keepOriginal", "KeepOriginalFiles"],
      ["mp4Fallback", "EnableMP4Fallback"],
      ["contentTagging", "EnableContentTagging"],
    ] as const;
    for (const [answer, field] of toggles) {
      if (answers[answer] !== (library[field] ?? false))
        settings[field] = answers[answer];
    }
    return settings;
  });

export const streamLibraryUpdateCommand =
  stream.nativeFlow<LibraryUpdateArgs>()({
    command: "update [library]",
    describe: "Update a Stream video library's settings.",
    examples: [
      ["$0 stream libraries update my-library", "Edit settings interactively"],
      [
        "$0 stream libraries update my-library --name new-name",
        "Rename the library",
      ],
      [
        "$0 stream libraries update my-library --resolutions 720p,1080p",
        "Set the enabled resolutions",
      ],
      [
        "$0 stream libraries update my-library --encoding-tier premium --codecs x264,vp9",
        "Move to premium encoding with extra codecs",
      ],
      [
        "$0 stream libraries update my-library --transcribing --transcribing-languages en,de",
        "Enable transcribing into two languages",
      ],
      [
        "$0 stream libraries update my-library --add-replication-regions SYD",
        "Also replicate to Sydney (regions can't be removed later)",
      ],
      [
        "$0 stream libraries update my-library --content-tagging",
        "Turn on content tagging",
      ],
    ],

    run: (args) =>
      Effect.gen(function* () {
        const { library: ref, profile, output, verbose, apiKey } = args;
        const hasFlags = hasAnyFlag(args);

        // JSON output, non-TTY, and --force all stay non-interactive; settings must come from flags.
        const interactive = (yield* canPrompt(output)) && !args.force;
        if (!hasFlags && !interactive) {
          return yield* refuse("No changes requested.", FLAG_HINT);
        }

        // Parse and validate the flags before any network call.
        const fromFlags: VideoLibraryUpdateModel | undefined = hasFlags
          ? yield* fromLegacy(() => librarySettingsFromFlags(args))
          : undefined;
        if (fromFlags && args.contentTagging !== undefined)
          fromFlags.EnableContentTagging = args.contentTagging;
        // Rejects contradictory flags before any network call; the warnings are printed later.
        if (hasFlags) yield* fromLegacy(() => librarySettingsWarnings(args));
        const addRegions = args.addReplicationRegions
          ?.flatMap((value) => parseCsvFlag(value))
          .filter(Boolean);
        if (args.addReplicationRegions !== undefined && !addRegions?.length) {
          return yield* refuse(
            "--add-replication-regions needs at least one region code.",
            "For example: --add-replication-regions SYD.",
          );
        }

        const config = yield* fromLegacy(() =>
          resolveConfig(profile, apiKey, verbose),
        );

        const lib = yield* resolveLibraryInteractive(ref, {
          output,
          force: args.force,
          offerLink: true,
        });

        // Checked against the library's current state, so Early-Play advice is accurate.
        const warnings = hasFlags
          ? yield* fromLegacy(() =>
              librarySettingsWarnings(args, lib.KeepOriginalFiles ?? false),
            )
          : [];

        // Flags take full precedence over the editor: a partial set of flags is a partial update.
        const settings: VideoLibraryUpdateModel =
          fromFlags ?? (yield* promptSettings(lib));
        yield* checkTranscribingLanguages(
          config,
          settings.TranscribingCaptionLanguages,
          verbose,
        );

        const out = yield* Output;
        if (Object.keys(settings).length === 0 && !addRegions?.length) {
          yield* out.log("No changes requested.");
          return null;
        }

        const updated =
          Object.keys(settings).length > 0
            ? yield* Progress.step("Updating video library...")(
                Effect.map(
                  call("stream.libraries.update", {
                    path: { id: lib.Id as number },
                    body: settings,
                  }),
                  toLibraryModel,
                ),
              )
            : undefined;

        // Regions live on the library's storage zone, so they go through the stream tools.
        const regions = addRegions?.length
          ? yield* spinning("Adding replication regions...", () =>
              streamLibrariesAddRegions.invoke(
                toolContext(config, { verbose }),
                {
                  library: lib.Id as number,
                  regions: addRegions,
                },
              ),
            )
          : undefined;

        if (output === "json") {
          return {
            ...(updated
              ? toSafeVideoLibrary(updated)
              : { Id: lib.Id, ...settings }),
            ...(regions
              ? {
                  ReplicationRegions: regions.regions,
                  AddedRegions: regions.added,
                }
              : {}),
          };
        }

        if (Object.keys(settings).length > 0) {
          yield* out.success(
            `Updated video library ${updated?.Name ?? lib.Name}.`,
          );
          yield* out.dim(`Changed: ${Object.keys(settings).join(", ")}.`);
        }
        if (regions) {
          if (regions.added.length > 0) {
            yield* out.success(
              `Added ${regions.added.join(", ")}; now replicated to ${regions.regions.join(", ")}.`,
            );
          } else {
            yield* out.log(
              `Already replicated to ${regions.regions.join(", ")}; nothing added.`,
            );
          }
        }
        for (const warning of warnings) yield* out.warn(warning);
        return null;
      }),
    json: (result) => result,
    errors: {},
  });

export const streamLibraryUpdateLeaf = toLeaf(streamLibraryUpdateCommand, {
  positionals: {
    library: positional.string("library", "Video library name or ID"),
  },
  flags: {
    name: flag.string("name", "New library name"),
    contentTagging: flag.boolean(
      "content-tagging",
      "Auto-categorise uploads with machine learning (update only; not accepted at create time)",
    ),
    addReplicationRegions: list.flag(
      "add-replication-regions",
      "Add replication regions (comma-separated or repeated). Add-only: regions can't be removed later",
    ),
    ...LIBRARY_SETTINGS_FLAGS,
    force: {
      ...flag.boolean("force", "Skip prompts (use flag values only)", {
        alias: "f",
      }),
      default: false,
    },
  },
});
