/**
 * The port a use case reports progress through while it waits (what it's
 * waiting for, each try, and how it ended), moves through long work (an
 * upload's bytes), or has something to say first (a cost). The CLI shows it on stderr when a
 * person is watching; MCP and tests leave the default, which says nothing.
 * Never the result: that's the action's document.
 */
import { Context, Effect, Layer } from "effect";

export type WaitEvent =
  | { readonly _tag: "Started"; readonly what: string }
  /** A try that didn't find it ready. `note` says what it found instead, if the waiter can say. */
  | {
      readonly _tag: "Polled";
      readonly what: string;
      readonly attempt: number;
      readonly elapsed: number;
      readonly note?: string;
    }
  | {
      readonly _tag: "Finished";
      readonly what: string;
      readonly outcome: "ready" | "timed-out" | "planned";
      readonly attempts: number;
      /** Milliseconds since it started. */
      readonly elapsed: number;
    }
  /** Work that isn't a wait moved on: bytes of an upload sent, videos of an import queued. */
  | {
      readonly _tag: "Advanced";
      readonly what: string;
      readonly done: number;
      readonly total: number;
      readonly unit: "bytes" | "items";
    }
  /** Something a person should know before the result, such as what a paid action will cost. Not the result. */
  | { readonly _tag: "Noted"; readonly message: string };

export interface ProgressService {
  readonly report: (event: WaitEvent) => Effect.Effect<void>;
}

/** Quiet unless an interface says otherwise, so nothing has to provide it. */
export const Progress = Context.Reference<ProgressService>("@bunny.net/domain/Progress", {
  defaultValue: () => ({ report: () => Effect.void }),
});

/** Progress for tests: every event lands in `events`. */
export const progressRecorder = (events: Array<WaitEvent>) =>
  Layer.succeed(Progress, { report: (event) => Effect.sync(() => void events.push(event)) });
