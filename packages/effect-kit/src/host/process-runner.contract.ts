import { expect } from "bun:test";
import { Effect } from "effect";
import { defineContract } from "../testing/contract.ts";
import type {
  ProcessArguments,
  ProcessRunnerService,
} from "./process-runner.ts";

/**
 * What a `ProcessRunner` contract case is handed: the service, and commands
 * whose behaviour the implementation guarantees.
 */
export interface ProcessRunnerSubject {
  readonly processes: ProcessRunnerService;
  /** Exits 0 and writes nothing to stderr. */
  readonly succeeding: ProcessArguments;
  /** Exits 3 after writing `refused: <its first argument>` to stderr. */
  readonly failing: (argument: string) => ProcessArguments;
  /** Writes the directory it runs in to stderr, then exits 0. */
  readonly reportingDirectory: ProcessArguments;
  /** Names an executable that does not exist. */
  readonly missing: ProcessArguments;
  /** A directory that exists, to run a command in. */
  readonly directory: string;
}

export const processRunnerContract = defineContract<ProcessRunnerSubject>(
  "ProcessRunner",
  {
    "a command that exits 0 resolves with that code": (s) =>
      Effect.gen(function* () {
        expect(yield* s.processes.run(s.succeeding)).toEqual({
          exitCode: 0,
          stderr: "",
        });
      }),

    "a non-zero exit is a result carrying the code and stderr, not a failure": (
      s,
    ) =>
      Effect.gen(function* () {
        const result = yield* s.processes.run(s.failing("the-argument"));
        expect(result.exitCode).toBe(3);
        expect(result.stderr.trim()).toBe("refused: the-argument");
      }),

    "an argument is passed whole, never split or expanded by a shell": (s) =>
      Effect.gen(function* () {
        const argument = "two words; $HOME `id` *";
        const result = yield* s.processes.run(s.failing(argument));
        expect(result.stderr.trim()).toBe(`refused: ${argument}`);
      }),

    "a command runs in the directory given": (s) =>
      Effect.gen(function* () {
        const result = yield* s.processes.run(s.reportingDirectory, {
          cwd: s.directory,
        });
        expect(result.exitCode).toBe(0);
        expect(result.stderr.trim()).toBe(s.directory);
      }),

    "an executable that does not exist fails with ProcessNotStarted naming it":
      (s) =>
        Effect.gen(function* () {
          const failure = yield* Effect.flip(s.processes.run(s.missing));
          expect(failure._tag).toBe("ProcessNotStarted");
          expect(failure.executable).toBe(s.missing[0]);
        }),
  },
);
