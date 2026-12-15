import { Data, Effect } from "effect";
import { positional, type Spec } from "@/core/cli-spec/spec.ts";
import { sharedErrors } from "@/core/effect/api-failures.ts";
import type { ConfirmationNeedsForce } from "@/core/effect/confirm.ts";
import { effectCommands } from "@/core/effect/define-effect-command.ts";
import { edgeLayer } from "@/core/effect/layer.ts";
import type { PromptUnanswered } from "@/core/effect/prompt.ts";
import { ARG_DATABASE_ID } from "./constants.ts";

/** A refusal of the family's own: a missing answer, a flag combination, a value that does not fit. */
export class DbRefused extends Data.TaggedError("DbRefused")<{
  readonly message: string;
  readonly hint?: string;
}> {}

/** Fail with a refusal of the family's own. */
export const refuse = (message: string, hint?: string) =>
  Effect.fail(
    new DbRefused(hint === undefined ? { message } : { message, hint }),
  );

/** A question left unanswered (cancelled, or nobody there) reads as `message`, as the old prompts did. */
export const answered =
  (message: string, hint?: string) =>
  <A, E, R>(effect: Effect.Effect<A, E | PromptUnanswered, R>) =>
    Effect.catchTag(
      effect as Effect.Effect<A, PromptUnanswered, R>,
      "PromptUnanswered",
      () => refuse(message, hint),
    ) as Effect.Effect<A, Exclude<E, PromptUnanswered> | DbRefused, R>;

const dbErrors = {
  ...sharedErrors,
  DbRefused: (failure: DbRefused) => ({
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
          message:
            "Confirmation required, but stdin is not an interactive terminal.",
          hint: "Re-run with --force to skip the confirmation.",
        }
      : { message: `No answer to "${failure.message}".` },
};

/** The family's commands: the edge's services, worded by the shared table and the family's own entries. */
export const db = effectCommands({ layer: edgeLayer, errors: dbErrors });

/** The `[database-id]` positional most commands take. */
export const databaseIdPositional = positional.string(
  ARG_DATABASE_ID,
  "Database ID (db_<ulid>). Auto-detected from BUNNY_DATABASE_URL in .env if omitted.",
);

/** A spec with a default shown in help and applied by the parser. */
export const withDefault = <V>(
  spec: Spec<V>,
  value: string | number | boolean,
): Spec<V> => ({ ...spec, default: value });

/** A spec whose value must be one of `choices`. */
export const withChoices = <V>(
  spec: Spec<V>,
  choices: ReadonlyArray<string>,
): Spec<V> => ({ ...spec, choices });

/** Split a comma-separated flag value into trimmed parts. */
export const splitList = <T extends string = string>(value: string): T[] =>
  value.split(",").map((part) => part.trim()) as T[];
