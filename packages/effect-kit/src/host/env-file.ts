import { Context, Data, type Effect, type Option } from "effect";

export interface EnvEntry {
  readonly key: string;
  readonly value: string;
}

/** A dotenv file holds a quoted value that never closes; reading it would send a truncated value. */
export class EnvFileMalformed extends Data.TaggedError("EnvFileMalformed")<{
  readonly path: string;
  /** The keys whose quote is left open. */
  readonly unterminated: ReadonlyArray<string>;
}> {}

export interface EnvFileService {
  /** The nearest `.env`, searching from the working directory upward. */
  readonly find: () => Effect.Effect<Option.Option<string>>;
  /** The entries of a dotenv file in file order, or none when the file does not exist. */
  readonly read: (
    path: string,
  ) => Effect.Effect<Option.Option<ReadonlyArray<EnvEntry>>, EnvFileMalformed>;
}

/**
 * Dotenv files, read as parsed entries. The host owns the parser, so a
 * headless use case never sees the file's syntax. Writing one is not a
 * capability: `serialiseEnvEntries` gives the text, and whoever owns the
 * destination writes it.
 */
export class EnvFile extends Context.Tag("@bunny.net/effect-kit/EnvFile")<
  EnvFile,
  EnvFileService
>() {}

/** The text of a dotenv file holding `entries`: one `KEY=value` line each, ended by a newline; nothing for no entries. */
export const serialiseEnvEntries = (entries: ReadonlyArray<EnvEntry>): string =>
  entries.map(({ key, value }) => `${key}=${value}\n`).join("");
