import { posix } from "node:path";
import { Effect, Option } from "effect";
import {
  isPlainFileName,
  PLAIN_FILE_LIMIT,
  PROJECT_STATE_DIRECTORY,
  type ProjectDirectoryService,
  ProjectFileNotPlain,
  ProjectFileUnavailable,
  UnsafeProjectPath,
} from "../host/project-directory.ts";
import type { MemoryFiles } from "./memory-files.ts";

const OWNER_ONLY = 0o600;

/**
 * Refusals of the system's that a tree in memory cannot stand for by its
 * shape: set a code and the next reads (`read`, `readPlain`) or removals of
 * a file that is there fail with it, as for a file the system will not
 * open. A test sets and clears them as it goes.
 */
export interface MemoryDirectoryRefusals {
  read?: string;
  remove?: string;
}

/** `ProjectDirectory` over a file tree held in memory. */
export const memoryProjectDirectory = (
  files: MemoryFiles,
  refusals: MemoryDirectoryRefusals = {},
): ProjectDirectoryService => {
  const pathOf = (root: string, name: string): string =>
    posix.join(root, PROJECT_STATE_DIRECTORY, name);

  /** The real path of a write's target, or a failure when a link takes it out of the project. */
  const insideProject = (
    root: string,
    name: string,
  ): Effect.Effect<string, UnsafeProjectPath> => {
    const path = pathOf(root, name);
    const real = files.resolve(path);
    return isPlainFileName(name) && real.startsWith(`${files.resolve(root)}/`)
      ? Effect.succeed(real)
      : Effect.fail(new UnsafeProjectPath({ path }));
  };

  /** The system's refusals this tree can stand for: a directory where the file should be, a file where a directory should be. */
  const available = (
    root: string,
    name: string,
    operation: ProjectFileUnavailable["operation"],
  ): Effect.Effect<void, ProjectFileUnavailable> => {
    const path = pathOf(root, name);
    const code = files.isDirectory(path)
      ? operation === "remove"
        ? "EPERM"
        : "EISDIR"
      : // A file where a directory should be holds nothing to remove: an absence there, as on disk.
        files.blockedByFile(path) && operation !== "remove"
        ? "ENOTDIR"
        : undefined;
    return code === undefined
      ? Effect.void
      : Effect.fail(new ProjectFileUnavailable({ path, operation, code }));
  };

  /** Whether the name is a plain file in a plain state directory, as `readPlain` and `remove` ask it. */
  const plain = (
    root: string,
    name: string,
  ): Effect.Effect<boolean, UnsafeProjectPath | ProjectFileNotPlain> => {
    const path = pathOf(root, name);
    const state = posix.join(root, PROJECT_STATE_DIRECTORY);
    const not = (why: ProjectFileNotPlain["why"]) =>
      Effect.fail(new ProjectFileNotPlain({ path, why }));
    if (!isPlainFileName(name)) {
      return Effect.fail(new UnsafeProjectPath({ path }));
    }
    if (files.isLink(state)) return not("directory-link");
    // A file where the state directory should be holds nothing.
    if (files.read(state) !== undefined) return Effect.succeed(false);
    if (files.isLink(path)) return not("link");
    if (files.isDirectory(path)) return not("not-file");
    return Effect.succeed(files.read(path) !== undefined);
  };

  const refused = (
    root: string,
    name: string,
    operation: "read" | "remove",
  ): Effect.Effect<void, ProjectFileUnavailable> => {
    const code = refusals[operation];
    return code === undefined
      ? Effect.void
      : Effect.fail(
          new ProjectFileUnavailable({
            path: pathOf(root, name),
            operation,
            code,
          }),
        );
  };

  return {
    locate: (manifest) =>
      Effect.sync(() => {
        let directory = posix.resolve(files.cwd);
        while (true) {
          if (files.read(pathOf(directory, manifest)) !== undefined) {
            return { root: directory, found: true };
          }
          const parent = posix.dirname(directory);
          if (parent === directory) {
            return { root: posix.resolve(files.cwd), found: false };
          }
          directory = parent;
        }
      }),
    pathOf,
    readPlain: (root, name) =>
      Effect.gen(function* () {
        if (!(yield* plain(root, name))) return Option.none();
        yield* refused(root, name, "read");
        const path = pathOf(root, name);
        const content = files.read(path)?.content ?? "";
        // The bound is on what is stored: bytes, not characters.
        if (new TextEncoder().encode(content).length > PLAIN_FILE_LIMIT) {
          return yield* Effect.fail(
            new ProjectFileNotPlain({ path, why: "too-long" }),
          );
        }
        return Option.some(content);
      }),
    read: (root, name) =>
      Effect.as(
        // A file where the state directory should be holds no such file: an absence, as on disk.
        files.isDirectory(pathOf(root, name))
          ? available(root, name, "read")
          : files.read(pathOf(root, name)) === undefined
            ? Effect.void
            : refused(root, name, "read"),
        Option.map(
          Option.fromNullable(files.read(pathOf(root, name))),
          (file) => file.content,
        ),
      ),
    write: (root, name, content) =>
      Effect.gen(function* () {
        const real = yield* insideProject(root, name);
        yield* available(root, name, "write");
        files.write(real, content, OWNER_ONLY);
        return pathOf(root, name);
      }),
    remove: (root, name) =>
      Effect.gen(function* () {
        if (!(yield* plain(root, name))) return false;
        yield* refused(root, name, "remove");
        return files.remove(pathOf(root, name));
      }),
  };
};
