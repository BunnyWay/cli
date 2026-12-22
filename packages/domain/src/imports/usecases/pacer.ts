/**
 * How often a run hands a video to Stream. Stream fetches each one straight
 * from the source, and a big import can make those fetches fail (HTTP 422 or
 * 503) until videos are handed over more slowly. So the gap between two of
 * them starts at `--delay`, doubles when that happens (from at least 15
 * seconds, up to 2 minutes), and narrows again after 10 in a row work.
 */
import { Clock, Duration, Effect, Semaphore } from "effect";

const MIN_BACKOFF = 15_000;
const MAX_BACKOFF = 120_000;
const RECOVERY = 10;

/** Statuses of Stream's fetch that a slower try usually gets past. */
export const isTooFast = (error: unknown) => {
  const { _tag, status } = (error ?? {}) as { readonly _tag?: string; readonly status?: number };
  return _tag === "ApiRejected" && (status === 422 || status === 503);
};

export const makePacer = (delay: number) =>
  Effect.gen(function* () {
    const one = yield* Semaphore.make(1);
    const base = delay * 1000;
    let gap = base;
    let widest = base;
    let last = Number.NEGATIVE_INFINITY;
    let backoffs = 0;
    let successes = 0;
    return {
      /** The widest gap it reached, in seconds. */
      widest: () => widest / 1000,
      /** Wait for a turn, in order; answers with what `tooFast` takes. */
      turn: one.withPermits(1)(
        Effect.gen(function* () {
          for (;;) {
            // Measured again on waking: the gap may have grown meanwhile.
            const wait = last + gap - (yield* Clock.currentTimeMillis);
            if (wait <= 0) break;
            yield* Effect.sleep(Duration.millis(wait));
          }
          last = yield* Clock.currentTimeMillis;
          return backoffs;
        }),
      ),
      /** A fetch failed: the new gap in seconds, or none at the widest or when its burst counted already. */
      tooFast: (turn: number) =>
        Effect.map(Clock.currentTimeMillis, (now) => {
          successes = 0;
          const wider = Math.min(Math.max(gap * 2, MIN_BACKOFF), MAX_BACKOFF);
          if (turn < backoffs || wider <= gap) return undefined;
          gap = wider;
          widest = Math.max(widest, gap);
          backoffs++;
          last = Math.max(last, now);
          return gap / 1000;
        }),
      /** One worked: the narrower gap in seconds when enough in a row have (`base` when it's back there). */
      worked: () => {
        if (gap <= base || ++successes < RECOVERY) return undefined;
        successes = 0;
        gap = gap / 2 < MIN_BACKOFF ? base : Math.max(gap / 2, base);
        return { seconds: gap / 1000, base: gap === base };
      },
    };
  });
