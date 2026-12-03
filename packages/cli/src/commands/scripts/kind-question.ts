import { CREATABLE_KINDS, type CreatableKind } from "@bunny.net/scripting";
import { Effect, Option } from "effect";
import { Prompt } from "@/core/effect/prompt.ts";

const KIND_TITLES: Readonly<Record<CreatableKind, string>> = {
  standalone: "Standalone — handles requests independently",
  middleware: "Middleware — processes requests before/after origin",
};

/** The kind `--type` names; none for a word that names no kind, which the parser refuses before this is asked. */
export const kindNamed = (word: string): Option.Option<CreatableKind> =>
  Option.fromNullable(CREATABLE_KINDS.find((kind) => kind === word));

/** The kind a person picks. `Prompt` gives back only a value the question offered, so the answer is a kind. A cancelled question, or nobody to answer, leaves none. */
export const askKind = Effect.flatMap(Prompt, (prompt) =>
  prompt.select<CreatableKind>({
    message: "Script type:",
    choices: CREATABLE_KINDS.map((kind) => ({
      title: KIND_TITLES[kind],
      value: kind,
    })),
  }),
).pipe(
  Effect.map(Option.some),
  Effect.catchTag("PromptUnanswered", () =>
    Effect.succeed(Option.none<CreatableKind>()),
  ),
);
