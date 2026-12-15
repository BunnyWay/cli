import { flag, positional } from "@/core/cli-spec/spec.ts";

/** `[domain]`, which every zone command reads as a name or a numeric ID. */
export const DOMAIN_POSITIONAL = positional.string(
  "domain",
  "Domain or zone ID",
);

/** `--force`, `-f`. */
export const FORCE_FLAG = flag.boolean("force", "Skip confirmation prompt", {
  alias: "f",
});
