import { stat } from "node:fs/promises";
import { Effect } from "effect";
import {
  resolveVideoInteractive,
  streamLibraryContext,
} from "@/commands/stream/context.ts";
import {
  fromLegacy,
  refuse,
  spinning,
  stream,
} from "@/commands/stream/effect.ts";
import { setVideoThumbnail } from "@/commands/stream/videos-api.ts";
import { flag } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { UserError } from "@/core/errors.ts";
import { toLeaf } from "@/root/native.ts";
import { libFlag, videoPositional } from "./specs.ts";

interface ThumbnailArgs {
  video?: string;
  lib?: string;
  url?: string;
  file?: string;
}

/**
 * Which thumbnail source to use, or a UserError when the flags don't name exactly one.
 *
 * The endpoint takes either a URL it downloads or a raw image body, so the two
 * flags are mutually exclusive and one of them is required.
 */
export function thumbnailSource(
  url: string | undefined,
  file: string | undefined,
): { url: string } | { file: string } {
  const wantedUrl = url?.trim();
  const wantedFile = file?.trim();

  if (wantedUrl && wantedFile) {
    throw new UserError(
      "Pass either --url or --file, not both.",
      "The API takes one thumbnail source per call.",
    );
  }
  if (wantedUrl) {
    if (!/^https?:\/\/\S/i.test(wantedUrl)) {
      throw new UserError(`Not an http(s) URL: ${url}`);
    }
    return { url: wantedUrl };
  }
  if (wantedFile) return { file: wantedFile };

  throw new UserError(
    "A thumbnail is required.",
    "Pass --url <image-url> for bunny.net to download, or --file <image> to upload one.",
  );
}

export const streamVideoThumbnailCommand = stream.nativeFlow<ThumbnailArgs>()({
  command: "thumbnail [video]",
  describe: "Set a video's thumbnail image.",
  examples: [
    [
      "$0 stream videos thumbnail 1a2b3c4d-... --url https://example.com/thumb.jpg",
      "Have bunny.net download the image",
    ],
    [
      "$0 stream videos thumbnail 1a2b3c4d-... --file ./thumb.jpg",
      "Upload a local image",
    ],
    [
      "$0 stream videos thumbnail --file ./thumb.jpg",
      "Pick the video interactively",
    ],
    [
      "$0 stream videos thumbnail 1a2b3c4d-... --file ./thumb.jpg --lib 12345",
      "A video in a specific library",
    ],
  ],

  run: ({ video: ref, lib, url, file, profile, output, verbose, apiKey }) =>
    Effect.gen(function* () {
      const source = yield* fromLegacy(() => thumbnailSource(url, file));
      if ("file" in source) {
        const entry = yield* fromLegacy(() =>
          stat(source.file).catch(() => null),
        );
        if (!entry?.isFile())
          return yield* refuse(`Thumbnail file not found: ${source.file}`);
      }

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
      const status = yield* spinning("Setting thumbnail...", () =>
        setVideoThumbnail(client, libraryId, video.guid, source),
      );
      const document = {
        id: video.guid,
        title: video.title,
        updated: true,
        ...status,
      };
      if (output === "json") return document;

      const out = yield* Output;
      yield* out.success(`Set the thumbnail for ${video.title}.`);
      yield* out.dim(
        "It can take a moment to appear on the CDN. To pick a frame by time instead, pass --thumbnail-time to `videos upload` or `videos fetch` at ingest.",
      );
      return document;
    }),
  json: (document) => document,
  errors: {},
});

export const streamVideoThumbnailLeaf = toLeaf(streamVideoThumbnailCommand, {
  positionals: { video: videoPositional },
  flags: {
    lib: libFlag,
    url: flag.string(
      "url",
      "URL of the thumbnail image for bunny.net to download",
    ),
    file: flag.string("file", "Path to a local thumbnail image to upload"),
  },
});
