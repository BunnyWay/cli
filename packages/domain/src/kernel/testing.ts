/**
 * A clock for tests whose sleeps return at once and move its time forward
 * by as long as they asked for, so code that waits (`waitFor`, retries) runs
 * instantly and deterministically, and a test can read back every pause.
 * Effect's `TestClock` needs another fiber to move time; this one doesn't.
 *
 * Only for code whose waits are sequential sleeps: a timeout raced against
 * other work (`Effect.timeout`) would fire at once.
 */
import { Clock, Duration, Effect } from "effect";

export const instantClock = (startMillis = 0) => {
  let now = startMillis;
  const sleeps: Array<number> = [];
  const nanos = () => BigInt(now) * 1_000_000n;
  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: () => now,
    currentTimeMillis: Effect.sync(() => now),
    currentTimeNanosUnsafe: nanos,
    currentTimeNanos: Effect.sync(nanos),
    monotonicTimeNanosUnsafe: nanos,
    monotonicTimeNanos: Effect.sync(nanos),
    sleep: (duration) =>
      Effect.sync(() => {
        const millis = Duration.toMillis(duration);
        sleeps.push(millis);
        now += millis;
      }),
  };

  return {
    clock,
    /** Every pause asked for, in milliseconds, in order. */
    sleeps,
    now: () => now,
    /** Run an effect on this clock. */
    provide: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.provideService(effect, Clock.Clock, clock),
  };
};
