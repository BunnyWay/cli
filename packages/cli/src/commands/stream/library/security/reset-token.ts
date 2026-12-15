import { Effect } from "effect";
import { confirmUnlessForced, stream } from "@/commands/stream/effect.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { requireConfirmable } from "@/core/effect/confirm.ts";
import { Output } from "@/core/effect/output.ts";
import { toLeaf } from "@/root/native.ts";
import { streamSecurityResetToken } from "@/tools/stream/index.ts";
import { resolveLibraryRef } from "../library-ref.ts";
import { runTool, toolContextFor } from "../tool-run.ts";

interface ResetTokenArgs {
  library?: string;
  force?: boolean;
}

const REFUSAL = {
  message: "Resetting the token key needs confirmation.",
  hint: "Pass --force to reset it without a prompt.",
};

export const streamLibrarySecurityResetTokenCommand =
  stream.nativeFlow<ResetTokenArgs>()({
    command: "reset-token [library]",
    describe:
      "Rotate a video library's CDN and embed view token key. Every signed URL issued with the old key stops working.",
    run: (args) =>
      Effect.gen(function* () {
        const { library, output, force } = args;
        yield* requireConfirmable({ force, output }, REFUSAL);
        const ctx = yield* toolContextFor(args);
        const lib = yield* resolveLibraryRef(ctx, library, { output, force });
        const out = yield* Output;
        const approved = yield* confirmUnlessForced(
          { force, output },
          REFUSAL,
          `Reset the token key for ${lib.name}? Signed URLs issued with the old key stop working.`,
        );
        if (!approved) {
          yield* out.log("Cancelled.");
          return null;
        }
        const result = yield* runTool(
          "Resetting the token key...",
          streamSecurityResetToken,
          ctx,
          { library: lib.id },
        );
        if (output !== "json") {
          yield* out.success(
            `Reset the token authentication key for video library ${result.library}.`,
          );
          yield* out.dim(
            "Run `bunny stream libraries security show --show-secret` to see the new key.",
          );
        }
        return result;
      }),
    json: (result) => result,
    errors: {},
  });

// Hidden: the old spelling of `security show --rotate`.
export const streamLibrarySecurityResetTokenLeaf = toLeaf(
  streamLibrarySecurityResetTokenCommand,
  {
    hidden: true,
    positionals: {
      library: positional.string("library", "Video library name or ID"),
    },
    flags: {
      force: flag.boolean("force", "Skip the confirmation prompt", {
        alias: "f",
      }),
    },
  },
);
