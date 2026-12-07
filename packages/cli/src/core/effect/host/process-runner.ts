import {
  ProcessNotStarted,
  type ProcessRunnerService,
} from "@bunny.net/effect-kit";
import { Effect } from "effect";

/** The variables that carry the CLI's own credentials and configuration, the address storage requests go to among them. A child process gets none of them. */
export const WITHHELD_VARIABLES: ReadonlyArray<string> = [
  "BUNNYNET_API_KEY",
  "BUNNYNET_API_URL",
  "BUNNY_API_KEY",
  "BUNNYNET_STORAGE_URL",
];

/** The environment a child inherits: the caller's, minus the withheld names. */
export const childEnvironment = (
  environment: Readonly<Record<string, string | undefined>>,
  withheld: ReadonlyArray<string> = WITHHELD_VARIABLES,
): Record<string, string> => {
  // Without regard to case: Windows reads `bunnynet_api_key` as the same variable.
  const names = new Set(withheld.map((name) => name.toUpperCase()));
  const child: Record<string, string> = {};
  for (const [name, value] of Object.entries(environment)) {
    if (value !== undefined && !names.has(name.toUpperCase())) {
      child[name] = value;
    }
  }
  return child;
};

/**
 * `ProcessRunner` over `Bun.spawn`. The child is killed if the calling
 * fiber is interrupted while it runs, and is always waited for.
 */
export const liveProcessRunner: ProcessRunnerService = {
  run: (command, options = {}) =>
    Effect.scoped(
      Effect.gen(function* () {
        const child = yield* Effect.acquireRelease(
          Effect.try({
            try: () =>
              Bun.spawn([...command], {
                ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
                env: childEnvironment(process.env),
                stdin: "ignore",
                stdout: "ignore",
                stderr: "pipe",
              }),
            catch: () => new ProcessNotStarted({ executable: command[0] }),
          }),
          (started) =>
            Effect.promise(async () => {
              if (started.exitCode === null) started.kill();
              await started.exited;
            }),
        );
        const [exitCode, stderr] = yield* Effect.promise(() =>
          Promise.all([child.exited, new Response(child.stderr).text()]),
        );
        return { exitCode, stderr };
      }),
    ),
};
