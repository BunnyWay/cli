import { existsSync, lstatSync, readlinkSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

const MAX_LINK_DEPTH = 40;

const isLink = (path: string): boolean => {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
};

/**
 * Where a write to `path` would land: every symbolic link followed, whether
 * or not its target exists yet. The CLI's `ProjectDirectory` has the same
 * function for the state directory; the kit holds no file-system code, so
 * each adapter that writes keeps its own.
 */
export const landingPath = (path: string, depth = 0): string => {
  if (depth > MAX_LINK_DEPTH) {
    throw new Error(`Too many levels of symbolic links: ${path}`);
  }
  const absolute = resolve(path);
  if (isLink(absolute)) {
    return landingPath(
      resolve(dirname(absolute), readlinkSync(absolute)),
      depth + 1,
    );
  }
  if (existsSync(absolute)) return realpathSync(absolute);
  const parent = dirname(absolute);
  return parent === absolute
    ? absolute
    : join(landingPath(parent, depth + 1), basename(absolute));
};
