import {
  type ProgressSubject,
  progressContract,
  runContract,
} from "@bunny.net/effect-kit/testing";
import { Effect } from "effect";
import { trackedSpinners } from "@/core/ui.ts";
import { liveProgress } from "./progress.ts";

const spinners: Effect.Effect<ProgressSubject> = Effect.succeed({
  progress: liveProgress,
  running: trackedSpinners,
});

runContract(progressContract, { "the CLI's spinner": spinners });
