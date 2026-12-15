import { homedir } from "node:os";
import { Effect } from "effect";
import type { VideoLibraryModel } from "@/commands/stream/api.ts";
import {
  STREAM_MANIFEST,
  type StreamLibraryManifest,
} from "@/commands/stream/constants.ts";
import { canPrompt, fromLegacy, handOff } from "@/commands/stream/effect.ts";
import {
  IMPORT_FLAG_DEFAULTS,
  streamImportRunCommand,
} from "@/commands/stream/import/run.ts";
import { writeStreamManifest } from "@/commands/stream/interactive.ts";
import { streamVideoUploadCommand } from "@/commands/stream/video/upload.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { examplesUrl } from "@/core/examples.ts";
import { loadManifest } from "@/core/manifest.ts";
import type { GlobalArgs, OutputFormat } from "@/core/types.ts";
import type { ToolContext } from "@/tools/context.ts";
import { streamLibrariesHostname } from "@/tools/stream/index.ts";
import { readEnvValue, writeEnvValue } from "@/utils/env-file.ts";

// The names the Stream examples read, so a saved .env works with them as is.
export const ENV_STREAM_LIBRARY_ID = "BUNNY_STREAM_LIBRARY_ID";
export const ENV_STREAM_API_KEY = "BUNNY_STREAM_API_KEY";
export const ENV_STREAM_CDN_HOSTNAME = "BUNNY_STREAM_CDN_HOSTNAME";

/** Link this directory to the new library: the flag decides, else ask when interactive. */
export const offerLink = (
  library: VideoLibraryModel,
  flag: boolean | undefined,
  output: OutputFormat | undefined,
) =>
  Effect.gen(function* () {
    let link = flag;
    if (link === undefined && (yield* canPrompt(output))) {
      const existing = loadManifest<StreamLibraryManifest>(STREAM_MANIFEST);
      const prompt = yield* Prompt;
      link = yield* prompt.offer({
        message:
          existing.id && existing.id !== library.Id
            ? `Link this directory to ${library.Name}? (replaces the existing link to ${existing.name ?? existing.id})`
            : `Link this directory to ${library.Name}?`,
      });
    }
    if (!link) return false;
    writeStreamManifest(library);
    if (output !== "json") {
      const out = yield* Output;
      yield* out.success(
        `Linked this directory to video library ${library.Name}.`,
      );
    }
    return true;
  });

/** Save the library ID, API key and CDN hostname to the nearest .env that already holds them, else ./.env. */
export const offerSaveEnv = (
  library: VideoLibraryModel,
  flag: boolean | undefined,
  output: OutputFormat | undefined,
  ctx?: ToolContext,
) =>
  Effect.gen(function* () {
    const apiKey = library.ApiKey;
    if (!library.Id || !apiKey) return false;
    const interactive = yield* canPrompt(output);
    if (flag === false || (flag === undefined && !interactive)) return false;

    const existing =
      readEnvValue(ENV_STREAM_LIBRARY_ID) ?? readEnvValue(ENV_STREAM_API_KEY);
    let save: boolean | undefined = flag;
    if (save === undefined && interactive) {
      const prompt = yield* Prompt;
      save = yield* prompt.offer({
        message: existing
          ? `Save ${ENV_STREAM_LIBRARY_ID}, ${ENV_STREAM_API_KEY} and ${ENV_STREAM_CDN_HOSTNAME} to .env? (replaces the values in ${existing.envPath})`
          : `Save ${ENV_STREAM_LIBRARY_ID}, ${ENV_STREAM_API_KEY} and ${ENV_STREAM_CDN_HOSTNAME} to .env?`,
      });
    }
    if (!save) return false;

    const id = library.Id;
    const hostname = ctx
      ? (yield* fromLegacy(() =>
          streamLibrariesHostname.invoke(ctx, { library: id }),
        )).hostname
      : null;
    const envPath = writeEnvValue(
      ENV_STREAM_LIBRARY_ID,
      String(library.Id),
      existing?.envPath,
    );
    writeEnvValue(ENV_STREAM_API_KEY, apiKey, envPath);

    if (hostname) writeEnvValue(ENV_STREAM_CDN_HOSTNAME, hostname, envPath);
    if (output !== "json") {
      const out = yield* Output;
      yield* out.success(
        hostname
          ? `Saved ${ENV_STREAM_LIBRARY_ID}, ${ENV_STREAM_API_KEY} and ${ENV_STREAM_CDN_HOSTNAME} to ${envPath}`
          : `Saved ${ENV_STREAM_LIBRARY_ID} and ${ENV_STREAM_API_KEY} to ${envPath}`,
      );
    }
    return true;
  });

/**
 * Ask how the person wants to add videos, and hand off to `stream import` or
 * `stream videos upload` with the new library filled in. Interactive only.
 */
export const offerAddVideos = (
  library: VideoLibraryModel,
  globals: GlobalArgs,
) =>
  Effect.gen(function* () {
    const prompt = yield* Prompt;
    const how = yield* prompt
      .select({
        message: "How do you want to add videos?",
        choices: [
          {
            title: "Import from another platform",
            description:
              "Vimeo, S3, Mux, Wistia, Cloudflare, JW Player, Brightcove",
            value: "import" as const,
          },
          { title: "Upload a file now", value: "upload" as const },
          {
            title: "Later",
            description: "From your app, the API, or the dashboard",
            value: "later" as const,
          },
        ],
      })
      .pipe(Effect.orElseSucceed(() => "later" as const));

    const lib = String(library.Id);
    if (how === "import") {
      const out = yield* Output;
      yield* out.log();
      yield* handOff(streamImportRunCommand, {
        ...globals,
        ...IMPORT_FLAG_DEFAULTS,
        library: lib,
      } as never);
    } else if (how === "upload") {
      const file = yield* prompt
        .text({ message: "Path to the video file:" })
        .pipe(Effect.orElseSucceed(() => ""));
      const path = promptedPath(file);
      if (!path) return;
      yield* handOff(streamVideoUploadCommand, {
        ...globals,
        file: path,
        lib,
      } as never);
    }
  });

/** A path as typed or dropped into a prompt: no shell runs, so undo its quoting and `~` here. */
export function promptedPath(input: string): string {
  let path = input.trim();
  const quote = path[0];
  if (
    (quote === "'" || quote === '"') &&
    path.length > 1 &&
    path.endsWith(quote)
  )
    path = path.slice(1, -1);
  else path = path.replace(/\\(.)/g, "$1");
  if (path === "~" || path.startsWith("~/")) path = homedir() + path.slice(1);
  return path;
}

/** The commands and links to carry on with, printed last. */
export const printNextSteps = (library: VideoLibraryModel) =>
  Effect.gen(function* () {
    const id = library.Id;
    const out = yield* Output;
    yield* out.log();
    yield* out.dim(
      `  Upload a video:  bunny stream videos upload <file> --lib ${id}`,
    );
    yield* out.dim(
      `  Import videos:   bunny stream import --library ${id} --source <platform>`,
    );
    yield* out.dim(
      `  Credentials:     bunny stream libraries credentials ${id}`,
    );
    yield* out.dim(`  Examples:        ${examplesUrl("stream")}`);
  });
