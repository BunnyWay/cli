import type { ProgressService } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { spin } from "@/core/terminal/spinner.ts";

/** `Progress` as the CLI's spinner on stderr, silent when stdout is not a terminal. */
export const liveProgress: ProgressService = {
  start: (label) =>
    Effect.map(
      Effect.acquireRelease(
        Effect.sync(() => spin(label)),
        (running) => Effect.sync(() => running.stop()),
      ),
      (running) => ({
        relabel: (next) =>
          Effect.sync(() => {
            running.text = next;
          }),
      }),
    ),
};
