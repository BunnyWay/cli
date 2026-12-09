import { resolveLibraryRef } from "@/commands/stream/library/library-ref.ts";
import {
  emitSecurityResult,
  libraryPositional,
} from "@/commands/stream/library/security/shared.ts";
import { DONE, defineToolCommand } from "@/core/define-tool-command.ts";
import { logger } from "@/core/logger.ts";
import { withSpinner } from "@/core/ui.ts";
import {
  streamSecurityGet,
  streamSecurityUpdate,
} from "@/tools/stream/index.ts";

export function drmToggleCommand(enable: boolean) {
  const verb = enable ? "enable" : "disable";
  const state = enable ? "on" : "off";
  let name = "";
  return defineToolCommand({
    tool: streamSecurityUpdate,
    command: `${verb} [library]`,
    describe: `Turn ${state} MediaCage Basic DRM for a video library.`,
    progress: `Turning ${state} Basic DRM...`,
    examples: [
      [
        `$0 stream libraries security drm ${verb} my-library`,
        `Turn ${state} Basic DRM`,
      ],
    ],

    builder: (yargs) => libraryPositional(yargs),

    prepare: async ({ library, output }, ctx) => {
      const lib = await resolveLibraryRef(ctx, library, { output });
      name = lib.name;
      const security = await withSpinner("Fetching security settings...", () =>
        streamSecurityGet.invoke(ctx, { library: lib.id }),
      );
      if (security.drm.enabled === enable) {
        emitSecurityResult(
          {
            library: lib.id,
            complete: true,
            changes: [{ change: `Basic DRM ${state}`, status: "skipped" }],
          },
          output,
        );
        return DONE;
      }
      return { input: { library: lib.id, settings: { drmBasic: enable } } };
    },

    emit: (result, { output }) => {
      if (output === "json" || !result.complete) {
        emitSecurityResult(result, output);
        return true;
      }
      logger.success(`Turned ${state} MediaCage Basic DRM for ${name}.`);
      return true;
    },

    render: () => {},
  });
}
