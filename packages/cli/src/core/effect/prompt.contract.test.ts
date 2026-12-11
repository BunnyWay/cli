import { describe, expect } from "bun:test";
import { effectTest, runContract } from "@bunny.net/effect-kit/testing";
import { Cause, Effect, Exit } from "effect";
import promptsLibrary from "prompts";
import type { Ask, Asked } from "@/core/ui.ts";
import { clackPrompt, livePrompt } from "./live.ts";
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

/** The live prompt over `core/ui.ts`, answered through the library's own injection. */
const live: Effect.Effect<PromptSubject> = Effect.succeed({
  prompt: livePrompt,
  answering: (answers) =>
    Effect.sync(() => promptsLibrary.inject([...answers])),
});

/** Questions answered in order from a queue, as Clack's are: an answer, "cancelled" or "unanswerable". */
const askedFrom = (queue: Array<Asked<unknown> | unknown>): Ask => {
  const next = <T>(): Promise<Asked<T>> => {
    const answer = queue.shift();
    return Promise.resolve(
      answer === "cancelled" || answer === "unanswerable"
        ? answer
        : { answered: answer as T },
    );
  };
  return {
    select: next,
    multiselect: next,
    text: next,
    password: next,
    confirm: next,
  };
};

const clack: Effect.Effect<PromptSubject> = Effect.sync(() => {
  const queue: unknown[] = [];
  return {
    prompt: clackPrompt(askedFrom(queue)),
    answering: (answers) => Effect.sync(() => void queue.push(...answers)),
  };
});

runContract(promptContract, {
  scripted,
  "core/ui.ts with injected answers": live,
  "Clack, answered in order": clack,
});

describe("clackPrompt", () => {
  effectTest(
    "a cancel fails a question, is a no at a gate, a typed gate and an offer",
    () =>
      Effect.gen(function* () {
        const prompt = clackPrompt(askedFrom(Array(5).fill("cancelled")));
        const failed = yield* Effect.flip(prompt.text({ message: "Name" }));
        expect(failed).toMatchObject({ operation: "text", message: "Name" });
        expect(yield* prompt.gate({ message: "Delete?" })).toBe(false);
        expect(yield* prompt.typedGate("the-name")).toBe(false);
        expect(yield* prompt.offer({ message: "Link?" })).toBe(false);
        expect(
          yield* Effect.flip(prompt.confirm({ message: "Secret?" })),
        ).toMatchObject({ operation: "confirm" });
      }),
  );

  effectTest(
    "nobody there to answer fails a gate and a typed gate, and is a no to an offer",
    () =>
      Effect.gen(function* () {
        const prompt = clackPrompt(askedFrom(Array(3).fill("unanswerable")));
        expect(
          yield* Effect.flip(prompt.gate({ message: "Delete?" })),
        ).toMatchObject({ operation: "gate" });
        expect(yield* Effect.flip(prompt.typedGate("the-name"))).toMatchObject({
          operation: "typed-gate",
        });
        expect(yield* prompt.offer({ message: "Link?" })).toBe(false);
      }),
  );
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
