import type { ProgressService } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { spinner } from "@/core/ui.ts";

/** `Progress` as the CLI's spinner, which is silent when stdout is not a terminal. */
export const liveProgress: ProgressService = {
  start: (label) =>
    Effect.map(
      Effect.acquireRelease(
        Effect.sync(() => spinner(label).start()),
        (spin) => Effect.sync(() => void spin.stop()),
      ),
      (spin) => ({
        relabel: (next) =>
          Effect.sync(() => {
            spin.text = next;
          }),
      }),
    ),
};
