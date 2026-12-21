/**
 * Waiting for something to become true outside our control: a DNS record
 * resolving, a certificate issued, a video encoded, the edge serving a new
 * deploy. One helper, so every wait behaves the same:
 *
 * - polls an effect until a predicate holds, sleeping longer between tries
 *   (`interval`, times `backoff`, up to `maxInterval`);
 * - gives up after `timeout` with `WaitTimedOut`, which says what it waited
 *   for, how long, and what it last saw;
 * - reports each step through the `Progress` port, which the CLI shows and
 *   MCP keeps quiet;
 * - in a dry run (`Planning` set), polls nothing: it adds "would wait for …"
 *   to the plan and answers none.
 *
 * Time comes from Effect's `Clock`, so tests run it on a virtual clock. A
 * poll that can hang must bound itself (the `Probe` port gives up after 4s):
 * the timeout is checked between tries, not raced against one.
 */
import { Clock, Data, Duration, Effect, Option } from "effect";
import { Planning } from "./ports/plan.ts";
import { Progress } from "./ports/progress.ts";

export class WaitTimedOut extends Data.TaggedError("WaitTimedOut")<{
  readonly what: string;
  /** Milliseconds it waited. */
  readonly after: number;
  readonly attempts: number;
  /** What the last try found, when the waiter can say. */
  readonly last?: string;
}> {
  override get message() {
    const tries = `${this.attempts} ${this.attempts === 1 ? "try" : "tries"}`;
    return `Gave up waiting for ${this.what} after ${Duration.format(Duration.millis(this.after))} (${tries}${this.last ? `; last: ${this.last}` : ""})`;
  }
  get hint() {
    return "It may still happen: check again in a minute.";
  }
}

export interface WaitOptions<A, E, R> {
  /** What it waits for, as the end of "waiting for …": `the edge to serve deploy 1a2b3c4d`. */
  readonly what: string;
  /** One try. Given the try's number, from 1. Its failures fail the wait: catch the ones that mean "not yet". */
  readonly poll: (attempt: number) => Effect.Effect<A, E, R>;
  /** Whether what a try found is what it waits for. */
  readonly until: (value: A) => boolean;
  readonly timeout: Duration.Input;
  /** The first pause between tries. Default: 1 second. */
  readonly interval?: Duration.Input;
  /** Each pause is the last one times this. Default: 1.5. 1 keeps it fixed. */
  readonly backoff?: number;
  /** No pause is longer than this. Default: 5 seconds. */
  readonly maxInterval?: Duration.Input;
  /** Once ready, still wait until this long has passed since it started (a change reaching every node). */
  readonly minimum?: Duration.Input;
  /** What a try found, for progress and the timeout's message: `deploy 9f8e7d6c`. */
  readonly describe?: (value: A) => string;
}

/**
 * Poll until `until` holds: some value it held for, none in a dry run, or
 * `WaitTimedOut` after `timeout`.
 */
export const waitFor = <A, E, R>(options: WaitOptions<A, E, R>): Effect.Effect<Option.Option<A>, E | WaitTimedOut, R> =>
  Effect.gen(function* () {
    const { what } = options;
    const progress = yield* Progress;
    const plan = yield* Planning;
    if (plan) {
      plan.steps.push(`would wait for ${what}`);
      yield* progress.report({ _tag: "Finished", what, outcome: "planned", attempts: 0, elapsed: 0 });
      return Option.none<A>();
    }

    const timeout = Duration.toMillis(options.timeout);
    const maxInterval = Duration.toMillis(options.maxInterval ?? Duration.seconds(5));
    const minimum = Duration.toMillis(options.minimum ?? Duration.zero);
    const backoff = options.backoff ?? 1.5;
    const start = yield* Clock.currentTimeMillis;
    const elapsed = Effect.map(Clock.currentTimeMillis, (now) => now - start);
    let interval = Duration.toMillis(options.interval ?? Duration.seconds(1));
    yield* progress.report({ _tag: "Started", what });

    for (let attempt = 1; ; attempt++) {
      const value = yield* options.poll(attempt);
      if (options.until(value)) {
        const spent = yield* elapsed;
        if (spent < minimum) yield* Effect.sleep(Duration.millis(minimum - spent));
        yield* progress.report({
          _tag: "Finished",
          what,
          outcome: "ready",
          attempts: attempt,
          elapsed: yield* elapsed,
        });
        return Option.some(value);
      }
      const note = options.describe?.(value);
      const spent = yield* elapsed;
      yield* progress.report({
        _tag: "Polled",
        what,
        attempt,
        elapsed: spent,
        ...(note !== undefined ? { note } : {}),
      });
      const left = timeout - spent;
      if (left <= 0) {
        yield* progress.report({ _tag: "Finished", what, outcome: "timed-out", attempts: attempt, elapsed: spent });
        return yield* new WaitTimedOut({
          what,
          after: spent,
          attempts: attempt,
          ...(note !== undefined ? { last: note } : {}),
        });
      }
      yield* Effect.sleep(Duration.millis(Math.min(interval, left)));
      interval = Math.min(interval * backoff, maxInterval);
    }
  });
