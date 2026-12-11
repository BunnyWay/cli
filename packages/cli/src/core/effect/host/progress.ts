import type { ProgressService } from "@bunny.net/effect-kit";
import { Effect } from "effect";
import { clackSpinner } from "@/core/ui.ts";

/** `Progress` as a Clack spinner on stderr, silent when stdout is not a terminal. */
export const liveProgress: ProgressService = {
  start: (label) =>
    Effect.map(
      Effect.acquireRelease(
        Effect.sync(() => clackSpinner(label).start()),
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
