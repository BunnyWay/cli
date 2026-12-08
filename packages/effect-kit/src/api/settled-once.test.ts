import { describe, expect } from "bun:test";
import { Deferred, Effect, Exit, Fiber } from "effect";
import { effectTest } from "../testing/effect-test.ts";
import { settledOnce } from "./settled-once.ts";

describe("settledOnce", () => {
  effectTest("nothing runs until it is asked for, and then once", () =>
    Effect.gen(function* () {
      let runs = 0;
      const once = yield* settledOnce(
        Effect.sync(() => {
          runs += 1;
          return runs;
        }),
      );
      expect(runs).toBe(0);
      expect(yield* once).toBe(1);
      expect(yield* once).toBe(1);
      expect(runs).toBe(1);
    }),
  );

  effectTest("a failure is kept: it is the answer of every later use", () =>
    Effect.gen(function* () {
      let runs = 0;
      const once = yield* settledOnce(
        Effect.suspend(() => {
          runs += 1;
          return Effect.fail(`refused ${runs}`);
        }),
      );
      expect(yield* Effect.flip(once)).toBe("refused 1");
      expect(yield* Effect.flip(once)).toBe("refused 1");
      expect(runs).toBe(1);
    }),
  );

  effectTest("concurrent first uses run it once between them", () =>
    Effect.gen(function* () {
      let runs = 0;
      const gate = yield* Deferred.make<void>();
      const once = yield* settledOnce(
        Effect.zipRight(
          Effect.sync(() => {
            runs += 1;
          }),
          Effect.as(Deferred.await(gate), "done"),
        ),
      );
      const fibers = yield* Effect.forEach([1, 2, 3], () => Effect.fork(once));
      yield* Effect.yieldNow();
      yield* Deferred.succeed(gate, undefined);
      expect(yield* Effect.forEach(fibers, Fiber.join)).toEqual([
        "done",
        "done",
        "done",
      ]);
      expect(runs).toBe(1);
    }),
  );

  effectTest(
    "a first use interrupted from outside keeps nothing: the next use runs it again and succeeds",
    () =>
      Effect.gen(function* () {
        let runs = 0;
        const started = yield* Deferred.make<void>();
        const once = yield* settledOnce(
          Effect.suspend(() => {
            runs += 1;
            return runs === 1
              ? Effect.zipRight(
                  Deferred.succeed(started, undefined),
                  Effect.never,
                )
              : Effect.succeed("second");
          }),
        );
        const first = yield* Effect.fork(once);
        yield* Deferred.await(started);
        expect(Exit.isInterrupted(yield* Fiber.interrupt(first))).toBe(true);
        expect(yield* once).toBe("second");
        expect(runs).toBe(2);
      }),
  );
});
