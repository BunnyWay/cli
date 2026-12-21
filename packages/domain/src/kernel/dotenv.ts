/**
 * `.env` files as text: reading one into variables, and setting variables in
 * one while keeping every other line (comments, order, what isn't ours) as
 * it was. The text functions are pure: the CLI reads and writes the file
 * (`--save-env`, `bunny deploy`'s secrets) itself. `readDotenvFile` and
 * `pullDotenv` are `env push` and `env pull`'s file side, through the
 * `Workspace` port.
 */
import { CommandInputError } from "@bunny.net/catalogue";
import { Effect } from "effect";
import { Workspace } from "./ports/index.ts";

/** One `KEY=value` line, as read. */
export interface DotenvEntry {
  readonly key: string;
  readonly value: string;
}

const LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/;

/** The key a line sets, if it sets one. */
export const dotenvKey = (line: string) => line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/)?.[1];

/**
 * Every `KEY=value` line, in order: an optional `export`, quotes (double
 * quotes as JSON), a trailing ` # comment` on an unquoted value. A value
 * whose quote never closes is in `unterminated`, not `entries`: pushed, it
 * would be cut short.
 */
export const parseDotenv = (text: string) => {
  const entries: Array<DotenvEntry> = [];
  const unterminated: Array<string> = [];
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(LINE);
    if (!match) continue;
    const [, key = "", raw = ""] = match;
    const quote = raw[0] === '"' || raw[0] === "'" ? raw[0] : undefined;
    if (quote && (raw.length < 2 || !raw.endsWith(quote))) {
      unterminated.push(key);
      continue;
    }
    const value =
      quote === '"'
        ? (() => {
            try {
              return JSON.parse(raw) as string;
            } catch {
              return raw.slice(1, -1);
            }
          })()
        : quote === "'"
          ? raw.slice(1, -1)
          : raw.replace(/\s+#.*$/, "");
    entries.push({ key, value });
  }

  return { entries, unterminated };
};

/** A value as a line holds it: bare when that's safe, else double-quoted JSON. */
export const dotenvValue = (value: string) => (/^[\w@%+=:,./-]*$/.test(value) ? value : JSON.stringify(value));

/**
 * `text` with each of `values` set: a line already setting the key is
 * replaced where it is, the rest are added at the end. Every other line is
 * kept. Says which keys were added and which changed.
 */
export const setDotenv = (text: string, values: ReadonlyArray<readonly [string, string]>) => {
  const pending = new Map(values);
  const current = new Map(parseDotenv(text).entries.map((entry) => [entry.key, entry.value]));
  const lines = text === "" ? [] : text.replace(/\r?\n$/, "").split(/\r?\n/);
  const updated = lines.map((line) => {
    const key = dotenvKey(line);
    if (!key || !pending.has(key)) return line;
    const value = pending.get(key) as string;
    pending.delete(key);
    return `${key}=${dotenvValue(value)}`;
  });
  for (const [key, value] of pending) updated.push(`${key}=${dotenvValue(value)}`);

  return {
    text: `${updated.join("\n")}\n`,
    added: values.filter(([key]) => !current.has(key)).map(([key]) => key),
    changed: values.filter(([key, value]) => current.has(key) && current.get(key) !== value).map(([key]) => key),
  };
};

/**
 * The variables an env file sets, for `env push`: a missing file, or a
 * quote that never closes (the value would be pushed cut short), is refused.
 */
export const readDotenvFile = (file: string) =>
  Effect.gen(function* () {
    const text = yield* Workspace.use((workspace) => workspace.read(file));
    if (text === undefined) return yield* new CommandInputError({ message: `--file: ${file} doesn't exist` });
    const { entries, unterminated } = parseDotenv(text);
    if (unterminated.length > 0) {
      return yield* new CommandInputError({
        message: `Unclosed quote in ${file}: ${unterminated.join(", ")}. Close it, or the value would be pushed cut short`,
      });
    }
    return entries;
  });

/** Refuse a flag (`--only`) naming variables the env file doesn't set. */
export const requireSet = (file: string, flag: string, names: Iterable<string>, set: ReadonlySet<string>) => {
  const missing = [...names].filter((name) => !set.has(name));
  return missing.length === 0
    ? Effect.void
    : Effect.fail(new CommandInputError({ message: `${flag} names ${missing.join(", ")}, which ${file} doesn't set` }));
};

/**
 * Set `values` in the env file, for `env pull`: each where the file has
 * it, added where it doesn't, every other line kept, the file readable by
 * you only. Written only when something changed, or to start it. Says
 * which keys were added and which changed.
 */
export const pullDotenv = (file: string, values: ReadonlyArray<readonly [string, string]>) =>
  Effect.gen(function* () {
    const workspace = yield* Workspace;
    const before = (yield* workspace.read(file)) ?? "";
    const updated = setDotenv(before, values);
    if (updated.added.length > 0 || updated.changed.length > 0 || before === "") {
      yield* workspace.write(file, updated.text, { private: true });
    }
    return { added: updated.added, changed: updated.changed };
  });
