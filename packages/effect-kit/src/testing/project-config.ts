import { posix } from "node:path";
import { Effect, Either, Option } from "effect";
import { handedOut } from "../host/handed-out.ts";
import {
  PROJECT_CONFIG_FILE,
  type ProjectConfigFile,
  type ProjectConfigService,
} from "../host/project-config.ts";
import { ProjectFileUnavailable } from "../host/project-directory.ts";

/**
 * A `bunny.jsonc` as the in-memory `ProjectConfig` holds it: its text, and
 * the system's code for refusing a write when it is not to be written; or
 * the system's code for why it cannot be read.
 *
 * `unwritableAfter` is a file that takes some writes and then no more: it
 * is found writable and rewritten `writes` times, and from then on every
 * write is refused with `code`. It is how a test fails the second of two
 * rewrites and not the first. A rewrite whose change is refused writes
 * nothing and is not counted.
 */
export type MemoryConfigFile =
  | {
      readonly text: string;
      readonly unwritable?: string;
      readonly unwritableAfter?: {
        readonly writes: number;
        readonly code: string;
      };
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
      if (
        held.unwritableAfter !== undefined &&
        held.unwritableAfter.writes <= 0
      ) {
        return Effect.fail(unavailable(path, held.unwritableAfter.code));
      }
      return Effect.succeed({ path, held });
    });
  /** The file of that name in `directory`, handed out; a failure when it is there and cannot be read; nothing when nothing there has the name. */
  const fileIn = (
    directory: string,
  ):
    | Effect.Effect<Option.Option<ProjectConfigFile>, ProjectFileUnavailable>
    | undefined => {
    const path = posix.join(directory, PROJECT_CONFIG_FILE);
    const file = files.get(path);
    if (file === undefined) return undefined;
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
        handed.remember(Object.freeze({ text: file.text, path }), path),
      ),
    );
  };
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
            const found = fileIn(directory);
            if (found !== undefined) return found;
            const parent = posix.dirname(directory);
            if (parent === directory) return Effect.succeed(Option.none());
            directory = parent;
          }
        },
      ),
    readHere: () =>
      Effect.suspend(() => fileIn(from) ?? Effect.succeed(Option.none())),
    directoryOf: (file) => Effect.sync(() => posix.dirname(handed.known(file))),
    writable: (file) => Effect.asVoid(current(file)),
    rewrite: (file, change) =>
      Effect.map(current(file), ({ path, held }) =>
        Either.match(change(held.text), {
          onLeft: (refusal) => Option.some(refusal),
          onRight: (text) => {
            files.set(path, {
              ...held,
              text,
              ...(held.unwritableAfter === undefined
                ? {}
                : {
                    unwritableAfter: {
                      ...held.unwritableAfter,
                      writes: held.unwritableAfter.writes - 1,
                    },
                  }),
            });
            return Option.none();
          },
        }),
      ),
  };
};
