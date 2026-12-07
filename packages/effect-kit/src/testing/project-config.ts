import { posix } from "node:path";
import { Effect, Option } from "effect";
import {
  PROJECT_CONFIG_FILE,
  type ProjectConfigFile,
  type ProjectConfigService,
} from "../host/project-config.ts";
import { ProjectFileUnavailable } from "../host/project-directory.ts";

/** A `bunny.jsonc` as the in-memory `ProjectConfig` holds it: its text, or the system's code for why it cannot be read. */
export type MemoryConfigFile =
  | { readonly text: string; readonly unreadable?: never }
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
              return Effect.succeed(Option.some({ text: file.text, path }));
            }
            const parent = posix.dirname(directory);
            if (parent === directory) return Effect.succeed(Option.none());
            directory = parent;
          }
        },
      ),
  };
};
