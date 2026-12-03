import { Context, Effect, type Scope } from "effect";

export interface ProgressStep {
  /** Replace the step's label while it runs. */
  readonly relabel: (label: string) => Effect.Effect<void>;
}

export interface ProgressService {
  /**
   * Show a step until the scope closes, on success, failure or interrupt.
   * The step lasts as long as the scope it is started in, so start it in a
   * scope of its own (`Progress.step` does) unless it is meant to span
   * everything that follows.
   */
  readonly start: (
    label: string,
  ) => Effect.Effect<ProgressStep, never, Scope.Scope>;
}

/** A labelled step shown while work runs: a spinner in a terminal, nothing in a pipe. */
export class Progress extends Context.Tag("@bunny.net/effect-kit/Progress")<
  Progress,
  ProgressService
>() {
  /** Run `effect` under a step that ends when the effect does. */
  static readonly step =
    (label: string) =>
    <A, E, R>(
      effect: Effect.Effect<A, E, R>,
    ): Effect.Effect<A, E, R | Progress> =>
      Effect.scoped(
        Effect.zipRight(
          Effect.flatMap(Progress, (progress) => progress.start(label)),
          effect,
        ),
      );
}
