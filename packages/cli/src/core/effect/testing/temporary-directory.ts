import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, type Scope } from "effect";

/**
 * A directory that exists for one test and is removed with its scope. The
 * path has no symbolic link in it, so it compares equal to what the file
 * system reports back.
 */
export const temporaryDirectory = (
  label: string,
): Effect.Effect<string, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() =>
      realpathSync(mkdtempSync(join(tmpdir(), `bunny-${label}-`))),
    ),
    (directory) =>
      Effect.sync(() => rmSync(directory, { recursive: true, force: true })),
  );
