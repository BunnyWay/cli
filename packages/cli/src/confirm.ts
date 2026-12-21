/**
 * Gates and offers. They look alike on screen and end differently:
 *
 * - A gate guards something destructive (`delete`, `rotate`, `deploy`).
 *   `--force` skips it. Declining stops the command (`Cancelled.`, exit 0).
 *   When nobody can answer (JSON output, or no terminal) it fails with
 *   `ConfirmationNeedsForce`: it never assumes yes.
 * - An offer proposes something extra ("Save to .env?"). Declining,
 *   or having nobody to ask, skips that step and the command carries on.
 *   Business-object actions make offers (objects.ts: saving to .env).
 * - An approval is a use case's own question, once it knows what it would do
 *   (the domain's `Approval` port, for an action that says `confirms`).
 *   `--force` skips it, and nobody to ask means yes: nothing it guards is
 *   destroyed. Declining does nothing, and the result says so (exit 0).
 */
import type { ApprovalService } from "@bunny.net/domain";
import { Data, Effect } from "effect";
import { Prompt, TerminalCapabilities } from "effect/cli";
import { Declined, outputMode, say } from "./output.ts";

export class ConfirmationNeedsForce extends Data.TaggedError("ConfirmationNeedsForce")<{
  readonly action: string;
}> {
  override get message() {
    return `${this.action} needs confirmation, and nobody can answer here`;
  }
  get hint() {
    return "Pass --force to go ahead without asking.";
  }
}

/** Ask before something destructive. Succeeds to go ahead; fails with `Declined` or `ConfirmationNeedsForce`. */
export const gate = (action: string, question: string, force: boolean) =>
  Effect.gen(function* () {
    if (force) return;
    yield* gateable(action, force);
    // Ctrl-C at the prompt is a no.
    const yes = yield* Prompt.run(Prompt.Confirm({ message: question, initial: false })).pipe(
      Effect.orElseSucceed(() => false),
    );
    if (!yes) return yield* new Declined();
  });

/**
 * Fail now if a gate later would, with nobody to answer: before any read a
 * command makes first (looking an id up by name), so a refused command sends nothing.
 */
export const gateable = (action: string, force: boolean) =>
  Effect.gen(function* () {
    if (force) return;
    const { canPrompt } = yield* TerminalCapabilities.TerminalCapabilities;
    if (!canPrompt || (yield* outputMode) === "json") return yield* new ConfirmationNeedsForce({ action });
  });

/** How a run answers a use case's own question: asked at a terminal, else yes. */
export const approval = (force: boolean) =>
  Effect.gen(function* () {
    const { canPrompt } = yield* TerminalCapabilities.TerminalCapabilities;
    const asks = !force && canPrompt && (yield* outputMode) !== "json";
    const context = yield* Effect.context<Prompt.Environment>();
    return {
      ask: (question) =>
        asks
          ? Prompt.run(Prompt.Confirm({ message: question, initial: true })).pipe(
              Effect.orElseSucceed(() => false),
              Effect.tap((yes) => (yes ? Effect.void : say("Cancelled."))),
              Effect.provide(context),
            )
          : Effect.succeed(true),
    } satisfies ApprovalService;
  });
