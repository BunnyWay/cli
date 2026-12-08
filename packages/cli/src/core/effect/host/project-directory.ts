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
  ProjectFileUnavailable,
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
    // The system's own code for it, so a caller that types the system's refusals types this one too.
    throw Object.assign(
      new Error(`Too many levels of symbolic links: ${path}`),
      { code: "ELOOP" },
    );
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

/**
 * The system's code on an error it threw (`EISDIR`, `EACCES`); none for
 * anything else that was thrown. The runtime's own codes for a misuse
 * (`ERR_INVALID_ARG_TYPE`) are not the system's: those are bugs.
 */
const systemCode = (thrown: unknown): string | undefined => {
  if (typeof thrown !== "object" || thrown === null || !("code" in thrown)) {
    return undefined;
  }
  return typeof thrown.code === "string" &&
    /^E(?!RR_)[A-Z0-9]{1,31}$/.test(thrown.code)
    ? thrown.code
    : undefined;
};

/** Runs a file operation: a refusal of the system's is a failure with its code, anything else thrown a defect. */
const onFile = <A>(
  path: string,
  operation: ProjectFileUnavailable["operation"],
  run: () => A,
): Effect.Effect<A, ProjectFileUnavailable> =>
  Effect.suspend(() => {
    try {
      return Effect.succeed(run());
    } catch (thrown) {
      const code = systemCode(thrown);
      return code === undefined
        ? Effect.die(thrown)
        : Effect.fail(new ProjectFileUnavailable({ path, operation, code }));
    }
  });

/**
 * The path a write or a removal lands on, or a failure when a link takes it
 * out of the project. Finding where it lands reads the file system, which
 * can refuse (a directory that cannot be entered, a link to itself): that
 * is the operation's own failure, typed like the rest.
 */
const insideProject = (
  root: string,
  name: string,
  operation: ProjectFileUnavailable["operation"],
): Effect.Effect<string, UnsafeProjectPath | ProjectFileUnavailable> => {
  const path = pathOf(root, name);
  return Effect.flatMap(
    onFile(path, operation, () => ({
      landing: landingPath(path),
      project: landingPath(root),
    })),
    ({ landing, project }) =>
      isPlainFileName(name) && landing.startsWith(`${project}${sep}`)
        ? Effect.succeed(landing)
        : Effect.fail(new UnsafeProjectPath({ path })),
  );
};

/** The system's codes that say a file is not there: no such entry, or a file where a directory on the way should be. */
const ABSENT = new Set(["ENOENT", "ENOTDIR"]);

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
  read: (root, name) => {
    const path = pathOf(root, name);
    // Read, and not looked for first: `existsSync` answers false for a file it may not look at, which would read as no file.
    return onFile(path, "read", () => {
      try {
        return Option.some(readFileSync(path, "utf-8"));
      } catch (thrown) {
        if (ABSENT.has(systemCode(thrown) ?? "")) return Option.none<string>();
        throw thrown;
      }
    });
  },
  write: (root, name, content) =>
    Effect.flatMap(insideProject(root, name, "write"), (landing) =>
      onFile(pathOf(root, name), "write", () => {
        mkdirSync(dirname(landing), { recursive: true });
        writeFileSync(landing, content, { mode: OWNER_ONLY });
        // `mode` applies only when the file is created; an existing file keeps its own.
        chmodSync(landing, OWNER_ONLY);
        return pathOf(root, name);
      }),
    ),
  remove: (root, name) =>
    Effect.flatMap(insideProject(root, name, "remove"), (landing) =>
      // Unlinked, and not looked for first: `existsSync` answers false for a file it may not look at, which would read as no file.
      onFile(pathOf(root, name), "remove", () => {
        try {
          unlinkSync(landing);
          return true;
        } catch (thrown) {
          if (ABSENT.has(systemCode(thrown) ?? "")) return false;
          throw thrown;
        }
      }),
    ),
});
