import { defineNamespace } from "@/core/define-namespace.ts";
import { streamSecurityTokensDisableCommand } from "./disable.ts";
import { streamSecurityTokensEnableCommand } from "./enable.ts";
import { streamSecurityTokensRotateCommand } from "./rotate.ts";

export const streamSecurityTokensNamespace = defineNamespace(
  "tokens",
  "Turn token authentication on or off for embeds and CDN URLs, and rotate the token key.",
  [
    streamSecurityTokensEnableCommand,
    streamSecurityTokensDisableCommand,
    streamSecurityTokensRotateCommand,
  ],
);
