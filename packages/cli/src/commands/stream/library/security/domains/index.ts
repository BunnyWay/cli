import { defineNamespace } from "@/core/define-namespace.ts";
import { streamSecurityDomainsAllowCommand } from "./allow.ts";
import { streamSecurityDomainsBlockCommand } from "./block.ts";
import { streamSecurityDomainsRemoveCommand } from "./remove.ts";

export const streamSecurityDomainsNamespace = defineNamespace(
  "domains",
  "Allow, block, or remove the domains a video library's videos can be embedded on.",
  [
    streamSecurityDomainsAllowCommand,
    streamSecurityDomainsBlockCommand,
    streamSecurityDomainsRemoveCommand,
  ],
);
