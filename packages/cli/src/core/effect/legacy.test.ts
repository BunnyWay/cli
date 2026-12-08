import { describe, expect } from "bun:test";
import { effectTest } from "@bunny.net/effect-kit/testing";
import { Cause, Effect, Exit, Option, Schedule } from "effect";
import { ApiError, UserError } from "@/core/errors.ts";
import { fromLegacy } from "./legacy.ts";

describe("fromLegacy", () => {
  effectTest("resolves with what the old code returns, sync or async", () =>
    Effect.gen(function* () {
      expect(yield* fromLegacy(() => 1)).toBe(1);
      expect(yield* fromLegacy(async () => 2)).toBe(2);
    }),
  );

  effectTest(
    "a UserError becomes a LegacyFailure with its message and hint",
    () =>
      Effect.gen(function* () {
        const failure = yield* Effect.flip(
          fromLegacy(() => {
            throw new UserError("Not here.", "Look there.");
          }),
        );
        expect([
          failure._tag,
          failure.message,
          failure.hint,
          failure.status,
        ]).toEqual(["LegacyFailure", "Not here.", "Look there.", undefined]);
      }),
  );

  effectTest("an ApiError keeps its status, field and validation errors", () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        fromLegacy(async () => {
          throw new ApiError("Refused.", 422, "Name", [
            { field: "name", message: "too long" },
            { message: "no field" },
          ]);
        }),
      );
      expect([
        failure.message,
        failure.status,
        failure.field,
        failure.validationErrors,
        failure.hint,
      ]).toEqual([
        "Refused.",
        422,
        "Name",
        [{ field: "name", message: "too long" }, { message: "no field" }],
        undefined,
      ]);
    }),
  );

  effectTest("anything else thrown stays a defect, with the thrown value", () =>
    Effect.gen(function* () {
      const bug = new RangeError("a bug");
      const exit = yield* Effect.exit(
        fromLegacy(() => {
          throw bug;
        }),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      if (!Exit.isFailure(exit)) return;
      expect(Option.isNone(Cause.failureOption(exit.cause))).toBe(true);
      expect(Cause.dieOption(exit.cause)).toEqual(Option.some(bug));
    }),
  );

  effectTest("a failure can be caught, and the flow goes on", () =>
    Effect.gen(function* () {
      const result = yield* fromLegacy((): string => {
        throw new UserError("Refused.");
      }).pipe(
        Effect.catchTag("LegacyFailure", () => Effect.succeed("went on")),
      );
      expect(result).toBe("went on");
    }),
  );

  effectTest(
    "the old code starts when the effect runs, not when it is built, and again on a retry",
    () =>
      Effect.gen(function* () {
        let calls = 0;
        const effect = fromLegacy(() => {
          calls += 1;
          if (calls < 3) throw new UserError("Not yet.");
          return calls;
        });
        expect(calls).toBe(0);
        expect(yield* Effect.retry(effect, Schedule.recurs(5))).toBe(3);
        expect(calls).toBe(3);
      }),
  );
});
