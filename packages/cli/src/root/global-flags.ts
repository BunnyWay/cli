import type { Help } from "@/core/cli-spec/spec.ts";

/** The global flags as help shows them under every command; the yargs router still declares its own copy. */
export const GLOBAL_HELP: ReadonlyArray<Help> = [
  {
    names: ["profile", "p"],
    describe: "Configuration profile to use",
    type: "string",
    default: "default",
  },
  {
    names: ["output", "o"],
    describe: "Output format",
    type: "string",
    choices: ["text", "json", "table", "csv", "markdown"],
    default: "text",
  },
  {
    names: ["api-key"],
    describe: "API key (takes priority over profile and environment)",
    type: "string",
  },
  {
    names: ["verbose", "v"],
    describe: "Enable verbose output",
    type: "boolean",
    default: false,
  },
  { names: ["help"], describe: "Show help", type: "boolean" },
  { names: ["version"], describe: "Show version number", type: "boolean" },
];
