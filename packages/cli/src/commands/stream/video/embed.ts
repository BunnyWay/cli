import { Effect } from "effect";
import {
  resolveVideoInteractive,
  streamLibraryContext,
} from "@/commands/stream/context.ts";
import { fromLegacy, spinning, stream } from "@/commands/stream/effect.ts";
import { resolveConfig } from "@/config/index.ts";
import { flag } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { toolContext } from "@/core/tool-context.ts";
import { toLeaf } from "@/root/native.ts";
import { streamSecurityTokenKey } from "@/tools/stream/index.ts";
import { embedUrl, parseDuration, signEmbedUrl } from "./embed-url.ts";
import { libFlag, videoPositional } from "./specs.ts";

interface VideoEmbedArgs {
  video?: string;
  lib?: string;
  expires?: string;
}

export const streamVideoEmbedCommand = stream.nativeFlow<VideoEmbedArgs>()({
  command: "embed [video]",
  describe:
    "Print a video's player embed URL, signed when the library requires embed view tokens.",
  examples: [
    ["$0 stream videos embed 1a2b3c4d-...", "Print the embed URL"],
    [
      "$0 stream videos embed 1a2b3c4d-... --expires 30m",
      "Sign it for 30 minutes on a token-protected library",
    ],
    [
      "$0 stream videos embed 1a2b3c4d-... --lib 12345",
      "A video in a specific library",
    ],
  ],
  run: ({ video: ref, lib, expires, profile, output, verbose, apiKey }) =>
    Effect.gen(function* () {
      const ttl = yield* fromLegacy(() => parseDuration(expires ?? "1h"));
      const { library, libraryId, client } = yield* streamLibraryContext({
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

      const url = embedUrl(libraryId, video.guid);
      const signed = library.PlayerTokenAuthenticationEnabled ?? false;
      let result = url;
      let expiresAt: number | undefined;
      if (signed) {
        // The token key lives on the linked Pull Zone; it is used here and never printed.
        const config = yield* fromLegacy(() =>
          resolveConfig(profile, apiKey, verbose),
        );
        const { key } = yield* spinning("Fetching the token key...", () =>
          streamSecurityTokenKey.invoke(toolContext(config, { verbose }), {
            library: libraryId,
          }),
        );
        expiresAt = Math.floor(Date.now() / 1000) + ttl;
        result = signEmbedUrl(url, video.guid, key, expiresAt);
      }
      const document = {
        id: video.guid,
        libraryId,
        url: result,
        signed,
        expires: expiresAt ? new Date(expiresAt * 1000).toISOString() : null,
      };
      if (output === "json") return document;

      const out = yield* Output;
      yield* out.log(result);
      if (document.expires)
        yield* out.dim(`Signed; valid until ${document.expires}.`);
      return document;
    }),
  json: (document) => document,
  errors: {},
});

export const streamVideoEmbedLeaf = toLeaf(streamVideoEmbedCommand, {
  positionals: { video: videoPositional },
  flags: {
    lib: libFlag,
    expires: {
      ...flag.string(
        "expires",
        "How long a signed URL stays valid, e.g. 30m, 1h, 7d (only used when embed tokens are on)",
      ),
      default: "1h",
    },
  },
});
