import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import {
  isPlainFileName,
  PROJECT_STATE_DIRECTORY,
  type ProjectDirectoryService,
  UnsafeProjectPath,
} from "@bunny.net/effect-kit";
import { Effect, Option } from "effect";

const OWNER_ONLY = 0o600;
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
 * or not its target exists yet. `realpath` alone fails on a link to a file
 * that is not there, which is exactly the link a write would create through.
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

const pathOf = (root: string, name: string): string =>
  join(root, PROJECT_STATE_DIRECTORY, name);

/** The path a write lands on, or a failure when a link takes it out of the project. */
const insideProject = (
  root: string,
  name: string,
): Effect.Effect<string, UnsafeProjectPath> =>
  Effect.suspend(() => {
    const path = pathOf(root, name);
    const landing = landingPath(path);
    return isPlainFileName(name) &&
      landing.startsWith(`${landingPath(root)}${sep}`)
      ? Effect.succeed(landing)
      : Effect.fail(new UnsafeProjectPath({ path }));
  });

/**
 * `ProjectDirectory` on the file system. `cwd` is read on every `locate`,
 * so the directory a command runs in is the one in force when it asks.
 */
export const liveProjectDirectory = (
  cwd: () => string = () => process.cwd(),
): ProjectDirectoryService => ({
  locate: (manifest) =>
    Effect.sync(() => {
      const start = resolve(cwd());
      let directory = start;
      while (true) {
        if (existsSync(pathOf(directory, manifest))) {
          return { root: directory, found: true };
        }
        const parent = dirname(directory);
        if (parent === directory) return { root: start, found: false };
        directory = parent;
      }
    }),
  pathOf,
  read: (root, name) =>
    Effect.sync(() => {
      const path = pathOf(root, name);
      return existsSync(path)
        ? Option.some(readFileSync(path, "utf-8"))
        : Option.none();
    }),
  write: (root, name, content) =>
    Effect.map(insideProject(root, name), (landing) => {
      mkdirSync(dirname(landing), { recursive: true });
      writeFileSync(landing, content, { mode: OWNER_ONLY });
      // `mode` applies only when the file is created; an existing file keeps its own.
      chmodSync(landing, OWNER_ONLY);
      return pathOf(root, name);
    }),
  remove: (root, name) =>
    Effect.map(insideProject(root, name), (landing) => {
      if (!existsSync(landing)) return false;
      unlinkSync(landing);
      return true;
    }),
});
