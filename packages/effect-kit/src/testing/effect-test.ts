import { test } from "bun:test";
import { Cause, Effect, Exit, type Scope, TestContext } from "effect";

/**
 * Run an effect to its end and return its value. A failure and a defect both
 * reject, with the rendered cause, so a test built on this cannot pass on an
 * effect that did not succeed. To assert on an expected failure, flip the
 * effect first (`Effect.flip`): the failure becomes the value, and a success
 * or a defect still rejects.
 */
export const runEffect = async <A, E>(
  effect: Effect.Effect<A, E, Scope.Scope>,
): Promise<A> => {
  const exit = await Effect.runPromiseExit(Effect.scoped(effect));
  if (Exit.isSuccess(exit)) return exit.value;
  throw new Error(Cause.pretty(exit.cause, { renderErrorCause: true }));
};

type TestBody<A, E> = () => Effect.Effect<A, E, Scope.Scope>;

const register =
  (provide: <A, E>(body: TestBody<A, E>) => TestBody<A, E>) =>
  <A, E>(name: string, body: TestBody<A, E>, timeout?: number): void => {
    test(
      name,
      async () => {
        await runEffect(provide(body)());
      },
      timeout,
    );
  };

/**
 * `test` for an effect, under `bun test`. The body is a function so the
 * effect is built inside the test, not when the file loads.
 *
 * `effectTest.clocked` runs under `TestClock`: time moves only when the test
 * adjusts it, so a wait is tested without sleeping.
 */
export const effectTest: {
  <A, E>(name: string, body: TestBody<A, E>, timeout?: number): void;
  readonly clocked: <A, E>(
    name: string,
    body: TestBody<A, E>,
    timeout?: number,
  ) => void;
} = Object.assign(
  register((body) => body),
  {
    clocked: register(
      (body) => () => Effect.provide(body(), TestContext.TestContext),
    ),
  },
);
