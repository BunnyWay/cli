/**
 * What a session keeps on this machine between runs: the lines typed
 * (history) and entries saved by name (views), in the CLI's own config
 * folder, `$XDG_CONFIG_HOME/bunny/`, else `~/.config/bunny/`. The released
 * CLI's files and format, so what's in them carries over both ways. They're
 * the interface's, like flags and prompts, so no port reaches them: the
 * `Workspace` port stays inside the working directory. A statement can hold
 * a secret, so new files are readable by you only.
 */
import { CommandInputError } from "@bunny.net/catalogue";
import { writeFileSafely } from "@bunny.net/config";
import { Effect, FileSystem, Path } from "effect";
import { optionalEnv } from "./config-file.ts";

/** How many lines history keeps. */
export const HISTORY_SIZE = 1000;

/** The CLI's config folder, or none when neither HOME nor XDG_CONFIG_HOME is set. */
const configFolder = Effect.gen(function* () {
  const path = yield* Path.Path;
  const home = (yield* optionalEnv("HOME")) ?? (yield* optionalEnv("USERPROFILE"));
  const base = (yield* optionalEnv("XDG_CONFIG_HOME")) ?? (home ? path.join(home, ".config") : undefined);
  return base ? path.join(base, "bunny") : undefined;
});

const write = (file: string, text: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.makeDirectory((yield* Path.Path).dirname(file), { recursive: true, mode: 0o700 });
    yield* writeFileSafely(file, text, { mode: 0o600 });
  }).pipe(Effect.mapError((error) => new CommandInputError({ message: `Couldn't write ${file}: ${error.message}` })));

/** The lines typed before, newest first, as readline holds them. */
export const readHistory = (name: string) =>
  Effect.gen(function* () {
    const folder = yield* configFolder;
    if (!folder) return [];
    const file = (yield* Path.Path).join(folder, name);
    const text = yield* (yield* FileSystem.FileSystem).readFileString(file).pipe(Effect.orElseSucceed(() => ""));
    return text.split("\n").filter((line) => line !== "");
  });

/** Replace the history with these lines, newest first, keeping the newest. */
export const writeHistory = (name: string, lines: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const folder = yield* configFolder;
    if (!folder) return;
    const kept = lines.slice(0, HISTORY_SIZE);
    yield* write((yield* Path.Path).join(folder, name), kept.map((line) => `${line}\n`).join(""));
  });

const NAME = /^[A-Za-z0-9_-]+$/;

/** Entries saved in one folder, a file each: `NAME.sql`. */
export interface Saved {
  readonly save: (
    name: string,
    text: string,
  ) => Effect.Effect<void, CommandInputError, FileSystem.FileSystem | Path.Path>;
  readonly read: (name: string) => Effect.Effect<string, CommandInputError, FileSystem.FileSystem | Path.Path>;
  readonly list: Effect.Effect<
    ReadonlyArray<{ readonly name: string; readonly text: string }>,
    never,
    FileSystem.FileSystem | Path.Path
  >;
  readonly remove: (name: string) => Effect.Effect<void, CommandInputError, FileSystem.FileSystem | Path.Path>;
}

/** Where an object's saved entries go: the folder given, else its own in the config folder, when its id is known. */
export const savedFolder = (name: string, given: string | undefined, id: string | undefined) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    if (given !== undefined) return path.resolve(given);
    const folder = yield* configFolder;
    return folder && id !== undefined && NAME.test(id) ? path.join(folder, name, id) : undefined;
  });

export const savedIn = (folder: string, extension: string): Saved => {
  const fileOf = (name: string) =>
    NAME.test(name)
      ? Effect.map(Path.Path, (path) => path.join(folder, `${name}${extension}`))
      : Effect.fail(new CommandInputError({ message: "A name takes letters, numbers, - and _ only" }));
  const missing = (name: string) => new CommandInputError({ message: `Nothing is saved as ${name}` });
  return {
    save: (name, text) => Effect.flatMap(fileOf(name), (file) => write(file, text)),
    read: (name) =>
      Effect.gen(function* () {
        const file = yield* fileOf(name);
        const text = yield* (yield* FileSystem.FileSystem)
          .readFileString(file)
          .pipe(Effect.mapError(() => missing(name)));
        return text.trim();
      }),
    list: Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const files = yield* fs.readDirectory(folder).pipe(Effect.orElseSucceed((): Array<string> => []));
      return yield* Effect.forEach(files.filter((file) => file.endsWith(extension)).sort(), (file) =>
        Effect.map(fs.readFileString(path.join(folder, file)).pipe(Effect.orElseSucceed(() => "")), (text) => ({
          name: file.slice(0, -extension.length),
          text: text.trim(),
        })),
      );
    }),
    remove: (name) =>
      Effect.gen(function* () {
        const file = yield* fileOf(name);
        yield* (yield* FileSystem.FileSystem).remove(file).pipe(Effect.mapError(() => missing(name)));
      }),
  };
};
