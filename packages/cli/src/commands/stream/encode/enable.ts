import { Progress } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { call } from "@/catalogue/operation.ts";
import {
  toLibraryModel,
  toSafeVideoLibrary,
  type VideoLibraryUpdateModel,
} from "@/commands/stream/api.ts";
import { fromLegacy, spinning, stream } from "@/commands/stream/effect.ts";
import { resolveLibraryInteractive } from "@/commands/stream/interactive.ts";
import {
  CODEC_CHOICES,
  type LibrarySettingsArgs,
  librarySettingsFromFlags,
  PREMIUM_BILLING_NOTE,
  RESOLUTION_CHOICES,
} from "@/commands/stream/library/flags.ts";
import { flag } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";

interface EncodeEnableArgs
  extends Pick<LibrarySettingsArgs, "jit" | "codecs" | "resolutions"> {
  lib?: string;
}

/**
 * The update body for switching a library to premium encoding.
 *
 * EncodingTier 1 is the whole point of the command, so it is always sent; the
 * optional flags ride along in the same request.
 */
function encodeEnableBody(args: EncodeEnableArgs): VideoLibraryUpdateModel {
  return {
    ...librarySettingsFromFlags({
      jit: args.jit,
      codecs: args.codecs,
      resolutions: args.resolutions,
    }),
    EncodingTier: 1,
  };
}

export const streamEncodeEnableCommand = stream.nativeFlow<EncodeEnableArgs>()({
  command: "enable",
  describe: "Switch a video library to premium encoding.",
  examples: [
    [
      "$0 stream encode enable",
      "Enable premium encoding on the linked library",
    ],
    ["$0 stream encode enable --lib 12345 --jit", "Also enable JIT encoding"],
    [
      "$0 stream encode enable --codecs x264,vp9 --resolutions 720p,1080p",
      "Enable premium encoding with codecs and resolutions in one call",
    ],
  ],

  run: (args) =>
    Effect.gen(function* () {
      const { lib, profile, output, verbose, apiKey } = args;
      // Validate the flags before any network call.
      const body = yield* fromLegacy(() => encodeEnableBody(args));

      const library = yield* resolveLibraryInteractive(lib, {
        output,
        offerLink: true,
      });

      const out = yield* Output;
      // Text runs see the cost before the request; json output stays machine-clean.
      if (output !== "json") yield* out.warn(PREMIUM_BILLING_NOTE);

      const updated = yield* Progress.step("Enabling premium encoding...")(
        Effect.map(
          call("stream.libraries.update", {
            path: { id: library.Id as number },
            body,
          }),
          toLibraryModel,
        ),
      );

      if (output === "json")
        return updated
          ? toSafeVideoLibrary(updated)
          : { Id: library.Id, ...body };

      yield* out.success(
        `Premium encoding enabled on ${updated?.Name ?? library.Name}.`,
      );
      yield* out.dim(`Changed: ${Object.keys(body).join(", ")}.`);
      return null;
    }),
  json: (result) => result,
  errors: {},
});

export const streamEncodeEnableLeaf = toLeaf(streamEncodeEnableCommand, {
  flags: {
    lib: flag.string(
      "lib",
      "Video library ID (defaults to the linked library)",
      { alias: "library" },
    ),
    jit: flag.boolean(
      "jit",
      "Enable just-in-time encoding, which premium unlocks (--no-jit disables it)",
    ),
    codecs: flag.string(
      "codecs",
      `Output codecs, comma-separated: ${CODEC_CHOICES.join(", ")}`,
    ),
    resolutions: flag.string(
      "resolutions",
      `Enabled resolutions, comma-separated: ${RESOLUTION_CHOICES.join(", ")}`,
    ),
  },
});
