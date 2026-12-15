import { flag, positional } from "@/core/cli-spec/spec.ts";

/** `--lib` / `--library`, shared by every video command. */
export const libFlag = flag.string(
  "lib",
  "Video library ID (defaults to the linked library)",
  { alias: "library" },
);

/** The `[video]` positional. */
export const videoPositional = positional.string("video", "Video GUID");

/** `--force` / `-f` on a confirmed command. */
export const forceFlag = (describe = "Skip confirmation prompt") =>
  flag.boolean("force", describe, { alias: "f" });
