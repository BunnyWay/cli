import { Effect } from "effect";
import { Prompt } from "@/core/effect/prompt.ts";

/** A whole number typed at a prompt; blank is `undefined` when `optional`, otherwise asked again. */
export const askNumber = (question: {
  readonly message: string;
  readonly initial?: number;
  readonly optional?: boolean;
}) =>
  Effect.gen(function* () {
    const prompt = yield* Prompt;
    const typed = yield* prompt.text({
      message: question.message,
      ...(question.initial === undefined
        ? {}
        : { initial: String(question.initial) }),
      validate: (value) => {
        if (value.trim() === "")
          return question.optional ? true : "A number is required.";
        return Number.isFinite(Number(value)) ? true : "Enter a number.";
      },
    });
    return typed.trim() === "" ? undefined : Number(typed);
  });

/** Text typed at a prompt, which may not be blank. */
export const askText = (message: string, initial?: string) =>
  Effect.flatMap(Prompt, (prompt) =>
    prompt.text({
      message,
      ...(initial === undefined ? {} : { initial }),
      validate: (value) =>
        value.trim() === ""
          ? `${message.replace(/:\s*$/, "").replace(/\s*\(.*\)$/, "")} is required.`
          : true,
    }),
  );
