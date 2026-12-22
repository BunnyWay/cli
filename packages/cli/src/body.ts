/**
 * A request body from the command line: JSON as typed, `@file.json`'s
 * contents, or `-` for standard input. Generated commands and `bunny api`
 * share it.
 */
import { CommandInputError } from "@bunny.net/catalogue";
import { Effect, FileSystem } from "effect";
import { Stdin } from "./session.ts";

/** Standard input as text, to its end. */
export const readStdin = Effect.flatMap(Stdin, (stdin) => stdin.readAll);

/** Standard input when something is piped in (not a terminal), else nothing. */
export const pipedStdin = Effect.gen(function* () {
  const stdin = yield* Stdin;
  if (stdin.isTerminal) return undefined;
  const text = (yield* stdin.readAll).trim();
  return text === "" ? undefined : text;
});

export const parseJson = (text: string, from: string) =>
  Effect.try({
    try: () => JSON.parse(text) as unknown,
    catch: () => new CommandInputError({ message: `${from} isn't JSON` }),
  });

export const readJsonFile = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs
      .readFileString(path)
      .pipe(Effect.mapError(() => new CommandInputError({ message: `Cannot read ${path}` })));
    return yield* parseJson(text, path);
  });

export const parseBody = (raw: string) =>
  Effect.gen(function* () {
    if (raw === "-") return yield* parseJson(yield* readStdin, "Standard input");
    if (raw.startsWith("@")) return yield* readJsonFile(raw.slice(1));

    return yield* Effect.try({
      try: () => JSON.parse(raw) as unknown,
      catch: () =>
        new CommandInputError({ message: "--body must be JSON, @path/to/file.json, or - for standard input" }),
    });
  });
