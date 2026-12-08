import { posix } from "node:path";
import { Effect, Option } from "effect";
import {
  type EnvEntry,
  EnvFileMalformed,
  type EnvFileService,
} from "../host/env-file.ts";

/** A dotenv file as the in-memory `EnvFile` holds it: its entries, or the keys whose quote never closes. */
export type MemoryEnvFile =
  | { readonly entries: ReadonlyArray<EnvEntry> }
  | { readonly unterminated: ReadonlyArray<string> };

/**
 * `EnvFile` over files held in memory, already parsed. `files` maps an
 * absolute path to its file and may be changed between calls.
 */
export const memoryEnvFile = (
  files: Map<string, MemoryEnvFile>,
  cwd = "/work",
): EnvFileService => ({
  find: () =>
    Effect.sync(() => {
      let directory = posix.resolve(cwd);
      while (true) {
        const candidate = posix.join(directory, ".env");
        if (files.has(candidate)) return Option.some(candidate);
        const parent = posix.dirname(directory);
        if (parent === directory) return Option.none();
        directory = parent;
      }
    }),
  read: (path) =>
    Effect.suspend(() => {
      const file = files.get(path);
      if (file === undefined) return Effect.succeed(Option.none());
      return "unterminated" in file
        ? Effect.fail(
            new EnvFileMalformed({ path, unterminated: file.unterminated }),
          )
        : Effect.succeed(Option.some(file.entries));
    }),
});
