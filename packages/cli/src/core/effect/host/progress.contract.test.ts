import {
  type ProgressSubject,
  progressContract,
  runContract,
} from "@bunny.net/effect-kit/testing";
import { Effect } from "effect";
import { runningSpinners } from "@/core/terminal/spinner.ts";
import { liveProgress } from "./progress.ts";

const spinners: Effect.Effect<ProgressSubject> = Effect.succeed({
  progress: liveProgress,
  running: runningSpinners,
});

runContract(progressContract, { "the CLI's spinner": spinners });
