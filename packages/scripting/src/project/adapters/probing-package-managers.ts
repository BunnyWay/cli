import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ProcessRunnerService } from "@bunny.net/effect-kit";
import { Effect, Option } from "effect";
import {
  lockfileManagerAmong,
  PACKAGE_MANAGERS,
  type PackageManager,
} from "../domain/scaffold.ts";
import type { PackageManagersService } from "../ports/package-managers.ts";

/** The manager a directory's lockfile names. */
export const lockfileManager = (
  directory: string,
): Option.Option<PackageManager> =>
  lockfileManagerAmong((name) => existsSync(join(directory, name)));

/** The manager that started this process, from `npm_config_user_agent` (`bunx`, `npx`, `pnpm dlx` and `yarn dlx` set it). */
export const userAgentManager = (
  userAgent: string | undefined,
): Option.Option<PackageManager> => {
  const name = (userAgent ?? "").split(/\s+/)[0]?.split("/")[0]?.toLowerCase();
  return Option.fromNullable(
    PACKAGE_MANAGERS.find((manager) => manager === name),
  );
};

/**
 * `PackageManagers` by asking each candidate for its version: the manager
 * that started the CLI, then the lockfile's, then the first found, each
 * only if it is installed. The probes run in the caller's directory, never
 * in `directory`, which holds a template's code. A candidate that cannot
 * be started, or exits non-zero, is not installed.
 */
export const probingPackageManagers = (
  runner: ProcessRunnerService,
  userAgent: string | undefined,
): PackageManagersService => {
  const installed = (manager: PackageManager): Effect.Effect<boolean> =>
    runner.run([manager, "--version"]).pipe(
      Effect.map((result) => result.exitCode === 0),
      Effect.catchTag("ProcessNotStarted", () => Effect.succeed(false)),
    );
  return {
    choose: (directory) =>
      Effect.gen(function* () {
        const lockfile = lockfileManager(directory);
        const candidates = [
          ...Option.toArray(userAgentManager(userAgent)),
          ...Option.toArray(lockfile),
          ...PACKAGE_MANAGERS,
        ];
        for (const candidate of candidates) {
          if (yield* installed(candidate)) {
            return Option.some({
              manager: candidate,
              lockfile: Option.filter(lockfile, (named) => named !== candidate),
            });
          }
        }
        return Option.none();
      }),
  };
};
