import { describe, expect } from "bun:test";
import { effectTest, runContract } from "@bunny.net/effect-kit/testing";
import { Cause, Effect, Exit } from "effect";
import { answerWith } from "@/core/terminal/ask.ts";
import { livePrompt } from "./live.ts";
import { type PromptSubject, promptContract } from "./prompt.contract.ts";
import {
  CANCEL,
  type ScriptedAnswer,
  scriptedPrompt,
} from "./testing/scripted-prompt.ts";

const scripted: Effect.Effect<PromptSubject> = Effect.sync(() => {
  // The contract names its answers as it goes, so the script is a queue the subject can add to.
  const queue: ScriptedAnswer[] = [];
  let current = scriptedPrompt([]);
  const refill = () => {
    current = scriptedPrompt(queue.splice(0));
  };
  return {
    answering: (answers) =>
      Effect.sync(() => {
        queue.push(...answers);
        refill();
      }),
    prompt: {
      select: (question) =>
        Effect.suspend(() => current.prompt.select(question)),
      multiselect: (question) =>
        Effect.suspend(() => current.prompt.multiselect(question)),
      text: (question) => Effect.suspend(() => current.prompt.text(question)),
      password: (question) =>
        Effect.suspend(() => current.prompt.password(question)),
      confirm: (question) =>
        Effect.suspend(() => current.prompt.confirm(question)),
      gate: (question) => Effect.suspend(() => current.prompt.gate(question)),
      typedGate: (expected) =>
        Effect.suspend(() => current.prompt.typedGate(expected)),
      offer: (question) => Effect.suspend(() => current.prompt.offer(question)),
    },
  };
});

/** The live prompt, answered in order through the terminal's test seam. */
const live: Effect.Effect<PromptSubject> = Effect.sync(() => {
  const queue: unknown[] = [];
  answerWith((question) => {
    const next = queue.shift();
    if (next === CANCEL) return Promise.resolve("cancelled");
    if (question.type === "select" || question.type === "multiselect") {
      const pick = (value: unknown) =>
        question.choices.find((choice) => Object.is(choice.value, value))
          ?.value ?? value;
      return Promise.resolve({
        answered: Array.isArray(next) ? next.map(pick) : pick(next),
      });
    }
    return Promise.resolve({ answered: next });
  });
  return {
    prompt: livePrompt,
    answering: (answers) => Effect.sync(() => void queue.push(...answers)),
  };
});

runContract(promptContract, {
  scripted,
  "the terminal, answered in order": live,
});

describe("scriptedPrompt", () => {
  effectTest(
    "a cancelled prompt fails with PromptUnanswered naming the operation and the question, except an offer, which is a no",
    () =>
      Effect.gen(function* () {
        const { prompt, asked } = scriptedPrompt([
          CANCEL,
          CANCEL,
          CANCEL,
          CANCEL,
          CANCEL,
          CANCEL,
          CANCEL,
          CANCEL,
        ]);
        const choices = [{ title: "One", value: 1 }];
        const failures = [
          yield* Effect.flip(prompt.select({ message: "Pick", choices })),
          yield* Effect.flip(
            prompt.multiselect({ message: "Pick some", choices }),
          ),
          yield* Effect.flip(prompt.text({ message: "Name" })),
          yield* Effect.flip(prompt.password({ message: "Value" })),
          yield* Effect.flip(prompt.confirm({ message: "Secret" })),
          yield* Effect.flip(prompt.gate({ message: "Delete" })),
          yield* Effect.flip(prompt.typedGate("x")),
        ];
        expect(
          failures.map((failure) => [
            failure._tag,
            failure.operation,
            failure.message,
          ]),
        ).toEqual([
          ["PromptUnanswered", "select", "Pick"],
          ["PromptUnanswered", "multiselect", "Pick some"],
          ["PromptUnanswered", "text", "Name"],
          ["PromptUnanswered", "password", "Value"],
          ["PromptUnanswered", "confirm", "Secret"],
          ["PromptUnanswered", "gate", "Delete"],
          ["PromptUnanswered", "typed-gate", 'Type "x" to confirm:'],
        ]);
        expect(yield* prompt.offer({ message: "Link" })).toBe(false);
        expect(asked().map((entry) => entry.operation)).toEqual([
          "select",
          "multiselect",
          "text",
          "password",
          "confirm",
          "gate",
          "typed-gate",
          "offer",
        ]);
      }),
  );

  effectTest(
    "a prompt with no answer left, an answer that is not a choice, and an answer of the wrong kind are defects",
    () =>
      Effect.gen(function* () {
        const choices = [{ title: "One", value: 1 }];
        const starved = yield* Effect.exit(
          scriptedPrompt([]).prompt.text({ message: "Name" }),
        );
        const notOffered = yield* Effect.exit(
          scriptedPrompt([2]).prompt.select({ message: "Pick", choices }),
        );
        const wrongKind = yield* Effect.exit(
          scriptedPrompt(["yes"]).prompt.gate({ message: "Delete" }),
        );
        const refused = yield* Effect.exit(
          scriptedPrompt([""]).prompt.text({
            message: "Name",
            validate: (value) => (value === "" ? "Required" : true),
          }),
        );
        const isDefect = (exit: Exit.Exit<unknown, unknown>): boolean =>
          Exit.isFailure(exit) && Cause.isDieType(exit.cause);
        expect([starved, notOffered, wrongKind, refused].map(isDefect)).toEqual(
          [true, true, true, true],
        );
      }),
  );

  effectTest("the answers nobody consumed are reported", () =>
    Effect.gen(function* () {
      const { prompt, unused } = scriptedPrompt(["a", "left over"]);
      yield* prompt.text({ message: "Name" });
      expect(unused()).toEqual(["left over"]);
    }),
  );
});

describe("livePrompt", () => {
  // A test run has no terminal on stdin, which is the case that matters: `core/ui.ts` opens nothing.
  effectTest(
    "a hidden prompt nobody can answer fails, and never answers with an empty value",
    () =>
      Effect.gen(function* () {
        const failure = yield* Effect.flip(
          livePrompt.password({ message: "Secret value:" }),
        );
        expect([failure._tag, failure.operation, failure.message]).toEqual([
          "PromptUnanswered",
          "password",
          "Secret value:",
        ]);
      }),
  );
});
