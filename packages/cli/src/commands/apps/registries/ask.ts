import { Effect, Redacted } from "effect";
import { LegacyFailure } from "@/core/effect/legacy.ts";
import { Prompt } from "@/core/effect/prompt.ts";

const required = (label: string) =>
  new LegacyFailure({ message: `${label} is required.` });

/** The flag's value, else the answer to `message`; neither is "`label` is required." */
export const valueOr = (
  given: string | undefined,
  message: string,
  label: string,
  options: { readonly secret?: boolean; readonly initial?: string } = {},
) =>
  Effect.gen(function* () {
    if (given) return given;
    const prompt = yield* Prompt;
    const answered = yield* (
      options.secret
        ? Effect.map(prompt.password({ message }), Redacted.value)
        : prompt.text({
            message,
            ...(options.initial === undefined
              ? {}
              : { initial: options.initial }),
          })
    ).pipe(Effect.catchTag("PromptUnanswered", () => Effect.succeed("")));
    if (!answered) return yield* required(label);
    return answered;
  });
