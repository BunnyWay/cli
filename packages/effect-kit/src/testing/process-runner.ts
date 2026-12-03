import { Effect } from "effect";
import {
  type ProcessArguments,
  ProcessNotStarted,
  type ProcessOptions,
  type ProcessResult,
  type ProcessRunnerService,
} from "../host/process-runner.ts";

export interface RecordedProcess {
  readonly command: ProcessArguments;
  readonly cwd: string | undefined;
}

/** What a scripted executable does when run. `undefined` means no such executable. */
export type ProcessScript = (
  command: ProcessArguments,
  options: ProcessOptions,
) => ProcessResult | undefined;

export interface MemoryProcessRunner {
  readonly runner: ProcessRunnerService;
  /** Every command asked for, in order, whether or not it started. */
  readonly started: () => ReadonlyArray<RecordedProcess>;
}

/**
 * `ProcessRunner` that starts nothing: each command is recorded and answered
 * by `script`. With no script every executable is missing, so a test that
 * forgets to script a command fails instead of passing on a silent success.
 */
export const memoryProcessRunner = (
  script: ProcessScript = () => undefined,
): MemoryProcessRunner => {
  const started: RecordedProcess[] = [];
  return {
    started: () => [...started],
    runner: {
      run: (command, options = {}) =>
        Effect.suspend(() => {
          started.push({ command, cwd: options.cwd });
          const result = script(command, options);
          return result === undefined
            ? Effect.fail(new ProcessNotStarted({ executable: command[0] }))
            : Effect.succeed(result);
        }),
    },
  };
};
