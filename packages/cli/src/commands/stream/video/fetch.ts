import { Effect } from "effect";
import { streamLibraryContext } from "@/commands/stream/context.ts";
import {
  canPrompt,
  fromLegacy,
  orRefuse,
  refuse,
  spinning,
  stream,
} from "@/commands/stream/effect.ts";
import { queueVideoFetch } from "@/commands/stream/videos-api.ts";
import { flag, list, positional } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { UserError } from "@/core/errors.ts";
import type { OutputFormat } from "@/core/types.ts";
import { toLeaf } from "@/root/native.ts";
import { libFlag } from "./specs.ts";

interface FetchArgs {
  url?: string;
  lib?: string;
  title?: string;
  collection?: string;
  thumbnailTime?: number;
  header?: ReadonlyArray<string>;
}

/** The parser splits list flags on commas; a piece that does not start with a header name belongs to the one before. */
function rejoinHeaders(values: ReadonlyArray<string>): string[] {
  const joined: string[] = [];
  for (const value of values) {
    const last = joined.length - 1;
    if (last >= 0 && !/^\s*[A-Za-z0-9!#$%&'*+.^_`|~-]+\s*:/.test(value))
      joined[last] = `${joined[last]},${value}`;
    else joined.push(value);
  }
  return joined;
}

/**
 * Turn repeated `--header "Name: value"` flags into the fetch request's header map.
 *
 * Returns undefined when none were passed, so the field stays out of the body.
 */
export function parseFetchHeaders(
  values: ReadonlyArray<string> | undefined,
): Record<string, string> | undefined {
  if (!values || values.length === 0) return undefined;

  const headers: Record<string, string> = {};
  for (const raw of rejoinHeaders(values)) {
    const separator = raw.indexOf(":");
    // A missing colon, or one at position 0, leaves no header name to send.
    if (separator <= 0) {
      throw new UserError(
        `Invalid --header "${raw}".`,
        'Use "Name: value", e.g. --header "Authorization: Bearer abc".',
      );
    }
    headers[raw.slice(0, separator).trim()] = raw.slice(separator + 1).trim();
  }
  return headers;
}

/** Reject anything the Stream fetch endpoint cannot download. */
export function validateFetchUrl(url: string): string {
  const trimmed = url.trim();
  if (!/^https?:\/\/\S/i.test(trimmed)) {
    throw new UserError(
      `Not an http(s) URL: ${url}`,
      "Pass a URL bunny.net can download, or use `bunny stream videos upload <file>` for a local file.",
    );
  }
  return trimmed;
}

const MISSING_URL = [
  "A video URL is required.",
  "Pass the URL: bunny stream videos fetch https://example.com/video.mp4",
] as const;

/** The URL to fetch: the argument when given, otherwise asked for when interactive. */
export const fetchUrlArg = (
  url: string | undefined,
  output: OutputFormat | undefined,
) =>
  Effect.gen(function* () {
    if (url?.trim()) return yield* fromLegacy(() => validateFetchUrl(url));
    if (!(yield* canPrompt(output))) return yield* refuse(...MISSING_URL);
    const prompt = yield* Prompt;
    const value = yield* prompt
      .text({
        message: "URL of the video to fetch:",
        validate: (input: string) => {
          try {
            validateFetchUrl(input);
            return true;
          } catch {
            return "Enter an http(s) URL.";
          }
        },
      })
      .pipe(orRefuse(...MISSING_URL));
    if (!value.trim()) return yield* refuse(...MISSING_URL);
    return yield* fromLegacy(() => validateFetchUrl(value));
  });

export const streamVideoFetchCommand = stream.nativeFlow<FetchArgs>()({
  command: "fetch [url]",
  describe: "Have bunny.net fetch a video from a URL, server side.",
  examples: [
    [
      "$0 stream videos fetch https://example.com/video.mp4",
      "Fetch into the linked library",
    ],
    ["$0 stream videos fetch", "Interactive: prompts for the URL"],
    [
      "$0 stream videos fetch https://example.com/video.mp4 --lib 12345",
      "Fetch into a specific library",
    ],
    [
      '$0 stream videos fetch https://example.com/video.mp4 --header "Authorization: Bearer abc"',
      "Send a header with the fetch",
    ],
    [
      '$0 stream videos fetch https://example.com/video.mp4 --title "Launch demo"',
      "Set the video title",
    ],
    [
      "$0 stream videos fetch https://example.com/video.mp4 --collection 8a7b6c5d-... --thumbnail-time 5000",
      "Put it in a collection and take the thumbnail at five seconds",
    ],
  ],
  run: ({
    url: rawUrl,
    lib,
    title,
    collection,
    thumbnailTime,
    header,
    profile,
    output,
    verbose,
    apiKey,
  }) =>
    Effect.gen(function* () {
      // Validate the inputs before touching the network so a typo costs nothing.
      const url = yield* fetchUrlArg(rawUrl, output);
      const headers = yield* fromLegacy(() => parseFetchHeaders(header));
      const wantedTitle = title?.trim() || undefined;
      const collectionId = collection?.trim() || undefined;

      const { client, library, libraryId } = yield* streamLibraryContext({
        lib,
        profile,
        output,
        verbose,
        apiKey,
        offerLink: true,
      });

      // Queue-and-report: the response carries no video GUID, so there is nothing to print until it shows up.
      const status = yield* spinning(`Queueing fetch of ${url}...`, () =>
        queueVideoFetch(
          client,
          libraryId,
          { url, title: wantedTitle, headers },
          { collectionId, thumbnailTime },
        ),
      );
      const document = {
        queued: true,
        url,
        library: libraryId,
        title: wantedTitle,
        collectionId,
        thumbnailTime,
        ...status,
      };
      if (output === "json") return document;

      const out = yield* Output;
      yield* out.success(`Queued fetch of ${url} into ${library.Name}.`);
      yield* out.dim(
        "The video appears in `bunny stream videos list` once bunny.net has fetched and encoded it.",
      );
      return document;
    }),
  json: (document) => document,
  errors: {},
});

export const streamVideoFetchLeaf = toLeaf(streamVideoFetchCommand, {
  positionals: {
    url: positional.string(
      "url",
      "URL of the video for bunny.net to download (prompts if omitted)",
    ),
  },
  flags: {
    lib: libFlag,
    title: flag.string(
      "title",
      "Video title (defaults to the remote file name)",
    ),
    collection: flag.string(
      "collection",
      "Collection ID to put the video in (see `bunny stream collections list`)",
    ),
    thumbnailTime: flag.number(
      "thumbnail-time",
      "Video time in milliseconds to grab the main thumbnail from at ingest",
    ),
    header: list.flag(
      "header",
      'Header to send with the fetch as "Name: value" (repeatable)',
    ),
  },
});
