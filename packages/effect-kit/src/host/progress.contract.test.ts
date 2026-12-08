import { describe, expect } from "bun:test";
import { Effect } from "effect";
import { runContract } from "../testing/contract.ts";
import { effectTest } from "../testing/effect-test.ts";
import { recordingProgress } from "../testing/progress.ts";
import { type ProgressSubject, progressContract } from "./progress.contract.ts";

const recording: Effect.Effect<ProgressSubject> = Effect.sync(() => {
  const { progress, running } = recordingProgress();
  return { progress, running };
});

runContract(progressContract, { recording });

describe("recordingProgress", () => {
  effectTest(
    "records each step's start, its new labels and its end under the label it ended with",
    () =>
      Effect.gen(function* () {
        const { progress, events } = recordingProgress();
        yield* Effect.scoped(
          Effect.gen(function* () {
            const step = yield* progress.start("Cloning...");
            yield* step.relabel("Installing...");
          }),
        );
        expect(events()).toEqual([
          { event: "started", label: "Cloning..." },
          { event: "relabelled", label: "Installing..." },
          { event: "ended", label: "Installing..." },
        ]);
      }),
  );
});
