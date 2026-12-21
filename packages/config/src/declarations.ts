/**
 * Turn a resolved bunny.jsonc into declarations for the deploy engine
 * (`@bunny.net/domain`'s `plan` and `apply`).
 *
 * This is the only place bunny.jsonc's own syntax is understood:
 * `${section.key.output}` becomes a ref to another entry, any other `${NAME}`
 * is read from the env file, a local file's path (a script's `entry`) is
 * read into the bytes it stands for, a local directory (a script's
 * `assets.directory`) is listed, and secrets must be references, never
 * values.
 */
import { type Declaration, deployObjects, ref, template } from "@bunny.net/domain";
import { Effect, FileSystem, Path } from "effect";
import { ConfigError, type EntryConfig, type ResolvedConfig, SECTIONS } from "./config.ts";
import { listDirectory } from "./directory.ts";

const REFERENCE = /\$\{([^}]+)\}/g;

type Env = Readonly<Record<string, string | undefined>>;

/** `${...}` in one string: refs stay refs, env vars are filled in now. */
const toInput = (text: string, where: string, config: ResolvedConfig, env: Env) =>
  Effect.gen(function* () {
    const parts: Array<string | ReturnType<typeof ref>> = [];
    let last = 0;
    for (const match of text.matchAll(REFERENCE)) {
      const name = match[1] as string;
      parts.push(text.slice(last, match.index));
      last = (match.index ?? 0) + match[0].length;
      const [section, key, output, ...extra] = name.split(".");
      if (SECTIONS.includes(section as string) && output && extra.length === 0) {
        parts.push(ref(`${section}.${key}`, output));
        continue;
      }
      const value = env[name];
      if (value === undefined) {
        return yield* new ConfigError({
          message: `${where}: \${${name}} isn't set in ${config.envFile} or the environment`,
        });
      }
      parts.push(value);
    }
    parts.push(text.slice(last));
    // Join neighbouring text, so `${HOST}/api` around a ref stays one part.
    const kept: typeof parts = [];
    for (const part of parts) {
      const previous = kept.at(-1);
      if (part === "") continue;
      if (typeof part === "string" && typeof previous === "string") kept[kept.length - 1] = previous + part;
      else kept.push(part);
    }
    if (kept.every((part) => typeof part === "string")) return kept.join("");
    if (kept.length === 1) return kept[0];

    return template(kept);
  });

const convert = (
  value: unknown,
  where: string,
  config: ResolvedConfig,
  env: Env,
): Effect.Effect<unknown, ConfigError> => {
  if (typeof value === "string") return toInput(value, where, config, env);
  if (Array.isArray(value)) return Effect.forEach(value, (item) => convert(item, where, config, env));
  if (typeof value === "object" && value !== null) {
    return Effect.map(
      Effect.forEach(Object.entries(value), ([key, inner]) =>
        Effect.map(convert(inner, `${where}.${key}`, config, env), (converted) => [key, converted] as const),
      ),
      Object.fromEntries,
    );
  }

  return Effect.succeed(value);
};

/** A dotted key's value in an entry: `regions.primary`, `origin.storage`. */
const at = (entry: EntryConfig, key: string) =>
  key.split(".").reduce<unknown>((value, part) => (value as Record<string, unknown> | undefined)?.[part], entry);

/**
 * A local directory an entry names, listed. It has to be inside the project
 * (the directory of bunny.jsonc) and not the project itself, and it can't
 * hold a file the entry names (a script's `entry`): what's in it is published.
 */
const directoryOf = (
  entry: EntryConfig,
  fields: ReadonlyArray<{ readonly key: string }>,
  key: string,
  given: unknown,
  where: string,
  root: string,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const refuse = (message: string) => new ConfigError({ message: `${where}: ${message}` });
    if (typeof given !== "string" || given === "") return yield* refuse("name a directory");
    const resolved = path.resolve(root, given);
    const inside = path.relative(root, resolved);
    if (path.isAbsolute(given) || inside.startsWith("..") || path.isAbsolute(inside)) {
      return yield* refuse(`${given} isn't inside the project (${root})`);
    }
    if (inside === "") return yield* refuse("the project itself would be published: name a directory inside it");
    for (const other of fields) {
      const file = other.key === key ? undefined : at(entry, other.key);
      if (typeof file !== "string" || !/\.[A-Za-z0-9]+$/.test(file)) continue;
      const from = path.relative(resolved, path.resolve(root, file));
      if (!from.startsWith("..") && !path.isAbsolute(from)) {
        return yield* refuse(`${given} holds ${file} (${other.key}), which would be published with it`);
      }
    }
    const info = yield* fs.stat(resolved).pipe(Effect.mapError(() => refuse(`${given} doesn't exist`)));
    if (info.type !== "Directory") return yield* refuse(`${given} isn't a directory`);
    return yield* listDirectory(resolved).pipe(Effect.mapError((reason) => refuse(`${given} ${reason}`)));
  });

export interface DeclareOptions {
  /** Directory of bunny.jsonc; file paths are relative to it. */
  readonly root: string;
  readonly env: Env;
}

export const declarations = (config: ResolvedConfig, options: DeclareOptions) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const result: Declaration[] = [];

    for (const section of SECTIONS) {
      const object = deployObjects.get(section);
      if (!object) continue;
      for (const [key, entry] of Object.entries(config.sections[section] ?? {})) {
        const id = `${section}.${key}`;
        const values: Record<string, unknown> = {};

        for (const field of object.deploy.fields) {
          const given = at(entry, field.key);
          if (given === undefined) continue;
          const meta = object.createFields.get(field.input) ?? object.updateFields.get(field.input);
          // A file's path stands for its contents, taken as they are, never scanned for `${...}`.
          if (meta?.local === "file") {
            const file = path.resolve(options.root, given as string);
            const bytes = yield* fs
              .readFile(file)
              .pipe(Effect.mapError(() => new ConfigError({ message: `${id}.${field.key}: can't read ${file}` })));
            values[field.key] = [{ path: given as string, bytes }];
            continue;
          }
          // A directory is listed, not read: the action reads each file when its turn comes.
          if (meta?.local === "directory") {
            values[field.key] = yield* directoryOf(
              entry,
              object.deploy.fields,
              field.key,
              given,
              `${id}.${field.key}`,
              options.root,
            );
            continue;
          }
          if (field.secret) {
            // A list of secret names reads each one from the env file.
            const secrets = Array.isArray(given)
              ? Object.fromEntries((given as string[]).map((secret) => [secret, `\${${secret}}`]))
              : (given as Record<string, string>);
            for (const [secret, value] of Object.entries(secrets)) {
              // A literal secret in a committed file is a leak; only references are allowed.
              if (!/^\$\{[^}]+\}$/.test(value)) {
                return yield* new ConfigError({
                  message: `${id}.${field.key}.${secret} must be a reference like "\${${secret}}", never the value itself`,
                });
              }
            }
            values[field.key] = yield* convert(secrets, `${id}.${field.key}`, config, options.env);
            continue;
          }
          values[field.key] = yield* convert(given, `${id}.${field.key}`, config, options.env);
        }

        result.push({
          id,
          section,
          key,
          object,
          values,
          ...(entry.id !== undefined ? { objectId: entry.id } : {}),
          name: entry.name ?? [config.name, key, config.environment].filter(Boolean).join("-"),
          ...(entry.name !== undefined ? { givenName: entry.name } : {}),
        });
      }
    }

    return result;
  });
