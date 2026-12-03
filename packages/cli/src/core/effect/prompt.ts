import { Context, Data, type Effect, type Redacted } from "effect";

/** Which prompt went unanswered. A command words a refused gate differently from a cancelled pick. */
export type PromptOperation =
  | "select"
  | "multiselect"
  | "text"
  | "password"
  | "confirm"
  | "gate"
  | "typed-gate";

/**
 * A prompt ended without an answer: the person cancelled it, or nobody is
 * there to answer. `core/ui.ts` reports both the same way, so there is one
 * failure for both.
 */
export class PromptUnanswered extends Data.TaggedError("PromptUnanswered")<{
  readonly operation: PromptOperation;
  /** The question that was asked. */
  readonly message: string;
}> {}

export interface PromptChoice<T> {
  readonly title: string;
  readonly value: T;
  readonly description?: string;
  /** For a multiselect: whether the choice starts selected. */
  readonly selected?: boolean;
}

export interface SelectQuestion<T> {
  readonly message: string;
  readonly choices: ReadonlyArray<PromptChoice<T>>;
  /** Index of the choice the cursor starts on. */
  readonly initial?: number;
}

export interface MultiselectQuestion<T> {
  readonly message: string;
  readonly choices: ReadonlyArray<PromptChoice<T>>;
  readonly hint?: string;
  readonly instructions?: string | false;
}

export interface TextQuestion {
  readonly message: string;
  readonly initial?: string;
  /** `true` to accept, or the message to show. */
  readonly validate?: (value: string) => true | string;
}

export interface ConfirmQuestion {
  readonly message: string;
  readonly initial?: boolean;
}

export interface PromptService {
  readonly select: <T>(
    question: SelectQuestion<T>,
  ) => Effect.Effect<T, PromptUnanswered>;
  readonly multiselect: <T>(
    question: MultiselectQuestion<T>,
  ) => Effect.Effect<ReadonlyArray<T>, PromptUnanswered>;
  readonly text: (
    question: TextQuestion,
  ) => Effect.Effect<string, PromptUnanswered>;
  /** Text typed without being shown, handed on wrapped so that nothing prints it by accident. */
  readonly password: (question: {
    readonly message: string;
  }) => Effect.Effect<Redacted.Redacted<string>, PromptUnanswered>;
  /** A yes-or-no question that is part of the input: no answer is a failure. */
  readonly confirm: (
    question: ConfirmQuestion,
  ) => Effect.Effect<boolean, PromptUnanswered>;
  /**
   * A confirmation that guards an action. "No" and a cancel are `false`;
   * nobody there to answer is a failure, so the command exits non-zero
   * instead of reporting work that never happened.
   */
  readonly gate: (
    question: ConfirmQuestion,
  ) => Effect.Effect<boolean, PromptUnanswered>;
  /** A gate answered by typing `expected`. `true` only on an exact match. */
  readonly typedGate: (
    expected: string,
  ) => Effect.Effect<boolean, PromptUnanswered>;
  /**
   * An offer the command can do without. "No", a cancel and nobody there to
   * answer are all `false`, and the command goes on.
   */
  readonly offer: (question: ConfirmQuestion) => Effect.Effect<boolean>;
}

/** Questions asked of the person at the terminal. A use case never asks; a command stage does. */
export class Prompt extends Context.Tag("@bunny.net/cli/Prompt")<
  Prompt,
  PromptService
>() {}
