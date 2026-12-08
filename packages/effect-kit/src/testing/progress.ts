import { Effect } from "effect";
import type { ProgressService } from "../host/progress.ts";

export type ProgressEvent =
  | { readonly event: "started"; readonly label: string }
  | { readonly event: "relabelled"; readonly label: string }
  | { readonly event: "ended"; readonly label: string };

export interface RecordingProgress {
  readonly progress: ProgressService;
  /** Every step event so far, in order. */
  readonly events: () => ReadonlyArray<ProgressEvent>;
  /** How many steps have started and not ended. */
  readonly running: () => number;
}

/** `Progress` that shows nothing and records what it was asked to show. */
export const recordingProgress = (): RecordingProgress => {
  const events: ProgressEvent[] = [];
  let running = 0;
  return {
    events: () => [...events],
    running: () => running,
    progress: {
      start: (label) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            running += 1;
            events.push({ event: "started", label });
            let current = label;
            return {
              label: () => current,
              relabel: (next: string) =>
                Effect.sync(() => {
                  current = next;
                  events.push({ event: "relabelled", label: next });
                }),
            };
          }),
          (step) =>
            Effect.sync(() => {
              running -= 1;
              events.push({ event: "ended", label: step.label() });
            }),
        ),
    },
  };
};
