import { Effect } from "effect";
import { sharedErrors } from "@/core/effect/api-failures.ts";
import type { ConfirmationNeedsForce } from "@/core/effect/confirm.ts";
import { effectCommands } from "@/core/effect/define-effect-command.ts";
import { edgeLayer } from "@/core/effect/layer.ts";
import { LegacyFailure } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import type { PromptUnanswered } from "@/core/effect/prompt.ts";

/** The local commands (auth, config, skills, docs): the edge, and how their failures read. */
export const authCommands = effectCommands({
  layer: (args) => edgeLayer(args),
  errors: {
    ...sharedErrors,
    ConfirmationNeedsForce: (failure: ConfirmationNeedsForce) => ({
      message: failure.message,
      hint: failure.hint,
    }),
    PromptUnanswered: (failure: PromptUnanswered) => ({
      message: `No answer to "${failure.message}".`,
      hint: "Pass the value as a flag instead.",
    }),
  },
});

/** Fail the command with a message and an optional hint, as a thrown `UserError` read. */
export const refuse = (message: string, hint?: string) =>
  Effect.fail(
    new LegacyFailure({ message, ...(hint === undefined ? {} : { hint }) }),
  );

/** What a flow returns when the person said no: the command exits 1 after its message. */
export const CANCELLED = Symbol.for("@bunny.net/cli/auth/Cancelled");
export type Cancelled = typeof CANCELLED;

export const cancelled = (message: string) =>
  Effect.as(
    Effect.flatMap(Output, (output) => output.log(message)),
    CANCELLED,
  );

/** The exit code of a flow that may have been cancelled. */
export const exitUnlessDone = (result: unknown): 0 | 1 =>
  result === CANCELLED ? 1 : 0;
