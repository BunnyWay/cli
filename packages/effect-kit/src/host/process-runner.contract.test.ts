import { Effect } from "effect";
import { runContract } from "../testing/contract.ts";
import { memoryProcessRunner } from "../testing/process-runner.ts";
import {
  type ProcessRunnerSubject,
  processRunnerContract,
} from "./process-runner.contract.ts";

const inMemory: Effect.Effect<ProcessRunnerSubject> = Effect.sync(() => ({
  processes: memoryProcessRunner(([executable, argument], { cwd }) => {
    switch (executable) {
      case "succeed":
        return { exitCode: 0, stderr: "" };
      case "fail":
        return { exitCode: 3, stderr: `refused: ${argument}\n` };
      case "where":
        return { exitCode: 0, stderr: `${cwd}\n` };
      default:
        return undefined;
    }
  }).runner,
  succeeding: ["succeed"],
  failing: (argument) => ["fail", argument],
  reportingDirectory: ["where"],
  missing: ["no-such-executable"],
  directory: "/work/project",
}));

runContract(processRunnerContract, { "in memory": inMemory });
