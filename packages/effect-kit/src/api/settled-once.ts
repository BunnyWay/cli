import { Effect, type Exit, Option, Ref } from "effect";

/**
 * An effect run when it is first asked for, whose success or failure is
 * then kept for every use after that. Concurrent first uses run it once
 * between them. A first use interrupted from outside (a timeout, Ctrl-C)
 * keeps nothing: the next use runs it again.
 *
 * Not `Effect.cached`, which keeps an interruption too, so that a first
 * use cut short by a timeout would fail every later one. Here an
 * interrupted use never reaches the line that stores the result.
 */
export const settledOnce = <A, E>(
  effect: Effect.Effect<A, E>,
): Effect.Effect<Effect.Effect<A, E>> =>
  Effect.gen(function* () {
    const settled = yield* Ref.make(Option.none<Exit.Exit<A, E>>());
    const one = yield* Effect.makeSemaphore(1);
    return one.withPermits(1)(
      Effect.flatMap(Ref.get(settled), (known) =>
        Option.isSome(known)
          ? known.value
          : Effect.flatMap(Effect.exit(effect), (exit) =>
              Effect.zipRight(Ref.set(settled, Option.some(exit)), exit),
            ),
      ),
    );
  });
