import { lstatSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  PROJECT_CONFIG_FILE,
  type ProjectConfigFile,
  type ProjectConfigService,
  ProjectFileUnavailable,
} from "@bunny.net/effect-kit";
import { Effect, Option } from "effect";
import { codeOf, look } from "./looked.ts";

/** The system's codes for "nothing has that name here": the search goes on. Any other code is something that is there and cannot be read. */
const ABSENT = new Set(["ENOENT", "ENOTDIR"]);

export interface ProjectConfigHost {
  /** The working directory, read on every call. */
  readonly cwd: () => string;
}

const HOST: ProjectConfigHost = { cwd: () => process.cwd() };

/**
 * `ProjectConfig` on the file system.
 *
 * Each candidate is looked at before it is opened:
 *
 * 1. Does anything have the name? Asked of the name itself (`lstat`), so a
 *    link that leads nowhere is there, and fails, where an existence check
 *    would pass over it for a file further up.
 * 2. Is it a file? Anything else that is not a directory (a pipe, a
 *    device) is refused without being opened: opening a pipe waits for a
 *    writer that never comes.
 *
 * Only then is it read. Who the file belongs to is not asked: what the
 * process may read is read (the owner's ruling, 2026-12-02).
 */
export const liveProjectConfig = (
  host: Partial<ProjectConfigHost> = {},
): ProjectConfigService => {
  const { cwd } = { ...HOST, ...host };
  const unavailable = (path: string, code: string) =>
    Effect.fail(new ProjectFileUnavailable({ path, operation: "read", code }));
  return {
    directory: () => Effect.sync(() => resolve(cwd())),
    read: () =>
      Effect.suspend(
        (): Effect.Effect<
          Option.Option<ProjectConfigFile>,
          ProjectFileUnavailable
        > => {
          const from = resolve(cwd());
          let directory = from;
          while (true) {
            const path = join(directory, PROJECT_CONFIG_FILE);
            const name = look(() => lstatSync(path));
            if ("code" in name) {
              if (!ABSENT.has(name.code)) return unavailable(path, name.code);
            } else {
              const target = look(() => statSync(path));
              if ("code" in target) return unavailable(path, target.code);
              if (target.facts.isDirectory())
                return unavailable(path, "EISDIR");
              // Not a file and not a directory: never opened.
              if (!target.facts.isFile()) return unavailable(path, "EINVAL");
              try {
                const text = readFileSync(path, "utf8");
                return Effect.succeed(Option.some({ text, path }));
              } catch (cause) {
                return unavailable(path, codeOf(cause));
              }
            }
            const parent = dirname(directory);
            if (parent === directory) return Effect.succeed(Option.none());
            directory = parent;
          }
        },
      ),
  };
};
