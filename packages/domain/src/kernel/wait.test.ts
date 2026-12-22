/**
 * `waitFor` on a clock whose sleeps take no time and are recorded, so every
 * pause, the timeout, what progress hears and the dry run are exact.
 */
import { Cause, Effect, Exit, Option } from "effect";
import { describe, expect, test } from "vitest";
import { makeLocalPlan, Planning } from "./ports/plan.ts";
import { progressRecorder, type WaitEvent } from "./ports/progress.ts";
import { instantClock } from "./testing.ts";
import { type WaitOptions, waitFor } from "./wait.ts";

/** Answers `answers` in turn (the last one from then on), counting the tries. */
const answering = (answers: ReadonlyArray<string>) => {
  const tries: Array<number> = [];
  const poll = (attempt: number) =>
    Effect.sync(() => {
      tries.push(attempt);
      return answers[Math.min(tries.length, answers.length) - 1] as string;
    });
  return { tries, poll };
};

const run = <A, E>(options: WaitOptions<A, E, never>, planning = false) => {
  const clock = instantClock();
  const events: Array<WaitEvent> = [];
  const plan = makeLocalPlan();
  const effect = waitFor(options).pipe(
    Effect.provide(progressRecorder(events)),
    planning ? Effect.provideService(Planning, plan) : (self) => self,
    clock.provide,
  );
  return { exit: Effect.runSyncExit(effect), sleeps: clock.sleeps, events, plan, now: clock.now };
};

describe("waitFor", () => {
  test("polls until the predicate holds, pausing longer each time, up to the cap", () => {
    const { tries, poll } = answering(["no", "no", "no", "no", "no", "yes"]);
    const { exit, sleeps } = run({
      what: "it",
      poll,
      until: (answer) => answer === "yes",
      timeout: "1 minute",
      interval: "1 second",
      backoff: 2,
      maxInterval: "5 seconds",
    });
    expect(exit).toEqual(Exit.succeed(Option.some("yes")));
    expect(tries).toEqual([1, 2, 3, 4, 5, 6]);
    expect(sleeps).toEqual([1000, 2000, 4000, 5000, 5000]);
  });

  test("defaults: 1s, times 1.5, at most 5s", () => {
    const { poll } = answering(["no"]);
    const { sleeps } = run({ what: "it", poll, until: () => false, timeout: "20 seconds" });
    expect(sleeps).toEqual([1000, 1500, 2250, 3375, 5000, 5000, 1875]);
  });

  test("a ready answer on the first try doesn't sleep, unless it must hold for a minimum", () => {
    const { poll } = answering(["yes"]);
    expect(run({ what: "it", poll, until: () => true, timeout: "5 seconds" }).sleeps).toEqual([]);
    const held = run({ what: "it", poll, until: () => true, timeout: "5 seconds", minimum: "7 seconds" });
    expect(held.sleeps).toEqual([7000]);
    expect(held.exit).toEqual(Exit.succeed(Option.some("yes")));
  });

  test("gives up at the timeout, with what it waited for, how long, and what it last saw", () => {
    const { tries, poll } = answering(["deploy old"]);
    const { exit, sleeps, now } = run({
      what: "the edge to serve deploy new",
      poll,
      until: () => false,
      timeout: "10 seconds",
      interval: "3 seconds",
      backoff: 1,
      describe: (answer) => answer,
    });
    // The last pause is cut short so the last try lands on the deadline.
    expect(sleeps).toEqual([3000, 3000, 3000, 1000]);
    expect(now()).toBe(10_000);
    expect(tries).toHaveLength(5);
    const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
    expect(error).toMatchObject({
      _tag: "WaitTimedOut",
      what: "the edge to serve deploy new",
      after: 10_000,
      attempts: 5,
      last: "deploy old",
    });
    expect((error as Error).message).toBe(
      "Gave up waiting for the edge to serve deploy new after 10s (5 tries; last: deploy old)",
    );
  });

  test("reports each step through the Progress port", () => {
    const { poll } = answering(["a", "b", "ready"]);
    const { events } = run({
      what: "it",
      poll,
      until: (answer) => answer === "ready",
      timeout: "1 minute",
      describe: (answer) => `saw ${answer}`,
    });
    expect(events).toEqual([
      { _tag: "Started", what: "it" },
      { _tag: "Polled", what: "it", attempt: 1, elapsed: 0, note: "saw a" },
      { _tag: "Polled", what: "it", attempt: 2, elapsed: 1000, note: "saw b" },
      { _tag: "Finished", what: "it", outcome: "ready", attempts: 3, elapsed: 2500 },
    ]);
    const timedOut = run({ what: "it", poll: answering(["no"]).poll, until: () => false, timeout: "1 second" });
    expect(timedOut.events.at(-1)).toEqual({
      _tag: "Finished",
      what: "it",
      outcome: "timed-out",
      attempts: 2,
      elapsed: 1000,
    });
  });

  test("a poll's failure fails the wait: the waiter decides which failures mean 'not yet'", () => {
    const { exit } = run({
      what: "it",
      poll: () => Effect.fail("broken" as const),
      until: () => true,
      timeout: "1 minute",
    });
    expect(exit).toEqual(Exit.fail("broken"));
  });

  test("in a dry run it plans the wait: no poll, no sleep, none", () => {
    const { tries, poll } = answering(["yes"]);
    const { exit, sleeps, plan, events } = run(
      { what: "the edge to serve deploy new", poll, until: () => true, timeout: "1 minute" },
      true,
    );
    expect(exit).toEqual(Exit.succeed(Option.none()));
    expect(tries).toEqual([]);
    expect(sleeps).toEqual([]);
    expect(plan.steps).toEqual(["would wait for the edge to serve deploy new"]);
    expect(events).toEqual([
      { _tag: "Finished", what: "the edge to serve deploy new", outcome: "planned", attempts: 0, elapsed: 0 },
    ]);
  });

  test("without an interface's Progress it says nothing, and still works", () => {
    const clock = instantClock();
    const exit = Effect.runSyncExit(
      waitFor({ what: "it", poll: () => Effect.succeed(1), until: () => true, timeout: "1 second" }).pipe(
        clock.provide,
      ),
    );
    expect(exit).toEqual(Exit.succeed(Option.some(1)));
  });
});
