import { Effect } from "effect";
import { liveProcessRunner } from "@/core/effect/host/process-runner.ts";

/**
 * Runs its arguments as one command through the live `ProcessRunner` and
 * prints the result to stderr, so a test can spawn this file and read what
 * reached the stdout of the process that ran the command.
 */
const [executable, ...rest] = process.argv.slice(2);
if (executable === undefined) throw new Error("usage: run-process <command>");
const result = await Effect.runPromise(
  liveProcessRunner.run([executable, ...rest]),
);
process.stderr.write(JSON.stringify(result));
