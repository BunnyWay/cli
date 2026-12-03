/**
 * Raw captures and literal lists never sit inside a git work tree: a file
 * that is not there cannot be committed by accident.
 */
import { existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** The nearest ancestor that exists, with symbolic links resolved. */
function nearestExisting(path: string): string {
  let current = resolve(path);
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return realpathSync(current);
}

/**
 * Whether a path, existing or not, is inside a git work tree. A `.git` entry
 * in any ancestor counts, file or directory, so a linked work tree and a
 * submodule count too.
 */
export function insideGitWorkTree(path: string): boolean {
  let current = nearestExisting(path);
  for (;;) {
    if (existsSync(join(current, ".git"))) return true;
    const parent = dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

/**
 * The top of the tree this tool lives in: the nearest directory above the
 * tool that holds `packages/cli`. Found by layout, not by `.git`: a source
 * export, an archive or a build context has no `.git` and is still a place a
 * capture must not land in.
 */
export function ownTree(toolDirectory: string = import.meta.dir): string {
  let current = realpathSync(toolDirectory);
  for (;;) {
    if (existsSync(join(current, "packages", "cli"))) return current;
    const parent = dirname(current);
    if (parent === current) {
      // Fail closed: without knowing its own tree, nothing can be called outside it.
      throw new Error(
        "The tool cannot find the tree it lives in (no directory above it holds packages/cli). Nothing is written.",
      );
    }
    current = parent;
  }
}

function isInside(path: string, directory: string): boolean {
  return path === directory || path.startsWith(`${directory}/`);
}

/** Whether a path, existing or not, is inside the tool's own tree. */
export function insideOwnTree(
  path: string,
  toolDirectory: string = import.meta.dir,
): boolean {
  return isInside(nearestExisting(path), ownTree(toolDirectory));
}

/**
 * The directory captures go to, resolved, or an error saying why not. Checked
 * twice over: against the tool's own tree by layout, and against any git work
 * tree.
 */
export function resolveOutsideRepo(
  path: string,
  toolDirectory: string = import.meta.dir,
): string {
  const absolute = resolve(path);
  if (insideOwnTree(absolute, toolDirectory)) {
    throw new Error("--out is inside this repository. Captures stay outside.");
  }
  if (insideGitWorkTree(absolute)) {
    throw new Error(
      "--out is inside a git work tree. Captures stay outside any repository.",
    );
  }
  return absolute;
}
