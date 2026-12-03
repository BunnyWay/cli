import { posix } from "node:path";
import { Effect, Option } from "effect";
import {
  isPlainFileName,
  PROJECT_STATE_DIRECTORY,
  type ProjectDirectoryService,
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
      Effect.sync(() =>
        Option.map(
          Option.fromNullable(files.read(pathOf(root, name))),
          (file) => file.content,
        ),
      ),
    write: (root, name, content) =>
      Effect.map(insideProject(root, name), (real) => {
        files.write(real, content, OWNER_ONLY);
        return pathOf(root, name);
      }),
    remove: (root, name) =>
      Effect.map(insideProject(root, name), (real) => files.remove(real)),
  };
};
