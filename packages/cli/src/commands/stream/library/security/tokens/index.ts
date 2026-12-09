import { defineNamespace } from "@/core/define-namespace.ts";
import { streamSecurityTokensEnableCommand } from "./enable.ts";

export const streamSecurityTokensNamespace = defineNamespace(
  "tokens",
  "Turn token authentication on or off for embeds and CDN URLs, and rotate the token key.",
  [streamSecurityTokensEnableCommand],
);
