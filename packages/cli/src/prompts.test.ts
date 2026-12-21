/**
 * The one picker every prompt shares: a plain select for a short list, a
 * filterable one past twelve choices. Run against a scripted terminal.
 */
import { NodeServices } from "@effect/platform-node";
import { type Cause, Effect, Option, Queue, Terminal } from "effect";
import { Prompt } from "effect/cli";
import { describe, expect, test } from "vitest";
import { select } from "./prompts.ts";

const key = (name: string, input?: string): Terminal.UserInput => ({
  input: input === undefined ? Option.none() : Option.some(input),
  key: { name, ctrl: false, meta: false, shift: false },
});
const typed = (text: string) => [...text].map((char) => key(char, char));

/** Answer a prompt with these keys; what it displayed lands in `shown`. */
const answer = <A>(prompt: Prompt.Prompt<A>, keys: ReadonlyArray<Terminal.UserInput>, shown: Array<string> = []) =>
  Effect.runPromise(
    Prompt.run(prompt).pipe(
      Effect.provideService(
        Terminal.Terminal,
        Terminal.make({
          columns: Effect.succeed(80),
          rows: Effect.succeed(24),
          size: Effect.flatMap(Queue.unbounded<Terminal.Size, Cause.Done>(), (queue) => Effect.succeed(queue)),
          readInput: Effect.gen(function* () {
            const queue = yield* Queue.unbounded<Terminal.UserInput, Cause.Done>();
            yield* Queue.offerAll(queue, keys);
            return queue;
          }),
          readLine: Effect.succeed(""),
          display: (text) => Effect.sync(() => void shown.push(text)),
        }),
      ),
      Effect.provide(NodeServices.layer),
    ),
  );

const choices = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    title: `choice ${index + 1}`,
    value: index + 1,
    description: "hidden",
  }));

describe("select", () => {
  test("a short list is a plain select: the arrow keys move, and the value comes back as it was given", async () => {
    const shown: Array<string> = [];
    expect(await answer(select("Which?", choices(3)), [key("down"), key("enter")], shown)).toBe(2);
    expect(shown.join("")).not.toContain("hidden");
  });

  test("past twelve choices it filters as you type", async () => {
    expect(await answer(select("Which?", choices(13)), [...typed("choice 13"), key("enter")])).toBe(13);
    expect(await answer(select("Which?", choices(12)), [...typed("choice 12"), key("enter")])).toBe(1);
  });
});
