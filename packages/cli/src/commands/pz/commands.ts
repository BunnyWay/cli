import { withClients } from "@/catalogue/clients.ts";
import type { CatalogueInputError } from "@/catalogue/operation.ts";
import { sharedErrors } from "@/core/effect/api-failures.ts";
import { effectCommands } from "@/core/effect/define-effect-command.ts";
import type { PromptUnanswered } from "@/core/effect/prompt.ts";
import type { NoPullZones } from "./link.ts";

/** The hand-written pull zone commands: the edge, the generated clients, and how their failures read. */
export const pz = effectCommands({
  layer: withClients,
  errors: {
    ...sharedErrors,
    CatalogueInputError: (failure: CatalogueInputError) => ({
      message: failure.message,
      ...(failure.hint === undefined ? {} : { hint: failure.hint }),
    }),
    PromptUnanswered: (failure: PromptUnanswered) => ({
      message: `No answer to "${failure.message}".`,
      hint: "Pass the pull zone ID instead.",
    }),
    NoPullZones: (_: NoPullZones) => ({
      message: "No pull zones found.",
      hint: 'Run "bunny pz create" to create one.',
    }),
  },
});
