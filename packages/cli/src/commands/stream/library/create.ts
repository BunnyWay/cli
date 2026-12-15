import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { call } from "@/catalogue/operation.ts";
import {
  toLibraryModel,
  toSafeVideoLibrary,
  type VideoLibraryCreateModel,
  type VideoLibraryModel,
} from "@/commands/stream/api.ts";
import {
  canPrompt,
  fromLegacy,
  orRefuse,
  refuse,
  spinning,
  stream,
} from "@/commands/stream/effect.ts";
import { resolveConfig } from "@/config/index.ts";
import { flag, list, positional } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { toolContext } from "@/core/tool-context.ts";
import { toLeaf } from "@/root/native.ts";
import { allRegions, MAIN_REGION, REGION_CODES } from "@/tools/stream/index.ts";
import {
  ENV_STREAM_API_KEY,
  ENV_STREAM_CDN_HOSTNAME,
  ENV_STREAM_LIBRARY_ID,
  offerAddVideos,
  offerLink,
  offerSaveEnv,
  printNextSteps,
} from "./create-next-steps.ts";
import {
  LIBRARY_SETTINGS_FLAGS,
  type LibrarySettingsArgs,
  librarySettingsFromFlags,
  librarySettingsWarnings,
} from "./flags.ts";
import { checkTranscribingLanguages } from "./language-check.ts";
import { resolveReplicationRegions } from "./replication-regions.ts";

interface LibraryCreateArgs extends LibrarySettingsArgs {
  replicationRegions?: ReadonlyArray<string>;
  playerVersion?: number;
  link?: boolean;
  saveEnv?: boolean;
  addVideos?: boolean;
  force?: boolean;
}

export const streamLibraryCreateCommand =
  stream.nativeFlow<LibraryCreateArgs>()({
    command: "create [name]",
    aliases: ["add"],
    describe: "Create a new Stream video library.",
    examples: [
      ["$0 stream libraries create my-library", "Create a video library"],
      ["$0 stream libraries create", "Interactive: prompts for the name"],
      [
        "$0 stream libraries create my-library --replication-regions NY,LA",
        "Replicate to New York and Los Angeles (plus DE, the main region)",
      ],
      [
        "$0 stream libraries create internal --replication-regions DE",
        "Keep everything in DE without asking about replication",
      ],
      [
        "$0 stream libraries create my-library --encoding-tier premium --codecs x264,vp9",
        "Create with premium encoding and extra codecs",
      ],
      [
        "$0 stream libraries create my-library --transcribing --transcribing-languages en,de",
        "Create with transcribing enabled",
      ],
      [
        "$0 stream libraries create my-library --player-version 1",
        "Use the legacy player",
      ],
      [
        "$0 stream libraries create my-library --link --save-env",
        "Link this directory and save the library ID and API key to .env",
      ],
      [
        "$0 stream libraries create my-library --no-link --no-save-env --no-add-videos",
        "Create without any follow-up prompts",
      ],
      [
        "$0 stream libraries create my-library --force",
        "Create without any prompts: no replication, link, .env or add-videos step",
      ],
    ],

    run: (args) =>
      Effect.gen(function* () {
        const { replicationRegions, profile, output, verbose, apiKey, force } =
          args;
        // JSON output, non-TTY, and --force all stay non-interactive; values must come from flags.
        const interactive = (yield* canPrompt(output)) && !force;
        if (
          args.playerVersion !== undefined &&
          args.playerVersion !== 1 &&
          args.playerVersion !== 2
        ) {
          return yield* refuse(
            `Invalid --player-version ${args.playerVersion}.`,
            "Valid values: 1, 2.",
          );
        }
        const config = yield* fromLegacy(() =>
          resolveConfig(profile, apiKey, verbose),
        );

        let nameInput = args.name?.trim() || undefined;
        if (!nameInput && interactive) {
          const prompt = yield* Prompt;
          const value = yield* prompt
            .text({ message: "Name for the new video library:" })
            .pipe(
              orRefuse(
                "A library name is required.",
                "Pass the name: bunny stream libraries create my-library",
              ),
            );
          nameInput = value.trim() || undefined;
        }
        if (!nameInput) {
          return yield* refuse(
            "A library name is required.",
            "Pass the name: bunny stream libraries create my-library",
          );
        }
        const name = nameInput;

        // Under --force an omitted flag means "don't": no replicas, no link, no .env.
        const regions = yield* resolveReplicationRegions(
          replicationRegions ?? (force ? [] : undefined),
          output,
        );
        const warnings = yield* fromLegacy(() => librarySettingsWarnings(args));

        // The encoding/transcribing flags are shared with `library update`; Name is
        // set explicitly here because create takes it from the positional too.
        const body: VideoLibraryCreateModel = {
          ...(yield* fromLegacy(() =>
            librarySettingsFromFlags({ ...args, name: undefined }),
          )),
          Name: name,
        };
        body.ReplicationRegions = regions;
        if (args.playerVersion !== undefined)
          body.PlayerVersion = args.playerVersion;
        yield* checkTranscribingLanguages(
          config,
          body.TranscribingCaptionLanguages,
          verbose,
        );

        const created: VideoLibraryModel | undefined = yield* Progress.step(
          "Creating video library...",
        )(Effect.map(call("stream.libraries.add", { body }), toLibraryModel));
        const ctx = toolContext(config, { verbose });

        if (output === "json") {
          // No prompts here: only the flags link or save. The create response carries
          // the new library's keys; read them back on purpose with `bunny stream libraries credentials`.
          if (!created) return { Name: name };
          const linked = yield* offerLink(created, args.link, output);
          const savedToEnv = yield* offerSaveEnv(
            created,
            args.saveEnv,
            output,
            ctx,
          );
          return {
            ...toSafeVideoLibrary(created),
            Linked: linked,
            SavedToEnv: savedToEnv,
          };
        }

        const out = yield* Output;
        const where = regions.length
          ? `replicated to ${allRegions(regions).join(", ")}`
          : `stored in ${MAIN_REGION} only`;
        yield* out.success(
          created?.Id
            ? `Created video library ${name} (ID: ${created.Id}), ${where}.`
            : `Created video library ${name}, ${where}.`,
        );
        for (const warning of warnings) yield* out.warn(warning);
        if (!created?.Id) return null;

        yield* offerLink(
          created,
          args.link ?? (force ? false : undefined),
          output,
        );
        yield* offerSaveEnv(
          created,
          args.saveEnv ?? (force ? false : undefined),
          output,
          ctx,
        );
        if (args.addVideos !== false && interactive)
          yield* offerAddVideos(created, { profile, output, verbose, apiKey });
        yield* printNextSteps(created);
        return null;
      }),
    json: (result) => result,
    errors: {},
  });

export const streamLibraryCreateLeaf = toLeaf(streamLibraryCreateCommand, {
  positionals: {
    name: positional.string("name", "Name for the new video library"),
  },
  flags: {
    replicationRegions: list.flag(
      "replication-regions",
      `Replication regions besides DE, the fixed main region (comma-separated or repeated; codes ${REGION_CODES.join(", ")}). Replicas can't be removed later. Omitted: asks in a terminal, none otherwise. Pass DE alone for no replication`,
    ),
    playerVersion: {
      ...flag.number(
        "player-version",
        "Player to use: 1 = legacy, 2 = current",
      ),
      choices: ["1", "2"],
    },
    link: flag.boolean(
      "link",
      "Link this directory to the new library (skips prompt). Use --no-link to skip without prompting.",
    ),
    saveEnv: flag.boolean(
      "save-env",
      `Save ${ENV_STREAM_LIBRARY_ID}, ${ENV_STREAM_API_KEY} and ${ENV_STREAM_CDN_HOSTNAME} to .env (skips prompt). Use --no-save-env to skip without prompting.`,
    ),
    addVideos: flag.boolean(
      "add-videos",
      "Ask how to add videos after creating (interactive only). Use --no-add-videos to skip the prompt.",
    ),
    force: {
      ...flag.boolean(
        "force",
        "Skip prompts (use flag values only): no replication, link, .env or add-videos step unless their flags are given",
        { alias: "f" },
      ),
      default: false,
    },
    ...LIBRARY_SETTINGS_FLAGS,
  },
});
