/**
 * `bunny.jsonc`: the business objects a project needs, by name, and the ids
 * that tie each name to a real one on an account.
 *
 * The file is the state. An entry without an `id` is created on the next
 * deploy and its new id is written back, so committing the file is enough
 * for the next person (or CI) to deploy the same project. Secrets never
 * live here: they come from the environment file next to it.
 *
 * Nothing about an object is written here by hand. Each section's schema is
 * built from the IR: the object's `deploy` block names the keys, and its
 * `create` and `update` actions' fields say what each one takes.
 */

import { businessObjects, type DeployObject, deployObjects } from "@bunny.net/domain";
import type * as Ir from "@bunny.net/ir";
import { CONFIG_FILE, CONFIG_VERSION } from "@bunny.net/ir";
import { ir } from "@bunny.net/ir/data";
import { Effect, FileSystem, Schema } from "effect";
import { applyEdits, modify, type ParseError, parse, printParseErrorCode } from "jsonc-parser";
import { writeFileSafely } from "./safe-write.ts";

export { CONFIG_FILE, CONFIG_VERSION } from "@bunny.net/ir";

/** The sections bunny.jsonc takes, in plan order: one per business object with a `deploy` block. */
export const SECTIONS: ReadonlyArray<string> = [...deployObjects.keys()];

const described = (schema: Schema.Top, description?: string) =>
  description ? schema.annotate({ description }) : schema;

/** What one key of a record takes (a container's `port`). */
const recordKeySchema = (inner: Ir.RecordField): Schema.Top => {
  switch (inner.type) {
    case "integer":
      return Schema.Int;
    case "number":
      return Schema.Finite;
    case "boolean":
      return Schema.Boolean;
    case "list":
      return Schema.Array(Schema.String);
    case "map":
      return Schema.Record(Schema.String, Schema.String);
    default:
      return Schema.String;
  }
};

/** What one key takes, from the action field it feeds. */
const keySchema = (object: DeployObject, field: Ir.DeployField): Schema.Top => {
  const meta = (object.createFields.get(field.input) ?? object.updateFields.get(field.input)) as Ir.ObjectField;
  // A link names another entry; a local file is given as its path.
  if (field.link || meta.local) return Schema.String;
  switch (meta.type) {
    case "choice":
      return Schema.Literals(meta.values as [string, ...string[]]);
    case "integer":
      return Schema.Int;
    case "number":
      return Schema.Finite;
    case "boolean":
      return Schema.Boolean;
    case "list":
      return Schema.Array(Schema.String);
    case "records":
      return Schema.Record(
        Schema.String,
        Schema.Struct(
          Object.fromEntries(
            (meta.fields ?? []).map((inner) => [
              inner.key,
              Schema.optionalKey(described(recordKeySchema(inner), inner.description)),
            ]),
          ),
        ),
      );
    case "map": {
      const map = Schema.Record(Schema.String, Schema.String);
      // Secrets can also be a list of names, each read from the env file.
      return field.secret ? Schema.Union([Schema.Array(Schema.String), map]) : map;
    }
    default:
      return Schema.String;
  }
};

const descriptionOf = (object: DeployObject, field: Ir.DeployField) =>
  field.link
    ? `The name of a ${field.link.section} entry`
    : (object.createFields.get(field.input) ?? object.updateFields.get(field.input))?.description;

/**
 * The keys of one entry: dotted keys (`regions.primary`) as nested objects,
 * and keys sharing a `oneOf` (`origin.storage`, `origin.url`) as an object
 * with exactly one of them.
 */
const entryFields = (object: DeployObject, fields: ReadonlyArray<Ir.DeployField>, prefix = "") => {
  const result: Record<string, Schema.Top> = {};
  for (const field of fields) {
    const key = field.key.slice(prefix.length);
    const [head = key, ...rest] = key.split(".");
    if (head in result) continue;
    if (rest.length === 0) {
      result[head] = Schema.optionalKey(described(keySchema(object, field), descriptionOf(object, field)));
      continue;
    }
    const inner = fields.filter((each) => each.key.startsWith(`${prefix}${head}.`));
    result[head] = Schema.optionalKey(
      field.oneOf === `${prefix}${head}`
        ? Schema.Union(
            inner.map((option) =>
              Schema.Struct({
                [option.key.slice(prefix.length + head.length + 1)]: described(
                  keySchema(object, option),
                  descriptionOf(object, option),
                ),
              }),
            ),
          )
        : Schema.Struct(entryFields(object, inner, `${prefix}${head}.`)),
    );
  }
  return result;
};

/**
 * Keys an action field takes its default from (`fromLink`), by section:
 * a `databases` entry's `migrations`, a site's `dir` and `spa`, keys the
 * deploy never sends. Typed as the field is; a path is relative to this file.
 */
const linkKeys = (section: string) => {
  const users = new Map<string, { type: string; local: boolean; commands: Array<string> }>();
  for (const object of ir.objects.filter((each) => (each.section ?? each.deploy?.section) === section)) {
    for (const action of object.actions) {
      for (const field of action.fields) {
        if (!field.fromLink) continue;
        const known = users.get(field.fromLink) ?? { type: field.type, local: false, commands: [] };
        known.local ||= field.local !== undefined;
        known.commands.push(
          `bunny ${[...object.path, action.name].join(" ")} ${field.positional ? `[${field.flag}]` : `--${field.flag}`}`,
        );
        users.set(field.fromLink, known);
      }
    }
  }
  return Object.fromEntries(
    [...users].map(([key, { type, local, commands }]) => [
      key,
      Schema.optionalKey(
        described(
          type === "boolean" ? Schema.Boolean : type === "integer" ? Schema.Int : Schema.String,
          `${local ? "A path relative to this file: the" : "The"} default for ${commands.join(", ")}`,
        ),
      ),
    ]),
  );
};

/** One section's entry in bunny.jsonc, built from its object's deploy block. */
const entrySchema = (object: DeployObject) =>
  Schema.Struct({
    id: Schema.optionalKey(object.object.id.type === "integer" ? Schema.Int : Schema.String),
    name: Schema.optionalKey(Schema.String),
    ...entryFields(object, object.deploy.fields),
    ...linkKeys(object.deploy.section),
  });

/**
 * Sections that only link: an object with a bunny.jsonc section and no
 * deploy block (a site). Their entries hold an id and a name, which
 * `bunny deploy` reads past. An object sharing a deployed section (`scripts
 * env` in `scripts`) takes that section's entries as they are.
 */
const linkOnly = ir.objects.filter(
  (object, index, all) =>
    object.section &&
    !object.deploy &&
    // A section an object deploys takes its deploy entries; one several objects link through is described once.
    !all.some((other) => other.deploy?.section === object.section) &&
    all.findIndex((other) => other.section === object.section) === index,
);
const idTypes = new Map(businessObjects.map((object) => [object.path.join(" "), object.id.type]));
export const LINK_SECTIONS: ReadonlyArray<string> = linkOnly.map((object) => object.section as string);

const sectionFields = Object.fromEntries([
  ...[...deployObjects].map(([section, object]) => [
    section,
    Schema.optionalKey(Schema.Record(Schema.String, entrySchema(object))),
  ]),
  ...linkOnly.map((object) => [
    object.section as string,
    Schema.optionalKey(
      Schema.Record(
        Schema.String,
        Schema.Struct({
          id: Schema.optionalKey(idTypes.get(object.path.join(" ")) === "string" ? Schema.String : Schema.Int),
          name: Schema.optionalKey(Schema.String),
          ...linkKeys(object.section as string),
        }),
      ),
    ),
  ]),
]);

const Environment = Schema.Struct({
  account: Schema.optionalKey(Schema.String),
  /** Env file for this environment. Defaults to `.env.<environment>`. */
  env: Schema.optionalKey(Schema.String),
  ...sectionFields,
});

export const BunnyConfig = Schema.Struct({
  $schema: Schema.optionalKey(Schema.String),
  version: Schema.String,
  name: Schema.String.check(Schema.isPattern(/^[a-z0-9-]+$/)),
  account: Schema.optionalKey(Schema.String),
  /** Env file for secrets and `${VARS}`. Defaults to `.env`. */
  env: Schema.optionalKey(Schema.String),
  ...sectionFields,
  environments: Schema.optionalKey(Schema.Record(Schema.String, Environment)),
});

/** One entry as written in bunny.jsonc. Its keys are checked by the schema above. */
export type EntryConfig = Readonly<Record<string, unknown>> & {
  readonly id?: string | number;
  readonly name?: string;
};

/** Entries by name, in one section. */
export type Entries = Readonly<Record<string, EntryConfig>>;

/**
 * The decoded file. The schema is built at runtime from the IR, so the
 * sections are read with `entriesOf`.
 */
export type BunnyConfig = {
  readonly version: string;
  readonly name: string;
  readonly account?: string;
  readonly env?: string;
  readonly environments?: Readonly<
    Record<string, { readonly account?: string; readonly env?: string } & Readonly<Record<string, unknown>>>
  >;
} & Readonly<Record<string, unknown>>;

/** A section's entries in the file, or in one environment's overrides. */
export const entriesOf = (from: Readonly<Record<string, unknown>> | undefined, section: string) =>
  (from?.[section] ?? undefined) as Entries | undefined;

export class ConfigError extends Schema.TaggedError<ConfigError>()("ConfigError", {
  message: Schema.String,
}) {}

/** One environment's view of the file: top-level entries with the environment's overrides on top. */
export interface ResolvedConfig {
  readonly name: string;
  readonly environment?: string;
  readonly account?: string;
  readonly envFile: string;
  /** Entries by section, every section present. */
  readonly sections: Readonly<Record<string, Entries>>;
}

/**
 * A `version` this CLI doesn't read, said before the schema says something
 * less useful about the shape. An older one is the released CLI's format
 * (`2026-05-11`: one `app` and one `sites` block), which `bunny migrate`
 * moves to this one; a newer one is a newer CLI's.
 */
export const versionProblem = (data: unknown) => {
  const version = typeof data === "object" && data !== null ? (data as { version?: unknown }).version : undefined;
  if (typeof version !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(version) || version === CONFIG_VERSION) {
    return undefined;
  }
  return version < CONFIG_VERSION
    ? `${CONFIG_FILE} is version ${version}, the format the released bunny CLI (v0.25 and earlier) writes. Run \`bunny migrate\` to move it, and the links in .bunny/, to this one (${CONFIG_VERSION}).`
    : `${CONFIG_FILE} is version ${version}, newer than this CLI reads (${CONFIG_VERSION}). Upgrade bunny.`;
};

export const parseConfig = (text: string) =>
  Effect.gen(function* () {
    const errors: ParseError[] = [];
    const data = parse(text, errors, { allowTrailingComma: true });
    if (errors.length > 0) {
      const [first] = errors;
      const line = text.slice(0, first?.offset).split("\n").length;

      return yield* new ConfigError({
        message: `${CONFIG_FILE} line ${line}: ${printParseErrorCode(first?.error ?? 0)}`,
      });
    }

    const problem = versionProblem(data);
    if (problem) return yield* new ConfigError({ message: problem });

    return (yield* Schema.decodeUnknownEffect(BunnyConfig, { onExcessProperty: "error" })(data).pipe(
      Effect.mapError((error) => new ConfigError({ message: `${CONFIG_FILE}: ${error.message}` })),
    )) as BunnyConfig;
  });

export const loadConfig = (path = CONFIG_FILE) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs
      .readFileString(path)
      .pipe(Effect.mapError(() => new ConfigError({ message: `No ${path} here. Create one to use bunny deploy.` })));

    return { text, config: yield* parseConfig(text) };
  });

/**
 * Merge an environment's overrides over the top-level entries. Each named
 * entry merges field by field, except `id`: an environment only ever uses
 * its own ids, so staging can never deploy over production's resources.
 */
export const resolveEnvironment = (config: BunnyConfig, environment?: string) =>
  Effect.gen(function* () {
    const override = environment ? config.environments?.[environment] : undefined;
    if (environment && !override) {
      const known = Object.keys(config.environments ?? {});

      return yield* new ConfigError({
        message: `No environment "${environment}" in ${CONFIG_FILE}${known.length ? `. Known: ${known.join(", ")}` : ""}`,
      });
    }
    const merge = (base?: Entries, over?: Entries) => {
      const result: Record<string, EntryConfig> = {};
      for (const [key, value] of Object.entries(base ?? {})) {
        const { id: _inherited, ...rest } = value;
        result[key] = environment ? rest : value;
      }
      for (const [key, value] of Object.entries(over ?? {})) result[key] = { ...result[key], ...value };

      return result;
    };

    return {
      name: config.name,
      environment,
      account: override?.account ?? config.account,
      envFile: override?.env ?? (environment ? `.env.${environment}` : (config.env ?? ".env")),
      sections: Object.fromEntries(
        SECTIONS.map((section) => [section, merge(entriesOf(config, section), entriesOf(override, section))]),
      ),
    } satisfies ResolvedConfig;
  });

/** Where an entry's id lives in the file, so it can be written back after a create. */
export const idPath = (section: string, key: string, environment?: string) =>
  environment ? ["environments", environment, section, key, "id"] : [section, key, "id"];

/** Write a new id into bunny.jsonc, keeping comments and formatting. */
export const writeId = (configPath: string, path: ReadonlyArray<string>, id: string | number) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs.readFileString(configPath);
    const edits = modify(text, [...path], id, { formattingOptions: { insertSpaces: true, tabSize: 2 } });
    yield* writeFileSafely(configPath, applyEdits(text, edits));
  });

// Linking -------------------------------------------------------------------

/**
 * The ids a project links in one section, by entry name: the top-level
 * entries of bunny.jsonc that have one, with the rest of each entry (a
 * script's `entry` file). No file, no links.
 */
export const linkedIds = (section: string, path = CONFIG_FILE) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    if (!(yield* fs.exists(path).pipe(Effect.orElseSucceed(() => false)))) return [];
    const { config } = yield* loadConfig(path);
    return Object.entries(entriesOf(config, section) ?? {}).flatMap(([key, entry]) =>
      entry.id === undefined ? [] : [{ key, id: entry.id, entry }],
    );
  });

/** A project name bunny.jsonc accepts, from a directory's name. */
export const projectName = (directory: string) =>
  directory
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "project";

/**
 * Link the project to one object: write its id as an entry of `section`,
 * keeping comments and formatting. Without a bunny.jsonc, start one named
 * after the directory.
 */
export const linkEntry = (
  section: string,
  key: string,
  id: string | number,
  path = CONFIG_FILE,
  directory = "project",
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    if (!(yield* fs.exists(path).pipe(Effect.orElseSucceed(() => false)))) {
      const fresh = { version: CONFIG_VERSION, name: projectName(directory) };
      yield* writeFileSafely(path, `${JSON.stringify(fresh, null, 2)}\n`);
    }
    yield* writeId(path, [section, key, "id"], id);
  });

/**
 * Drop the project's links to an object it no longer has (`sites delete`):
 * every top-level entry of `section` whose `id` is `id`, keeping comments
 * and formatting. Answers the keys removed; no file, or no such entry, is
 * nothing to do. Entries an environment overrides are left: they're another
 * deploy's, and say so themselves.
 */
export const unlinkEntry = (section: string, id: string | number, path = CONFIG_FILE) =>
  Effect.gen(function* () {
    const linked = (yield* linkedIds(section, path)).filter((each) => String(each.id) === String(id));
    if (linked.length === 0) return [];
    const fs = yield* FileSystem.FileSystem;
    let text = yield* fs.readFileString(path);
    for (const { key } of linked) {
      text = applyEdits(
        text,
        modify(text, [section, key], undefined, { formattingOptions: { insertSpaces: true, tabSize: 2 } }),
      );
    }
    yield* writeFileSafely(path, text);
    return linked.map((each) => each.key);
  });
