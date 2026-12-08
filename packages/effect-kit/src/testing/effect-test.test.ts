import { describe, expect, test } from "bun:test";
import { Duration, Effect, Fiber, TestClock } from "effect";
import { contractRuns, defineContract } from "./contract.ts";
import { effectTest, runEffect } from "./effect-test.ts";

describe("runEffect", () => {
  test("resolves with the value of an effect that succeeds", async () => {
    expect(await runEffect(Effect.succeed(7))).toBe(7);
  });

  test("rejects on a failure, with the failure in the message", async () => {
    await expect(runEffect(Effect.fail("the failure"))).rejects.toThrow(
      "the failure",
    );
  });

  test("rejects on a defect", async () => {
    await expect(
      runEffect(Effect.die(new TypeError("the defect"))),
    ).rejects.toThrow("the defect");
  });

  test("rejects on an interrupt", async () => {
    await expect(runEffect(Effect.interrupt)).rejects.toThrow();
  });

  test("a flipped effect resolves with its failure, and rejects when it succeeds", async () => {
    expect(await runEffect(Effect.flip(Effect.fail("expected")))).toBe(
      "expected",
    );
    await expect(runEffect(Effect.flip(Effect.succeed(1)))).rejects.toThrow();
    await expect(
      runEffect(Effect.flip(Effect.die("a defect is not an expected failure"))),
    ).rejects.toThrow();
  });

  test("closes the scope before it settles, on success and on failure", async () => {
    const released: string[] = [];
    const acquire = (name: string) =>
      Effect.acquireRelease(Effect.void, () =>
        Effect.sync(() => void released.push(name)),
      );
    await runEffect(acquire("succeeded"));
    await runEffect(Effect.zipRight(acquire("failed"), Effect.fail("x"))).catch(
      () => {},
    );
    expect(released).toEqual(["succeeded", "failed"]);
  });
});

describe("effectTest.clocked", () => {
  effectTest.clocked("time moves only when the test moves it", () =>
    Effect.gen(function* () {
      const fiber = yield* Effect.fork(
        Effect.as(Effect.sleep(Duration.minutes(10)), "woke"),
      );
      yield* TestClock.adjust(Duration.minutes(9));
      expect(fiber.unsafePoll()).toBeNull();
      yield* TestClock.adjust(Duration.minutes(1));
      expect(yield* Fiber.join(fiber)).toBe("woke");
    }),
  );
});

describe("contractRuns", () => {
  const contract = defineContract<{ id: number; writes: string[] }>("Thing", {
    holds: (subject) =>
      Effect.sync(() => {
        subject.writes.push("first case");
        expect(subject.writes).toEqual(["first case"]);
      }),
    "is broken": (subject) =>
      Effect.sync(() => {
        expect(subject.writes).toEqual([]);
        expect(subject.id).toBe(-1);
      }),
  });

  test("a case that fails, fails; each case has a subject of its own, released when the case ends", async () => {
    const released: number[] = [];
    let built = 0;
    const subject = Effect.acquireRelease(
      Effect.sync(() => {
        built += 1;
        const writes: string[] = [];
        return { id: built, writes };
      }),
      (made) => Effect.sync(() => void released.push(made.id)),
    );
    const runs = contractRuns(contract, {
      "in memory": subject,
      live: subject,
    });
    expect(runs.map((run) => `${run.suite} / ${run.name}`)).toEqual([
      "Thing contract: in memory / holds",
      "Thing contract: in memory / is broken",
      "Thing contract: live / holds",
      "Thing contract: live / is broken",
    ]);
    const [holds, broken] = runs;
    if (holds === undefined || broken === undefined) throw new Error("no runs");
    await runEffect(holds.effect);
    // The second case does not see the first one's write, and fails on its own assertion.
    await expect(runEffect(broken.effect)).rejects.toThrow("-1");
    expect(built).toBe(2);
    expect(released).toEqual([1, 2]);
  });

  test("refuses a contract with no implementation, which would test nothing", () => {
    expect(() => contractRuns(contract, {})).toThrow(
      "Thing: a contract needs an implementation",
    );
  });
});
