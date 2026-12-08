import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import {
  MemoryFiles,
  memoryProcessRunner,
  runContract,
} from "@bunny.net/effect-kit/testing";
import { Effect, type Scope } from "effect";
import { memoryPackageManagers } from "../../testing/memory/project.ts";
import { probingPackageManagers } from "../adapters/probing-package-managers.ts";
import {
  type PackageManagersSubject,
  packageManagersContract,
} from "./package-managers.contract.ts";

const inMemory: Effect.Effect<PackageManagersSubject> = Effect.sync(() => {
  const files = new MemoryFiles("/work");
  files.write("/work/project/package.json", "{}");
  return {
    managers: (installed) => memoryPackageManagers(files, () => installed),
    directory: "/work/project",
    join: posix.join,
    plantFile: (path, content) => Effect.sync(() => files.write(path, content)),
  };
});

/** The real adapter: lockfiles on disk, and the probes answered by a scripted runner, since which managers a machine has is not a test's to assume. */
const probing = (
  userAgent: string | undefined,
): Effect.Effect<PackageManagersSubject, never, Scope.Scope> =>
  Effect.map(
    Effect.acquireRelease(
      Effect.sync(() =>
        realpathSync(mkdtempSync(join(tmpdir(), "package-managers-"))),
      ),
      (sandbox) =>
        Effect.sync(() => rmSync(sandbox, { recursive: true, force: true })),
    ),
    (directory) => ({
      managers: (installed) =>
        probingPackageManagers(
          memoryProcessRunner(([executable, ...rest]) =>
            installed.some((manager) => manager === executable) &&
            rest.join(" ") === "--version"
              ? { exitCode: 0, stderr: "" }
              : undefined,
          ).runner,
          userAgent,
        ),
      directory,
      join,
      plantFile: (path, content) =>
        Effect.sync(() => {
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, content);
        }),
    }),
  );

runContract(packageManagersContract, {
  "in memory": inMemory,
  "by probing, on scripted probes": probing(undefined),
  // As the CLI builds it when another manager started it: that manager comes before the lockfile's.
  "by probing, started by npm": probing("npm/10.8.0 node/v22.0.0 darwin arm64"),
});
