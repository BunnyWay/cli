import { defineNamespace } from "@/core/define-namespace.ts";
import { streamSecurityDrmDisableCommand } from "./disable.ts";
import { streamSecurityDrmEnableCommand } from "./enable.ts";

export const streamSecurityDrmNamespace = defineNamespace(
  "drm",
  "Turn MediaCage Basic DRM on or off.",
  [streamSecurityDrmEnableCommand, streamSecurityDrmDisableCommand],
);
