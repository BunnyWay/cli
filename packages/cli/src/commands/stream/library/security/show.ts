import { Effect } from "effect";
import { confirmUnlessForced, stream } from "@/commands/stream/effect.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { requireConfirmable } from "@/core/effect/confirm.ts";
import { Output } from "@/core/effect/output.ts";
import { maskSecret } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";
import {
  streamSecurityGet,
  streamSecurityResetToken,
  streamSecurityTokenKey,
} from "@/tools/stream/index.ts";
import { resolveLibraryRef } from "../library-ref.ts";
import { runTool, toolContextFor } from "../tool-run.ts";
import { formatSecuritySettings } from "./render.ts";

interface SecurityShowArgs {
  library?: string;
  showSecret?: boolean;
  rotate?: boolean;
  force?: boolean;
}

const REFUSAL = {
  message: "Resetting the token key needs confirmation.",
  hint: "Pass --force to reset it without a prompt.",
};

export const streamLibrarySecurityShowCommand =
  stream.nativeFlow<SecurityShowArgs>()({
    command: "show [library]",
    describe:
      "Show a video library's security settings, including the token authentication key (masked).",
    examples: [
      [
        "$0 stream libraries security show my-library",
        "Show security settings",
      ],
      [
        "$0 stream libraries security show my-library --show-secret",
        "Also reveal the token authentication key",
      ],
      [
        "$0 stream libraries security show my-library --rotate",
        "Reset the token key, then show the new one (masked)",
      ],
      [
        "$0 stream libraries security show my-library --rotate --force",
        "Reset the token key without asking",
      ],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const { library, showSecret, rotate, force, output } = args;
        if (rotate) yield* requireConfirmable({ force, output }, REFUSAL);

        const ctx = yield* toolContextFor(args);
        const lib = yield* resolveLibraryRef(ctx, library, {
          output,
          offerLink: !rotate,
          force: rotate ? force : undefined,
        });
        const out = yield* Output;

        if (rotate) {
          const approved = yield* confirmUnlessForced(
            { force, output },
            REFUSAL,
            `Reset the token key for ${lib.name}? Signed URLs issued with the old key stop working.`,
          );
          if (!approved) {
            yield* out.log("Cancelled.");
            return null;
          }
          yield* runTool(
            "Resetting the token key...",
            streamSecurityResetToken,
            ctx,
            { library: lib.id },
          );
          if (output !== "json") {
            yield* out.success(
              `Reset the token authentication key for video library ${lib.name}.`,
            );
          }
        }

        const security = yield* runTool(
          "Fetching security settings...",
          streamSecurityGet,
          ctx,
          { library: lib.id },
        );
        // The key is optional extra: a library without a linked Pull Zone still shows its settings.
        const token = security.pullZoneId
          ? yield* runTool(
              "Fetching the token key...",
              streamSecurityTokenKey,
              ctx,
              { library: lib.id },
            ).pipe(Effect.catchAllCause(() => Effect.succeed(undefined)))
          : undefined;

        if (output !== "json") {
          yield* out.log(
            formatSecuritySettings(
              security,
              output,
              token
                ? { key: token.key, reveal: Boolean(showSecret) }
                : undefined,
            ),
          );
          if (token && showSecret) {
            yield* out.warn("Treat the token key like a password.");
          } else if (token) {
            yield* out.dim(
              "Token key masked. Pass --show-secret to reveal it.",
            );
          }
        }
        return {
          ...security,
          rotated: rotate ?? false,
          tokenKey: token
            ? showSecret
              ? token.key
              : maskSecret(token.key)
            : null,
        };
      }),
    json: (result) => result,
    errors: {},
  });

export const streamLibrarySecurityShowLeaf = toLeaf(
  streamLibrarySecurityShowCommand,
  {
    positionals: {
      library: positional.string("library", "Video library name or ID"),
    },
    flags: {
      showSecret: {
        ...flag.boolean(
          "show-secret",
          "Reveal the token authentication key (masked by default)",
        ),
        default: false,
      },
      rotate: {
        ...flag.boolean(
          "rotate",
          "Reset the token key used for CDN and embed view tokens; every signed URL issued with the old key stops working",
        ),
        default: false,
      },
      force: {
        ...flag.boolean("force", "Skip the rotation confirmation", {
          alias: "f",
        }),
        default: false,
      },
    },
  },
);
