import { expect } from "bun:test";
import { Deferred, Effect, Exit, Fiber } from "effect";
import { defineContract } from "../testing/contract.ts";
import { Progress, type ProgressService } from "./progress.ts";

/** What a `Progress` contract case is handed: the service, and a count of steps still shown. */
export interface ProgressSubject {
  readonly progress: ProgressService;
  /** How many steps have started and not ended. */
  readonly running: () => number;
}

const under = <A, E>(
  s: ProgressSubject,
  effect: Effect.Effect<A, E, Progress>,
) => Effect.provideService(effect, Progress, s.progress);

export const progressContract = defineContract<ProgressSubject>("Progress", {
  "a step is shown while its effect runs and ends when the effect succeeds": (
    s,
  ) =>
    Effect.gen(function* () {
      const during = yield* under(
        s,
        Progress.step("Working...")(Effect.sync(() => s.running())),
      );
      expect(during).toBe(1);
      expect(s.running()).toBe(0);
    }),

  "a step ends when its effect fails, and the failure is the effect's": (s) =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        under(s, Progress.step("Working...")(Effect.fail("the failure"))),
      );
      expect(failure).toBe("the failure");
      expect(s.running()).toBe(0);
    }),

  "a step ends when its effect dies": (s) =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        under(s, Progress.step("Working...")(Effect.die("a defect"))),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      expect(s.running()).toBe(0);
    }),

  "a step ends when its effect is interrupted": (s) =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const fiber = yield* Effect.fork(
        under(
          s,
          Progress.step("Waiting...")(
            Effect.zipRight(Deferred.succeed(started, undefined), Effect.never),
          ),
        ),
      );
      yield* Deferred.await(started);
      expect(s.running()).toBe(1);
      yield* Fiber.interrupt(fiber);
      expect(s.running()).toBe(0);
    }),

  "a step can be relabelled while it runs, and nested steps each end": (s) =>
    Effect.gen(function* () {
      const during = yield* under(
        s,
        Effect.scoped(
          Effect.gen(function* () {
            const outer = yield* s.progress.start("Outer");
            yield* outer.relabel("Outer, second phase");
            return yield* Progress.step("Inner")(
              Effect.sync(() => s.running()),
            );
          }),
        ),
      );
      expect(during).toBe(2);
      expect(s.running()).toBe(0);
    }),
});
