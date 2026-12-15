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
  fetchVideo,
  type UpdateVideoModel,
  updateVideo,
  type VideoModel,
} from "@/commands/stream/videos-api.ts";
import { flag } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { UserError } from "@/core/errors.ts";
import { toLeaf } from "@/root/native.ts";
import { libFlag, videoPositional } from "./specs.ts";

interface VideoUpdateArgs {
  video?: string;
  lib?: string;
  title?: string;
  collection?: string;
  chapters?: string;
  moments?: string;
}

/**
 * The title to save, or undefined when the prompt was cancelled or left blank.
 *
 * `--title` wins; otherwise an interactive run with no other field flags is
 * offered the current title to edit.
 */
export const nextVideoTitle = (
  current: string,
  title: string | undefined,
  interactive: boolean,
) =>
  Effect.gen(function* () {
    const explicit = title?.trim();
    if (explicit) return explicit;
    if (!interactive)
      return yield* refuse(
        "Nothing to update.",
        "Pass --title to set a new title.",
      );
    const prompt = yield* Prompt;
    // A blank answer is treated as "leave it alone", like a cancel.
    const value = yield* prompt
      .text({ message: "Title:", initial: current })
      .pipe(Effect.orElseSucceed(() => ""));
    return value.trim() || undefined;
  });

/**
 * Parse a JSON array flag (`--chapters`, `--moments`).
 *
 * Only inline JSON is accepted; the value must be an array of objects, since a
 * malformed body would otherwise clear the field server side.
 */
export function parseJsonArrayFlag(
  flag: string,
  value: string,
): Record<string, unknown>[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (err) {
    throw new UserError(
      `--${flag} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
      `Pass a JSON array, e.g. --${flag} '[{"title":"Intro","start":0,"end":30}]'`,
    );
  }
  if (!Array.isArray(parsed)) {
    throw new UserError(
      `--${flag} must be a JSON array.`,
      `Got ${parsed === null ? "null" : typeof parsed}.`,
    );
  }
  if (
    parsed.some(
      (entry) =>
        entry === null || typeof entry !== "object" || Array.isArray(entry),
    )
  ) {
    throw new UserError(`--${flag} must be an array of objects.`);
  }
  return parsed as Record<string, unknown>[];
}

/**
 * The sparse update body: only the fields whose flags were given.
 *
 * Returns an empty object when no field flag was passed, which is what makes the
 * interactive title prompt the fallback.
 */
export function videoUpdateBody(args: VideoUpdateArgs): UpdateVideoModel {
  const body: UpdateVideoModel = {};
  const title = args.title?.trim();
  if (title) body.title = title;
  // An empty --collection clears the assignment, so only `undefined` means "leave it".
  if (args.collection !== undefined)
    body.collectionId = args.collection.trim() || "";
  if (args.chapters !== undefined) {
    body.chapters = parseJsonArrayFlag(
      "chapters",
      args.chapters,
    ) as UpdateVideoModel["chapters"];
  }
  if (args.moments !== undefined) {
    body.moments = parseJsonArrayFlag(
      "moments",
      args.moments,
    ) as UpdateVideoModel["moments"];
  }
  return body;
}

/** Whether the body would change anything the video does not already say. */
function isNoOp(body: UpdateVideoModel, video: VideoModel): boolean {
  const keys = Object.keys(body);
  return keys.length === 1 && keys[0] === "title" && body.title === video.title;
}

export const streamVideoUpdateCommand = stream.nativeFlow<VideoUpdateArgs>()({
  command: "update [video]",
  describe: "Update a video's title, collection, chapters, or moments.",
  examples: [
    [
      '$0 stream videos update 1a2b3c4d-... --title "Launch demo"',
      "Rename a video",
    ],
    ["$0 stream videos update", "Pick a video, then edit its title"],
    [
      "$0 stream videos update 1a2b3c4d-... --collection 8a7b6c5d-...",
      "Move it into a collection",
    ],
    [
      `$0 stream videos update 1a2b3c4d-... --chapters '[{"title":"Intro","start":0,"end":30}]'`,
      "Replace the chapter list",
    ],
    [
      `$0 stream videos update 1a2b3c4d-... --moments '[{"label":"Demo","timestamp":42}]'`,
      "Replace the moment list",
    ],
    [
      '$0 stream videos update 1a2b3c4d-... --title "Launch demo" --lib 12345',
      "Update a video in a specific library",
    ],
  ],

  run: (args) =>
    Effect.gen(function* () {
      const { video: ref, lib, profile, output, verbose, apiKey } = args;
      // Parse the field flags before any network call so bad JSON costs nothing.
      const body = yield* fromLegacy(() => videoUpdateBody(args));

      const { client, libraryId } = yield* streamLibraryContext({
        lib,
        profile,
        output,
        verbose,
        apiKey,
        offerLink: true,
      });
      const video = yield* resolveVideoInteractive(client, libraryId, ref, {
        output,
      });
      const out = yield* Output;

      // With no field flags at all, fall back to editing the title interactively.
      if (Object.keys(body).length === 0) {
        const wanted = yield* nextVideoTitle(
          video.title,
          args.title,
          yield* canPrompt(output),
        );
        if (wanted === undefined) {
          yield* out.log("Cancelled.");
          return null;
        }
        body.title = wanted;
      }

      if (isNoOp(body, video)) {
        if (output !== "json") yield* out.log("Title unchanged.");
        return video;
      }

      yield* spinning("Updating video...", () =>
        updateVideo(client, libraryId, video.guid, body),
      );
      const updated = yield* spinning("Reading video...", () =>
        fetchVideo(client, libraryId, video.guid),
      );
      if (output !== "json") yield* out.success(`Updated ${updated.title}.`);
      return updated;
    }),
  json: (video) => video,
  errors: {},
});

export const streamVideoUpdateLeaf = toLeaf(streamVideoUpdateCommand, {
  positionals: { video: videoPositional },
  flags: {
    lib: libFlag,
    title: flag.string(
      "title",
      "New video title (prompts if no other field flag is given)",
    ),
    collection: flag.string(
      "collection",
      "Collection ID to move the video to, from `bunny stream collections list` (empty string clears it)",
    ),
    chapters: flag.string(
      "chapters",
      'Chapters as a JSON array, e.g. \'[{"title":"Intro","start":0,"end":30}]\'',
    ),
    moments: flag.string(
      "moments",
      'Moments as a JSON array, e.g. \'[{"label":"Demo","timestamp":42}]\'',
    ),
  },
});
