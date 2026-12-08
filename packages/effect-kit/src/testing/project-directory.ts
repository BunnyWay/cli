import { posix } from "node:path";
import { Effect, Option } from "effect";
import {
  isPlainFileName,
  PROJECT_STATE_DIRECTORY,
  type ProjectDirectoryService,
  ProjectFileUnavailable,
  UnsafeProjectPath,
} from "../host/project-directory.ts";
import type { MemoryFiles } from "./memory-files.ts";

const OWNER_ONLY = 0o600;

/** `ProjectDirectory` over a file tree held in memory. */
export const memoryProjectDirectory = (
  files: MemoryFiles,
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
    read: (root, name) =>
      Effect.as(
        // A file where the state directory should be holds no such file: an absence, as on disk.
        files.isDirectory(pathOf(root, name))
          ? available(root, name, "read")
          : Effect.void,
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
        const real = yield* insideProject(root, name);
        yield* available(root, name, "remove");
        return files.remove(real);
      }),
  };
};
