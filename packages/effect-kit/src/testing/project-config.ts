import { posix } from "node:path";
import { Effect, Either, Option } from "effect";
import { handedOut } from "../host/handed-out.ts";
import {
  PROJECT_CONFIG_FILE,
  type ProjectConfigFile,
  type ProjectConfigService,
} from "../host/project-config.ts";
import { ProjectFileUnavailable } from "../host/project-directory.ts";

/** A `bunny.jsonc` as the in-memory `ProjectConfig` holds it: its text, and the system's code for refusing a write when it is not to be written; or the system's code for why it cannot be read. */
export type MemoryConfigFile =
  | {
      readonly text: string;
      readonly unwritable?: string;
      readonly unreadable?: never;
    }
  | { readonly unreadable: string; readonly text?: never };

export interface MemoryConfigHost {
  /** The working directory. */
  readonly cwd?: string;
}

/**
 * `ProjectConfig` over files held in memory. `files` maps an absolute path
 * to its file and may be changed between calls.
 */
export const memoryProjectConfig = (
  files: Map<string, MemoryConfigFile>,
  host: MemoryConfigHost | string = {},
): ProjectConfigService => {
  const { cwd = "/work" } = typeof host === "string" ? { cwd: host } : host;
  const from = posix.resolve(cwd);
  const handed = handedOut<ProjectConfigFile, string>();
  const unavailable = (path: string, code: string) =>
    new ProjectFileUnavailable({ path, operation: "write", code });
  /** The file at the path remembered for `file`, as it is now, or why it cannot be written. An object this service did not hand out dies here. */
  const current = (file: ProjectConfigFile) =>
    Effect.suspend(() => {
      const path = handed.known(file);
      const held = files.get(path);
      if (held === undefined) return Effect.fail(unavailable(path, "ENOENT"));
      if (held.unreadable !== undefined) {
        return Effect.fail(unavailable(path, held.unreadable));
      }
      if (held.unwritable !== undefined) {
        return Effect.fail(unavailable(path, held.unwritable));
      }
      return Effect.succeed({ path, held });
    });
  return {
    directory: () => Effect.succeed(from),
    read: () =>
      Effect.suspend(
        (): Effect.Effect<
          Option.Option<ProjectConfigFile>,
          ProjectFileUnavailable
        > => {
          let directory = from;
          while (true) {
            const path = posix.join(directory, PROJECT_CONFIG_FILE);
            const file = files.get(path);
            if (file !== undefined) {
              if (file.unreadable !== undefined) {
                return Effect.fail(
                  new ProjectFileUnavailable({
                    path,
                    operation: "read",
                    code: file.unreadable,
                  }),
                );
              }
              return Effect.succeed(
                Option.some(
                  handed.remember(
                    Object.freeze({ text: file.text, path }),
                    path,
                  ),
                ),
              );
            }
            const parent = posix.dirname(directory);
            if (parent === directory) return Effect.succeed(Option.none());
            directory = parent;
          }
        },
      ),
    directoryOf: (file) => Effect.sync(() => posix.dirname(handed.known(file))),
    writable: (file) => Effect.asVoid(current(file)),
    rewrite: (file, change) =>
      Effect.map(current(file), ({ path, held }) =>
        Either.match(change(held.text), {
          onLeft: (refusal) => Option.some(refusal),
          onRight: (text) => {
            files.set(path, { ...held, text });
            return Option.none();
          },
        }),
      ),
  };
};
