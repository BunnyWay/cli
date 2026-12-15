import { flag } from "@/core/cli-spec/spec.ts";

/** `--lib`, shared by every collection command. */
export const libFlag = flag.string(
  "lib",
  "Video library ID (defaults to the linked library)",
  { alias: "library" },
);
