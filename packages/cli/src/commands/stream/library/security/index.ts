import type { CommandModule } from "yargs";
import { defineNamespace } from "@/core/define-namespace.ts";
import { streamSecurityDomainsNamespace } from "./domains/index.ts";
import { streamSecurityDrmNamespace } from "./drm/index.ts";
import { streamLibrarySecurityShowCommand } from "./show.ts";
import { streamSecurityTokensNamespace } from "./tokens/index.ts";
import { streamSecurityTokensRotateCommand } from "./tokens/rotate.ts";
import { streamLibrarySecurityUpdateCommand } from "./update.ts";

const subcommands: CommandModule[] = [
  streamLibrarySecurityShowCommand,
  streamLibrarySecurityUpdateCommand,
  streamSecurityTokensNamespace,
  streamSecurityDrmNamespace,
  streamSecurityDomainsNamespace,
  // Hidden: the old spelling of `security tokens rotate`.
  {
    ...streamSecurityTokensRotateCommand,
    command: "reset-token [library]",
    describe: false as never,
  },
];

export const streamLibrarySecurityNamespace = defineNamespace(
  "security",
  "Manage a video library's security settings: tokens, domains, direct play, Basic DRM.",
  subcommands,
);
