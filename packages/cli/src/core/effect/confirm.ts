import { Data, Effect } from "effect";
import type { OutputFormat } from "@/core/types.ts";
import { Interactivity } from "./interactivity.ts";
import { Prompt } from "./prompt.ts";

/** A confirmation is needed and nobody can give it: the output is JSON, or there is no terminal. */
export class ConfirmationNeedsForce extends Data.TaggedError(
  "ConfirmationNeedsForce",
)<{
  readonly message: string;
  readonly hint: string;
}> {}

/**
 * The check before a confirmation: with `--force` there is nothing to ask;
 * else somebody must be able to answer. Under `--output json` nobody is
 * asked, so `--force` is required there.
 */
export const requireConfirmable = (
  args: { readonly force?: boolean; readonly output: OutputFormat },
  refusal: { readonly message: string; readonly hint: string },
) =>
  Effect.gen(function* () {
    if (args.force) return;
    const interactivity = yield* Interactivity;
    if (yield* interactivity.canPrompt(args.output)) return;
    return yield* Effect.fail(new ConfirmationNeedsForce(refusal));
  });

/** A yes-or-no gate that `--force` answers. */
export const gateUnlessForced = (
  force: boolean | undefined,
  message: string,
) =>
  force
    ? Effect.succeed(true)
    : Effect.flatMap(Prompt, (prompt) => prompt.gate({ message }));
