import { Data, Layer } from "effect";
import { withClients } from "@/catalogue/clients.ts";
import type { CatalogueInputError } from "@/catalogue/operation.ts";
import { bunnyDnsLive } from "@/commands/dns/bunny-dns.ts";
import { sharedErrors } from "@/core/effect/api-failures.ts";
import type { ConfirmationNeedsForce } from "@/core/effect/confirm.ts";
import { effectCommands } from "@/core/effect/define-effect-command.ts";
import type { PromptUnanswered } from "@/core/effect/prompt.ts";
import { hostnameServicesLayer } from "@/core/hostnames/live.ts";
import type { StorageZoneNotFound } from "./zones.ts";

/** A command refuses its input before sending anything: conflicting flags, a missing value. */
export class StorageRefused extends Data.TaggedError("StorageRefused")<{
  readonly message: string;
  readonly hint?: string;
}> {}

/** Every hand-written storage command runs on this: the edge, the generated clients, the custom-domain flow's services, and how storage failures read. */
export const storage = effectCommands({
  layer: (args) =>
    Layer.provideMerge(
      Layer.mergeAll(hostnameServicesLayer, bunnyDnsLive),
      withClients(args),
    ),
  errors: {
    ...sharedErrors,
    CatalogueInputError: (failure: CatalogueInputError) => ({
      message: failure.message,
      ...(failure.hint === undefined ? {} : { hint: failure.hint }),
    }),
    ConfirmationNeedsForce: (failure: ConfirmationNeedsForce) => ({
      message: failure.message,
      hint: failure.hint,
    }),
    PromptUnanswered: (failure: PromptUnanswered) => ({
      message: `No answer to "${failure.message}".`,
      hint:
        failure.operation === "gate" || failure.operation === "typed-gate"
          ? "Re-run with --force to skip the confirmation."
          : "Pass the value as a flag instead.",
    }),
    StorageRefused: (failure: StorageRefused) => ({
      message: failure.message,
      ...(failure.hint === undefined ? {} : { hint: failure.hint }),
    }),
    StorageZoneNotFound: (failure: StorageZoneNotFound) => ({
      message: `No storage zone found for "${failure.ref}".`,
      hint: 'Run "bunny storage zones list" to see your zones.',
    }),
    StorageZoneRequired: {
      message: "A storage zone is required.",
      hint: "Pass the zone name or ID, or link one with `bunny storage link`.",
    },
    NoStorageZones: {
      message: "No storage zones found.",
      hint: 'Create one with "bunny storage zones create <name>".',
    },
  },
});
