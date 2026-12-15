import { Data, Effect } from "effect";
import { withClients } from "@/catalogue/clients.ts";
import type { CatalogueInputError } from "@/catalogue/operation.ts";
import {
  type SharedFailure,
  sharedErrors,
} from "@/core/effect/api-failures.ts";
import type { ConfirmationNeedsForce } from "@/core/effect/confirm.ts";
import {
  effectCommands,
  messageOf,
} from "@/core/effect/define-effect-command.ts";
import type { PromptUnanswered } from "@/core/effect/prompt.ts";

/** An expected refusal of the family's own: what `UserError` was on the old stack. */
export class DnsRefused extends Data.TaggedError("DnsRefused")<{
  readonly message: string;
  readonly hint?: string;
}> {}

/** Fail with a refusal. */
export const refuse = (message: string, hint?: string) =>
  Effect.fail(
    new DnsRefused(hint === undefined ? { message } : { message, hint }),
  );

interface ThrownRefusal {
  readonly isUserError: true;
  readonly message: string;
  readonly hint?: string;
}

const isRefusal = (thrown: unknown): thrown is ThrownRefusal =>
  typeof thrown === "object" &&
  thrown !== null &&
  "isUserError" in thrown &&
  thrown.isUserError === true;

/** Run a pure helper that throws `UserError`; what it throws becomes a `DnsRefused`, anything else a defect. */
export const attempt = <A>(run: () => A): Effect.Effect<A, DnsRefused> =>
  Effect.try({ try: run, catch: (thrown) => thrown }).pipe(
    Effect.catchAll((thrown) =>
      isRefusal(thrown)
        ? refuse(
            thrown.message,
            typeof thrown.hint === "string" ? thrown.hint : undefined,
          )
        : Effect.die(thrown),
    ),
  );

const familyErrors = {
  ...sharedErrors,
  DnsRefused: (failure: DnsRefused) => ({
    message: failure.message,
    ...(failure.hint === undefined ? {} : { hint: failure.hint }),
  }),
  CatalogueInputError: (failure: CatalogueInputError) => ({
    message: failure.message,
    ...(failure.hint === undefined ? {} : { hint: failure.hint }),
  }),
  ConfirmationNeedsForce: (failure: ConfirmationNeedsForce) => ({
    message: failure.message,
    hint: failure.hint,
  }),
  PromptUnanswered: (failure: PromptUnanswered) =>
    failure.operation === "gate" || failure.operation === "typed-gate"
      ? {
          message: "No confirmation was given.",
          hint: "Re-run with --force to skip the confirmation.",
        }
      : {
          message: `No answer to "${failure.message.replace(/:\s*$/, "")}".`,
          hint: "Pass the value as an argument or flag instead.",
        },
};

/** `bunny dns` on the Effect root: the edge and the API clients, and how the family's failures read. */
export const dns = effectCommands({ layer: withClients, errors: familyErrors });

/** A failure the family words, as a sentence for a command that reports it and goes on. */
export const failureMessage = (
  failure:
    | SharedFailure
    | CatalogueInputError
    | DnsRefused
    | ConfirmationNeedsForce
    | PromptUnanswered,
): string => messageOf(familyErrors, failure);
