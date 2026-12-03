import { expect } from "bun:test";
import { defineContract } from "@bunny.net/effect-kit/testing";
import { Effect, Redacted } from "effect";
import type { PromptService } from "./prompt.ts";

/**
 * What a `Prompt` contract case is handed: the service, and a way to say
 * what the person will answer to the prompts that open next, in order.
 *
 * The contract covers answered prompts. A prompt nobody answers is stated
 * by each implementation's own tests: the scripted one takes `CANCEL`, and
 * the live one is refused by `core/ui.ts` when there is no terminal, which
 * destroys stdin and so cannot run in a shared test process.
 */
export interface PromptSubject {
  readonly prompt: PromptService;
  readonly answering: (answers: ReadonlyArray<unknown>) => Effect.Effect<void>;
}

const FIRST = { id: 1 };
const SECOND = { id: 2 };
const CHOICES = [
  { title: "First", value: FIRST },
  { title: "Second", value: SECOND, description: "the other one" },
];

export const promptContract = defineContract<PromptSubject>("Prompt", {
  "select returns the value of the choice picked, the very object offered": (
    s,
  ) =>
    Effect.gen(function* () {
      yield* s.answering([SECOND]);
      const picked = yield* s.prompt.select({
        message: "Which?",
        choices: CHOICES,
      });
      expect(picked).toBe(SECOND);
    }),

  "multiselect returns the values picked, in the order picked": (s) =>
    Effect.gen(function* () {
      yield* s.answering([[SECOND, FIRST]]);
      const picked = yield* s.prompt.multiselect({
        message: "Which ones?",
        choices: CHOICES,
      });
      expect(picked).toEqual([SECOND, FIRST]);
      yield* s.answering([[]]);
      expect(
        yield* s.prompt.multiselect({ message: "None?", choices: CHOICES }),
      ).toEqual([]);
    }),

  "text returns what was typed": (s) =>
    Effect.gen(function* () {
      yield* s.answering(["a name"]);
      expect(yield* s.prompt.text({ message: "Name?" })).toBe("a name");
    }),

  "password returns what was typed, wrapped so that printing it shows nothing of it":
    (s) =>
      Effect.gen(function* () {
        yield* s.answering(["CANARY-typed"]);
        const typed = yield* s.prompt.password({ message: "Value?" });
        expect(Redacted.value(typed)).toBe("CANARY-typed");
        expect(
          `${String(typed)}${Bun.inspect(typed)}${JSON.stringify(typed)}`,
        ).not.toContain("CANARY-typed");
      }),

  "confirm, gate and offer each return the yes or the no given": (s) =>
    Effect.gen(function* () {
      yield* s.answering([true, false, true, false, true, false]);
      expect(yield* s.prompt.confirm({ message: "Secret?" })).toBe(true);
      expect(yield* s.prompt.confirm({ message: "Secret?" })).toBe(false);
      expect(yield* s.prompt.gate({ message: "Delete?" })).toBe(true);
      expect(yield* s.prompt.gate({ message: "Delete?" })).toBe(false);
      expect(yield* s.prompt.offer({ message: "Link?" })).toBe(true);
      expect(yield* s.prompt.offer({ message: "Link?" })).toBe(false);
    }),

  "a typed gate is yes only on the exact text": (s) =>
    Effect.gen(function* () {
      yield* s.answering(["the-name", "The-Name", ""]);
      expect(yield* s.prompt.typedGate("the-name")).toBe(true);
      expect(yield* s.prompt.typedGate("the-name")).toBe(false);
      expect(yield* s.prompt.typedGate("the-name")).toBe(false);
    }),

  "answers are consumed in order, one per prompt": (s) =>
    Effect.gen(function* () {
      yield* s.answering(["first", FIRST, true]);
      expect(yield* s.prompt.text({ message: "Name?" })).toBe("first");
      expect(
        yield* s.prompt.select({ message: "Which?", choices: CHOICES }),
      ).toBe(FIRST);
      expect(yield* s.prompt.gate({ message: "Sure?" })).toBe(true);
    }),
});
