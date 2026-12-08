import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readlinkSync,
  readSync,
  realpathSync,
  type Stats,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import {
  isPlainFileName,
  PLAIN_FILE_LIMIT,
  PROJECT_STATE_DIRECTORY,
  type ProjectDirectoryService,
  ProjectFileNotPlain,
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

/** What is at a name, the name itself and not what a link there leads to; none when nothing is. */
const entryAt = (path: string): Stats | undefined => {
  try {
    return lstatSync(path);
  } catch (thrown) {
    if (ABSENT.has(systemCode(thrown) ?? "")) return undefined;
    throw thrown;
  }
};

/**
 * Whether the name is a plain file in a plain state directory: `true` for
 * a file, `false` when nothing is there to act on (no entry, no state
 * directory, or a file where the state directory should be), and a
 * refusal for a link at either or for what is not a file.
 */
const plainFile = (
  root: string,
  name: string,
  operation: "read" | "remove",
): Effect.Effect<
  boolean,
  UnsafeProjectPath | ProjectFileNotPlain | ProjectFileUnavailable
> => {
  const path = pathOf(root, name);
  if (!isPlainFileName(name)) {
    return Effect.fail(new UnsafeProjectPath({ path }));
  }
  return Effect.flatMap(
    onFile(path, operation, () => {
      const state = entryAt(join(root, PROJECT_STATE_DIRECTORY));
      if (state === undefined) return "absent" as const;
      if (state.isSymbolicLink()) return "directory-link" as const;
      if (!state.isDirectory()) return "absent" as const;
      const entry = entryAt(path);
      if (entry === undefined) return "absent" as const;
      if (entry.isSymbolicLink()) return "link" as const;
      return entry.isFile() ? ("file" as const) : ("not-file" as const);
    }),
    (found) =>
      found === "absent"
        ? Effect.succeed(false)
        : found === "file"
          ? Effect.succeed(true)
          : Effect.fail(new ProjectFileNotPlain({ path, why: found })),
  );
};

// Not followed, not waited for, never a controlling terminal. A system without a flag has zero for it: there the check above is what holds.
const READ_PLAIN =
  constants.O_RDONLY |
  (constants.O_NOFOLLOW ?? 0) |
  (constants.O_NONBLOCK ?? 0) |
  (constants.O_NOCTTY ?? 0);

/** What `readPlain` reads once the name was seen to be a file: judged again on the descriptor, and no further than the bound. */
const readBounded = (
  path: string,
): Option.Option<string> | ProjectFileNotPlain["why"] => {
  let descriptor: number;
  try {
    descriptor = openSync(path, READ_PLAIN);
  } catch (thrown) {
    const code = systemCode(thrown);
    // Gone since it was looked at; or a link put there since, which the open does not follow.
    if (ABSENT.has(code ?? "")) return Option.none();
    if (code === "ELOOP" || code === "EMLINK") return "link";
    throw thrown;
  }
  try {
    if (!fstatSync(descriptor).isFile()) return "not-file";
    const bytes = Buffer.alloc(PLAIN_FILE_LIMIT + 1);
    let length = 0;
    while (length < bytes.length) {
      const read = readSync(
        descriptor,
        bytes,
        length,
        bytes.length - length,
        length,
      );
      if (read === 0) break;
      length += read;
    }
    return length > PLAIN_FILE_LIMIT
      ? "too-long"
      : Option.some(bytes.toString("utf-8", 0, length));
  } finally {
    closeSync(descriptor);
  }
};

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
  readPlain: (root, name) =>
    Effect.flatMap(plainFile(root, name, "read"), (there) => {
      const path = pathOf(root, name);
      return there
        ? Effect.flatMap(
            onFile(path, "read", () => readBounded(path)),
            (read) =>
              typeof read === "string"
                ? Effect.fail(new ProjectFileNotPlain({ path, why: read }))
                : Effect.succeed(read),
          )
        : Effect.succeed(Option.none<string>());
    }),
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
    // Looked at with `lstat`, which fails on a name it may not look at instead of reading it as no file;
    // and a file gone between the look and the `unlink` is answered as none, not as a failure.
    Effect.flatMap(plainFile(root, name, "remove"), (there) => {
      const path = pathOf(root, name);
      return there
        ? onFile(path, "remove", () => {
            try {
              // The name, and not where a link would lead: `unlink` never follows the last component.
              unlinkSync(path);
              return true;
            } catch (thrown) {
              if (ABSENT.has(systemCode(thrown) ?? "")) return false;
              throw thrown;
            }
          })
        : Effect.succeed(false);
    }),
});
