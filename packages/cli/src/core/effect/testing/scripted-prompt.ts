import { Effect, Redacted } from "effect";
import {
  type PromptOperation,
  type PromptService,
  PromptUnanswered,
} from "@/core/effect/prompt.ts";

/** One prompt that opened, as a test sees it. */
export interface AskedPrompt {
  readonly operation: PromptOperation | "offer";
  readonly message: string;
  /** The titles offered, for a pick. */
  readonly choices?: ReadonlyArray<string>;
}

/** The answer to one prompt. `CANCEL` leaves it unanswered. */
export const CANCEL: unique symbol = Symbol.for(
  "@bunny.net/cli/scripted-prompt/CANCEL",
);
export type ScriptedAnswer = unknown | typeof CANCEL;

export interface ScriptedPrompt {
  readonly prompt: PromptService;
  /** Every prompt that opened, in order. */
  readonly asked: () => ReadonlyArray<AskedPrompt>;
  /** The answers no prompt consumed. A test asserts this is empty. */
  readonly unused: () => ReadonlyArray<ScriptedAnswer>;
}

/**
 * `Prompt` answered from a list, in order. It is as strict as a person at a
 * terminal can be: a pick must be one of the values offered, a prompt with
 * no answer left is a defect (the test forgot one), and the answers left
 * over are reported.
 */
export const scriptedPrompt = (
  answers: ReadonlyArray<ScriptedAnswer>,
): ScriptedPrompt => {
  const queue = [...answers];
  const asked: AskedPrompt[] = [];

  const next = (prompt: AskedPrompt): Effect.Effect<ScriptedAnswer> =>
    Effect.suspend(() => {
      asked.push(prompt);
      if (queue.length === 0) {
        return Effect.dieMessage(
          `A prompt opened with no scripted answer left: ${prompt.operation} "${prompt.message}"`,
        );
      }
      return Effect.succeed(queue.shift());
    });

  const wrong = (prompt: AskedPrompt, answer: unknown) =>
    Effect.dieMessage(
      `The scripted answer ${JSON.stringify(answer)} does not fit ${prompt.operation} "${prompt.message}"`,
    );

  const unanswered = (prompt: AskedPrompt, operation: PromptOperation) =>
    Effect.fail(new PromptUnanswered({ operation, message: prompt.message }));

  const yesOrNo = (
    operation: Exclude<
      PromptOperation,
      "select" | "multiselect" | "text" | "password"
    >,
    message: string,
  ): Effect.Effect<boolean, PromptUnanswered> => {
    const prompt = { operation, message };
    return Effect.flatMap(next(prompt), (answer) => {
      if (answer === CANCEL) return unanswered(prompt, operation);
      return typeof answer === "boolean"
        ? Effect.succeed(answer)
        : wrong(prompt, answer);
    });
  };

  return {
    asked: () => [...asked],
    unused: () => [...queue],
    prompt: {
      select: (question) => {
        const prompt = {
          operation: "select" as const,
          message: question.message,
          choices: question.choices.map((choice) => choice.title),
        };
        return Effect.flatMap(next(prompt), (answer) => {
          if (answer === CANCEL) return unanswered(prompt, "select");
          const choice = question.choices.find((candidate) =>
            Object.is(candidate.value, answer),
          );
          return choice === undefined
            ? wrong(prompt, answer)
            : Effect.succeed(choice.value);
        });
      },
      multiselect: (question) => {
        const prompt = {
          operation: "multiselect" as const,
          message: question.message,
          choices: question.choices.map((choice) => choice.title),
        };
        return Effect.flatMap(next(prompt), (answer) => {
          if (answer === CANCEL) return unanswered(prompt, "multiselect");
          if (!Array.isArray(answer)) return wrong(prompt, answer);
          const picked = answer.map((value: unknown) =>
            question.choices.find((candidate) =>
              Object.is(candidate.value, value),
            ),
          );
          return picked.some((choice) => choice === undefined)
            ? wrong(prompt, answer)
            : Effect.succeed(
                picked.flatMap((choice) =>
                  choice === undefined ? [] : [choice.value],
                ),
              );
        });
      },
      text: (question) => {
        const prompt = {
          operation: "text" as const,
          message: question.message,
        };
        return Effect.flatMap(next(prompt), (answer) => {
          if (answer === CANCEL) return unanswered(prompt, "text");
          if (typeof answer !== "string") return wrong(prompt, answer);
          const verdict = question.validate?.(answer) ?? true;
          return verdict === true
            ? Effect.succeed(answer)
            : Effect.dieMessage(
                `The scripted answer to "${question.message}" was refused: ${verdict}`,
              );
        });
      },
      password: (question) => {
        const prompt = {
          operation: "password" as const,
          message: question.message,
        };
        return Effect.flatMap(next(prompt), (answer) => {
          if (answer === CANCEL) return unanswered(prompt, "password");
          return typeof answer === "string"
            ? Effect.succeed(Redacted.make(answer))
            : wrong(prompt, answer);
        });
      },
      confirm: (question) => yesOrNo("confirm", question.message),
      gate: (question) => yesOrNo("gate", question.message),
      typedGate: (expected) => {
        const prompt = {
          operation: "typed-gate" as const,
          message: `Type "${expected}" to confirm:`,
        };
        return Effect.flatMap(next(prompt), (answer) => {
          if (answer === CANCEL) return unanswered(prompt, "typed-gate");
          return typeof answer === "string"
            ? Effect.succeed(answer === expected)
            : wrong(prompt, answer);
        });
      },
      offer: (question) => {
        const prompt = {
          operation: "offer" as const,
          message: question.message,
        };
        return Effect.flatMap(next(prompt), (answer) => {
          if (answer === CANCEL) return Effect.succeed(false);
          return typeof answer === "boolean"
            ? Effect.succeed(answer)
            : wrong(prompt, answer);
        });
      },
    },
  };
};
