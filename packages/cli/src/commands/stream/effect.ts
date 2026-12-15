import { Progress } from "@bunny.net/effect-kit";
import { Effect, Option } from "effect";
import { withClients } from "@/catalogue/clients.ts";
import type { CatalogueInputError } from "@/catalogue/operation.ts";
import { sharedErrors } from "@/core/effect/api-failures.ts";
import {
  type ConfirmationNeedsForce,
  gateUnlessForced,
  requireConfirmable,
} from "@/core/effect/confirm.ts";
import {
  effectCommands,
  type NativeCommand,
} from "@/core/effect/define-effect-command.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import {
  fromLegacy,
  LegacyFailure,
  legacyFailureFrom,
} from "@/core/effect/legacy.ts";
import { Output, type OutputService } from "@/core/effect/output.ts";
import type { PromptUnanswered } from "@/core/effect/prompt.ts";
import type { GlobalArgs, OutputFormat } from "@/core/types.ts";

/** How the failures every `bunny stream` command shares are worded. */
export const streamErrors = {
  ...sharedErrors,
  // A gate nobody could answer reads as it did on the old stack; any other unanswered prompt is a cancel.
  PromptUnanswered: (failure: PromptUnanswered) =>
    failure.operation === "gate" || failure.operation === "typed-gate"
      ? {
          message:
            "Confirmation required, but stdin is not an interactive terminal.",
          hint: "Re-run with --force to skip the confirmation.",
        }
      : { message: "Cancelled." },
  CatalogueInputError: (failure: CatalogueInputError) => ({
    message: failure.message,
    ...(failure.hint === undefined ? {} : { hint: failure.hint }),
  }),
  ConfirmationNeedsForce: (failure: ConfirmationNeedsForce) => ({
    message: failure.message,
    hint: failure.hint,
  }),
};

/** `bunny stream` on the Effect root: the edge services and the Core clients, and the family's error wording. */
export const stream = effectCommands({
  layer: withClients,
  errors: streamErrors,
});

/** An expected refusal, worded as a `UserError` was. */
export const userError = (message: string, hint?: string): LegacyFailure =>
  new LegacyFailure({ message, ...(hint === undefined ? {} : { hint }) });

/** Fail with an expected refusal. */
export const refuse = (message: string, hint?: string) =>
  Effect.fail(userError(message, hint));

/** Old-stack work under a spinner. */
export const spinning = <A>(label: string, run: () => A | Promise<A>) =>
  Progress.step(label)(fromLegacy(run));

/** Old-stack work under a spinner whose label the work itself steers. */
export const steered = <A>(
  label: string,
  run: (relabel: (text: string) => void) => A | Promise<A>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const progress = yield* Progress;
      const step = yield* progress.start(label);
      return yield* fromLegacy(() =>
        run((text) => Effect.runSync(step.relabel(text))),
      );
    }),
  );

/** Whether a question can be asked and answered. */
export const canPrompt = (output: OutputFormat | undefined) =>
  Effect.flatMap(Interactivity, (interactivity) =>
    interactivity.canPrompt(output ?? "text"),
  );

/** A cancelled prompt becomes the command's own refusal. */
export const orRefuse =
  (message: string, hint?: string) =>
  <A, E, R>(effect: Effect.Effect<A, E | PromptUnanswered, R>) =>
    Effect.catchIf(
      effect,
      (error): error is PromptUnanswered =>
        typeof error === "object" &&
        error !== null &&
        (error as { _tag?: unknown })._tag === "PromptUnanswered",
      () => refuse(message, hint),
    ) as Effect.Effect<A, Exclude<E, PromptUnanswered> | LegacyFailure, R>;

/** The old `requireConfirmable` then `confirm(question, { force })`: `true` to go on. */
export const confirmUnlessForced = (
  args: { readonly force?: boolean; readonly output: OutputFormat },
  refusal: { readonly message: string; readonly hint: string },
  question: string,
) =>
  Effect.zipRight(
    requireConfirmable(args, refusal),
    gateUnlessForced(args.force, question),
  );

/** `Output` as plain functions, for old-stack callbacks that print while they run. */
export const syncOutput = Effect.map(
  Output,
  (output): { readonly [K in keyof OutputService]: (text?: string) => void } =>
    Object.fromEntries(
      Object.entries(output).map(([key, write]) => [
        key,
        (text?: string) =>
          Effect.runSync(
            (write as (text?: string) => Effect.Effect<void>)(text ?? ""),
          ),
      ]),
    ) as never,
);

/** Run another command of the family in this one, its failures surfacing as this command's. */
export const handOff = <A>(command: NativeCommand<A>, args: A & GlobalArgs) =>
  Effect.catchTag(command.run(args), "WordedFailure", (failure) =>
    Option.match(legacyFailureFrom(failure.error), {
      onSome: (legacy) => Effect.fail(legacy),
      onNone: () => Effect.die(failure.error),
    }),
  );

export { fromLegacy };
