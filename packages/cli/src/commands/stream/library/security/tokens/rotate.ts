import { resolveLibraryRef } from "@/commands/stream/library/library-ref.ts";
import {
  forceOption,
  libraryPositional,
} from "@/commands/stream/library/security/shared.ts";
import { defineToolCommand } from "@/core/define-tool-command.ts";
import { logger } from "@/core/logger.ts";
import { confirm, requireConfirmable } from "@/core/ui.ts";
import { streamSecurityResetToken } from "@/tools/stream/index.ts";

export const streamSecurityTokensRotateCommand = defineToolCommand({
  tool: streamSecurityResetToken,
  command: "rotate [library]",
  describe:
    "Rotate a video library's CDN and embed view token key. Every signed URL issued with the old key stops working.",
  progress: "Resetting the token key...",

  examples: [
    [
      "$0 stream libraries security tokens rotate my-library",
      "Rotate the token key (confirms first)",
    ],
  ],

  builder: (yargs) => forceOption(libraryPositional(yargs)),

  prepare: async ({ library, output, force }, ctx) => {
    requireConfirmable(output, {
      force,
      message: "Resetting the token key needs confirmation.",
      hint: "Pass --force to reset it without a prompt.",
    });
    const lib = await resolveLibraryRef(ctx, library, { output, force });
    return {
      input: { library: lib.id },
      confirm: () =>
        confirm(
          `Reset the token key for ${lib.name}? Signed URLs issued with the old key stop working.`,
          { force },
        ),
    };
  },

  render: ({ library }) => {
    logger.success(
      `Reset the token authentication key for video library ${library}.`,
    );
    logger.dim(
      "Run `bunny stream libraries security show --show-secret` to see the new key.",
    );
  },
});
