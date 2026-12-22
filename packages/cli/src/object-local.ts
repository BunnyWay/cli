/**
 * What a business object's action needs from this machine, kept apart from
 * the stages in objects.ts. All of it is declared in the IR; none of it is
 * about any one object:
 *
 * - `local` fields: a path the CLI reads before decoding, into the
 *   `{ path, bytes }` list the action takes, or for a directory, that list
 *   and the directory (`sites deploy ./dist`). A `ranges` file is only
 *   stat'ed: `{ path, name, size }`, read later through `LocalFile`.
 * - `positional` fields: an argument instead of a flag. An action with one
 *   takes its id as a flag (`--site`), as `git` takes `-C`.
 * - `writes`: files in the result the CLI writes here, through the safe
 *   writer (`storage files download`), then leaves out of what it prints.
 * - The object's bunny.jsonc section (`sites`, `storage`): an action that
 *   says `link` writes an entry there from its result (in the project
 *   directory its `linkIn` names, else here), and an action left without an
 *   id takes the entry's, before any picker. Like `git remote`. A `local`
 *   field left out takes the path the same entry gives the deploy key that
 *   fills it: `bunny scripts deploy` uploads the linked script's `entry`.
 */
import { CommandInputError, describeLookup, lookupBrand } from "@bunny.net/catalogue";
import {
  CONFIG_FILE,
  LEGACY_LINKS,
  linkEntry,
  linkedIds,
  listDirectory,
  unlinkEntry,
  writeFileSafely,
} from "@bunny.net/config";
import {
  type Action,
  type BusinessObject,
  type Choice,
  companionsOf,
  deployObjects,
  type Field,
  linkedSections,
} from "@bunny.net/domain";
import { Console, Effect, FileSystem, Option, Path } from "effect";
import { Argument, Flag, Prompt, TerminalCapabilities } from "effect/cli";
import { linkedEntries, linkedIn } from "./names.ts";
import { say } from "./output.ts";

/** Whether a path in this folder is, once links are followed, somewhere else. */
const leavesFolder = (given: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const outside = (from: string, to: string) => {
      const relative = path.relative(from, to);
      return relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
    };
    const here = path.resolve(".");
    if (outside(here, path.resolve(given))) return false;
    return outside(yield* fs.realPath(here), yield* fs.realPath(given));
  }).pipe(Effect.orElseSucceed(() => true));

/**
 * A `local` field's path, read: one file (`LocalFiles`); or for a directory,
 * every file under it listed with its size, paths relative to it and `/`
 * (`LocalDirectory`), not read; or for `ranges`, the file stat'ed only.
 */
export const readLocal = (field: Field, given: string, mayBeMade = false) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const missing = (what: string) => new CommandInputError({ message: `--${field.flag}: ${given} ${what}` });
    // A directory the action may make itself (a build's output) needn't exist yet: it's read as empty.
    if (mayBeMade && field.local === "directory" && !(yield* fs.exists(given).pipe(Effect.orElseSucceed(() => true)))) {
      return { path: given, files: [] };
    }
    const info = yield* fs.stat(given).pipe(Effect.mapError(() => missing("doesn't exist")));
    if (field.local === "ranges") {
      // Not read: the action reads it a range at a time through `LocalFile`, so a large video stays on disk.
      if (info.type !== "File") return yield* missing("isn't a file");
      return { path: given, name: path.basename(given), size: Number(info.size) };
    }
    if (field.local === "file") {
      if (info.type !== "File") return yield* missing("isn't a file");
      return [{ path: path.basename(given), bytes: yield* fs.readFile(given) }];
    }
    if (info.type !== "Directory") return yield* missing("isn't a directory");
    if (yield* leavesFolder(given)) {
      return yield* missing("is a symbolic link out of this folder: give the directory it points at instead");
    }
    // Listed, not read: an upload reads each file when its turn comes (`LocalFile`), so a build stays on disk.
    // The directory as given travels with its files: the local ports work there (the git repository it's in).
    return yield* listDirectory(given).pipe(Effect.mapError((reason) => missing(reason)));
  });

/** Read every `local` field of the answers in place of its path. */
export const readLocalFields = (action: Action, answers: Readonly<Record<string, unknown>>) =>
  Effect.gen(function* () {
    const read: Record<string, unknown> = { ...answers };
    for (const field of action.fields) {
      if (field.local && typeof answers[field.key] === "string") {
        // An action that runs programs may write the directory first (`sites deploy --build`): it reads it again.
        read[field.key] = yield* readLocal(field, answers[field.key] as string, action.needs.includes("process"));
      }
    }
    return read;
  });

// Files the action hands back to write ------------------------------------

interface Written {
  readonly path: string;
  readonly bytes: Uint8Array;
}

const written = (result: unknown, path: string): ReadonlyArray<Written> => {
  const value = path
    .split(".")
    .reduce<unknown>(
      (value, key) =>
        value !== null && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined,
      result,
    );
  return Array.isArray(value)
    ? value.filter((file): file is Written => typeof file?.path === "string" && file.bytes instanceof Uint8Array)
    : [];
};

/** Write each file at the action's `writes` path: atomically, never through a symlink out of its folder. */
export const writeLocalFiles = (action: Action, result: unknown) =>
  Effect.forEach(
    action.writes ? written(result, action.writes) : [],
    (file) =>
      writeFileSafely(file.path, file.bytes, { makeDirectories: true }).pipe(
        Effect.mapError(
          (error) =>
            new CommandInputError({
              message: error._tag === "UnsafeWrite" ? error.message : `Couldn't write ${file.path}: ${error.message}`,
            }),
        ),
      ),
    { discard: true },
  );

/** The printed document, without the bytes it wrote: `{ path, remote, size }` says what happened. */
export const withoutWritten = (action: Action, document: unknown): unknown => {
  if (!action.writes) return document;
  const [head, ...rest] = action.writes.split(".");
  const strip = (value: unknown, keys: ReadonlyArray<string>): unknown => {
    if (value === null || typeof value !== "object") return value;
    if (keys.length === 0) {
      return Array.isArray(value)
        ? value.map((file) => {
            if (file === null || typeof file !== "object") return file;
            const { bytes: _, ...rest } = file as Record<string, unknown>;
            return rest;
          })
        : value;
    }
    const [key, ...deeper] = keys as [string, ...Array<string>];
    return { ...(value as Record<string, unknown>), [key]: strip((value as Record<string, unknown>)[key], deeper) };
  };

  return strip(document, [head as string, ...rest]);
};

/** The printed document: without the bytes it wrote, what only goes to .env (`unprinted`), or its own rendering (`textBy`). */
export const printable = (action: Action, document: unknown): unknown => {
  const drop = (value: unknown, keys: ReadonlyArray<string>): unknown => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
    const [key, ...deeper] = keys as [string, ...Array<string>];
    const { [key]: inner, ...others } = value as Record<string, unknown>;
    return deeper.length === 0 ? others : { ...others, [key]: drop(inner, deeper) };
  };
  return [...(action.unprinted ?? []), ...(action.textBy && action.text ? [action.text] : [])].reduce(
    (current, path) => drop(current, path.split(".")),
    withoutWritten(action, document),
  );
};

// Links through bunny.jsonc ------------------------------------------------

type Id = number | string;

/**
 * The bunny.jsonc sections an object's id can come from: its own, or, for an
 * object without one (a settings group, `storage files`), every section
 * linking its id's brand (`pullzones caching status` takes the project's pull zone).
 */
export const idSections = (object: BusinessObject): ReadonlyArray<string> =>
  object.section ? [object.section] : linkedSections(object.id.brand);

/** The ids this project links for the object, by entry name (`section.key` when it reads another's section). */
const links = (object: BusinessObject) =>
  object.section ? linkedEntries(object.section) : linkedIn(idSections(object));

/**
 * With nothing linked in bunny.jsonc: a line saying so when the released
 * CLI's link for these sections (`.bunny/site.json`) is here instead, since
 * this CLI never reads it.
 */
const legacyHint = (object: BusinessObject) =>
  Effect.gen(function* () {
    const sections = idSections(object);
    const files = Object.entries(LEGACY_LINKS).flatMap(([file, section]) =>
      section && sections.includes(section) ? [`.bunny/${file}`] : [],
    );
    const fs = yield* FileSystem.FileSystem;
    for (const file of files) {
      if (yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false))) {
        return `${file} is the released bunny CLI's link, which this one doesn't read: \`bunny migrate\` moves it into ${CONFIG_FILE}`;
      }
    }
    return undefined;
  });

/** A dotted path into a document: `pullZones.0.url`. */
export const at = (document: unknown, path: string) =>
  path
    .split(".")
    .reduce<unknown>(
      (value, key) =>
        value !== null && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined,
      document,
    );

/** The bunny.jsonc entry an id came from. */
export interface Link {
  readonly key: string;
  readonly entry: Readonly<Record<string, unknown>>;
}

/** The project directory a link goes in: the one the result's `linkIn` field names, else the working directory. */
const projectOf = (action: Action, document: unknown) => {
  const named = action.linkIn ? at(document, action.linkIn) : undefined;
  return typeof named === "string" && named !== "" ? named : undefined;
};

/** Link the project to the action's result: `--link` (the default) does, `--no-link` doesn't. */
export const writeLink = (object: BusinessObject, action: Action, document: unknown, flag: Option.Option<boolean>) =>
  Effect.gen(function* () {
    if (!object.section || Option.contains(flag, false)) return;
    const id = at(document, "id");
    if (typeof id !== "number" && typeof id !== "string") return;
    const name = at(document, "name");
    const key = typeof name === "string" && name ? name : String(id);
    const path = yield* Path.Path;
    const project = projectOf(action, document);
    const file = project ? path.join(project, CONFIG_FILE) : CONFIG_FILE;
    yield* linkEntry(object.section, key, id, file, path.basename(path.resolve(project ?? ".")));
    yield* say(
      `Linked ${project ?? "this project"} to ${object.singular} ${String(id)} (${file}: ${object.section}.${key})`,
    );
  });

/** What `writeLink` would do, for `--dry-run`: nothing is written. `document` is the planned result, if any. */
export const plannedLink = (
  object: BusinessObject,
  action: Action,
  flag: Option.Option<boolean>,
  document?: unknown,
) => {
  if (!action.link || !object.section || Option.contains(flag, false)) return [];
  const id = at(document, "id");
  if (document !== undefined && typeof id !== "number" && typeof id !== "string") return [];
  const project = projectOf(action, document);
  return [`would link it in ${project ? `${project}/${CONFIG_FILE}` : CONFIG_FILE} (${object.section})`];
};

/** Drop the project's links to what the action removed (`unlink`): every entry in the section holding its id. */
export const removeLink = (object: BusinessObject, action: Action, id: unknown) =>
  Effect.gen(function* () {
    if (!action.unlink || !object.section || (typeof id !== "number" && typeof id !== "string")) return;
    const keys = yield* unlinkEntry(object.section, id);
    for (const key of keys)
      yield* say(`Unlinked ${object.singular} ${String(id)} (${CONFIG_FILE}: ${object.section}.${key})`);
  });

/** What `removeLink` would do, for `--dry-run`. */
export const plannedUnlink = (object: BusinessObject, action: Action, id: unknown) =>
  Effect.gen(function* () {
    if (!action.unlink || !object.section || (typeof id !== "number" && typeof id !== "string")) return [];
    const section = object.section;
    const linked = (yield* linkedIds(section).pipe(Effect.orElseSucceed(() => []))).filter(
      (each) => String(each.id) === String(id),
    );
    return linked.map((each) => `would unlink it from ${CONFIG_FILE} (${section}.${each.key})`);
  });

/**
 * Fields the action left out, from the linked entry: a `local` field, the
 * path its deploy key gives (`entry` fills a script's `code`); a `records`
 * field, its deploy key's entries (an app's `containers`, for `apps
 * deploy`); a `fromLink` field, its own key (a database's `migrations`, a site's
 * `dir`);
 * a key beside a local directory's, as deploy sends it with the directory (a
 * script's `assets.binding` beside `assets.directory`). Paths are as
 * bunny.jsonc gives them.
 */
export const fromLink = (
  object: BusinessObject,
  action: Action,
  link: Link | undefined,
  answers: Readonly<Record<string, unknown>>,
) =>
  Effect.gen(function* () {
    const filled: Record<string, unknown> = { ...answers };
    const deploy = object.section ? deployObjects.get(object.section)?.deploy : undefined;
    if (!link) return filled;
    const directories = (deploy?.fields ?? []).filter((each) =>
      action.fields.some((field) => field.key === each.input && field.local === "directory"),
    );
    const along = new Set(
      directories.flatMap((each) => companionsOf(deploy?.fields ?? [], each)).map((each) => each.input),
    );
    for (const field of action.fields) {
      const records = field.type === "records";
      if (!(field.local || field.fromLink || records || along.has(field.key)) || filled[field.key] !== undefined) {
        continue;
      }
      const key = field.fromLink ?? deploy?.fields.find((each) => each.input === field.key)?.key;
      const value = key ? at(link.entry, key) : undefined;
      // Records (an app's containers) are the deploy key's entries, as bunny.jsonc has them.
      if (records) {
        if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
        filled[field.key] = value;
        yield* say(`Using ${Object.keys(value).join(", ")} (${CONFIG_FILE}: ${object.section}.${link.key}.${key})`);
        continue;
      }
      // A fromLink key is typed as its field is (a site's `spa`, `keep`); anything else the link fills is a path.
      const fits =
        field.fromLink && field.type === "boolean"
          ? typeof value === "boolean"
          : field.fromLink && field.type === "integer"
            ? Number.isInteger(value)
            : typeof value === "string" && value !== "";
      if (!fits) continue;
      filled[field.key] = value;
      yield* say(`Using ${value} (${CONFIG_FILE}: ${object.section}.${link.key}.${key})`);
    }
    return filled;
  });

/**
 * For an action without an id whose fields default from the link (`db
 * migrations create`'s directory): the entry, when the section links one.
 */
export const soleLink = (object: BusinessObject, action: Action) =>
  Effect.gen(function* () {
    if (!object.section || !action.fields.some((field) => field.fromLink)) return undefined;
    const linked = yield* linkedEntries(object.section);
    const [only] = linked;
    return linked.length === 1 && only ? ({ key: only.key, entry: only.entry } satisfies Link) : undefined;
  });

export const linkFlag = (object: BusinessObject) =>
  Flag.Boolean("link").pipe(
    Flag.withDescription(
      `Link this project to the new ${object.singular} in ${CONFIG_FILE}'s ${object.section} (--no-link to skip)`,
    ),
    Flag.optional,
  );

// The id, when it can come from elsewhere ------------------------------------------

/** Whether the id needs the handling here: bunny.jsonc can link one (`idSections`), or the action has a positional field. */
export const idIsLocal = (object: BusinessObject, action: Action) =>
  idSections(object).length > 0 || action.fields.some((field) => field.positional);

/** The id as an optional argument, or as a flag when a positional field has the argument. */
export const idInput = (object: BusinessObject, action: Action) => {
  const sections = idSections(object);
  const description = `${describeLookup(object.id.brand) ?? `The ${object.singular}'s id`}${sections.length > 0 ? ` (default: the one ${CONFIG_FILE} links in ${sections.join(" or ")})` : ""}`;
  // An id that takes a name is text: the name is looked up before decoding.
  const text = object.id.type === "string" || lookupBrand(object.id.brand) !== undefined;
  if (action.fields.some((field) => field.positional)) {
    const flag = (text ? Flag.String(object.id.name) : Flag.Int(object.id.name)) as Flag.Flag<Id>;
    return flag.pipe(Flag.withDescription(description), Flag.optional);
  }
  const argument = (text ? Argument.String(object.id.name) : Argument.Int(object.id.name)) as Argument.Argument<Id>;
  return argument.pipe(Argument.withDescription(description), Argument.optional);
};

/** How else the id can be given: ` or name`, or ` or its storage zone's Name` when the id is another thing's (a site's). */
const byName = (object: BusinessObject) => {
  const lookup = lookupBrand(object.id.brand)?.lookup;
  if (!lookup) return "";
  return lookup.noun.toLowerCase() === object.singular.toLowerCase()
    ? " or name"
    : ` or its ${lookup.noun}'s ${lookup.name}`;
};

/** When the ids can't be listed: say so, and ask for one typed. */
export const typedId = (object: BusinessObject) =>
  Effect.as(
    Console.error(`Couldn't list them, so type the ${object.singular}'s id.`),
    object.id.type === "string"
      ? (Prompt.String({ message: `${object.singular} id` }) as Prompt.Prompt<Id>)
      : (Prompt.Int({ message: `${object.singular} id` }) as Prompt.Prompt<Id>),
  );

const pick = (object: BusinessObject, choices: ReadonlyArray<{ readonly title: string; readonly value: Id }>) =>
  Prompt.run(Prompt.Select<Id>({ message: `Which ${object.singular}?`, choices: [...choices] }));

/**
 * The id: given, else the one bunny.jsonc links (asking which when it links
 * several), else picked in a terminal, else a clear failure. `live` runs a
 * choices effect with the run's credentials; `make`, when given, makes one,
 * offered first in the picker (and done at once when there are none). An id
 * from the object's own section comes with its entry.
 */
export const resolveId = <R, E = never, S = never>(
  object: BusinessObject,
  given: Option.Option<Id>,
  live: (
    effect: Effect.Effect<ReadonlyArray<Choice>, unknown, never>,
  ) => Effect.Effect<ReadonlyArray<Choice>, unknown, R>,
  make?: Effect.Effect<Id, E, S>,
) =>
  Effect.gen(function* () {
    const id = yield* resolveIdOnly(object, given, live, make);
    if (Option.isSome(given) || !object.section) return { id };
    const own = yield* linkedEntries(object.section);
    const linked = own.find((each) => each.id === id);
    return linked ? { id, link: { key: linked.key, entry: linked.entry } satisfies Link } : { id };
  });

const resolveIdOnly = <R, E, S>(
  object: BusinessObject,
  given: Option.Option<Id>,
  live: (
    effect: Effect.Effect<ReadonlyArray<Choice>, unknown, never>,
  ) => Effect.Effect<ReadonlyArray<Choice>, unknown, R>,
  make: Effect.Effect<Id, E, S> | undefined,
) =>
  Effect.gen(function* () {
    if (Option.isSome(given)) return given.value;
    const canPrompt = (yield* TerminalCapabilities.TerminalCapabilities).canPrompt;
    const linked = yield* links(object);
    if (linked.length === 1) return (linked[0] as { readonly id: Id }).id;
    if (linked.length > 1) {
      if (canPrompt)
        return yield* pick(
          object,
          linked.map((link) => ({ title: `${link.key} (${link.id})`, value: link.id })),
        );
      return yield* new CommandInputError({
        message: `${CONFIG_FILE} links ${linked.length} in ${idSections(object).join(", ")} (${linked.map((link) => link.key).join(", ")}). Pass the ${object.singular}'s id`,
      });
    }
    const legacy = yield* legacyHint(object);
    if (legacy && canPrompt) yield* say(legacy);
    if (canPrompt && object.choose) {
      const listed = yield* Effect.option(live(object.choose as Effect.Effect<ReadonlyArray<Choice>, unknown, never>));
      const choices = Option.getOrElse(listed, (): ReadonlyArray<Choice> => []);
      if (make && Option.isSome(listed)) {
        const made = { title: `A new ${object.singular}`, value: "" };
        const picked = choices.length === 0 ? "" : yield* pick(object, [made, ...choices]);
        return picked === "" ? yield* make : picked;
      }
      if (choices.length > 0) return yield* pick(object, choices);
      return yield* Prompt.run(yield* typedId(object));
    }

    return yield* new CommandInputError({
      message: `Which ${object.singular}? Pass its id${byName(object)}${idSections(object).length > 0 ? `, or link one in ${CONFIG_FILE} (${idSections(object).join(", ")})` : ""}${legacy ? `. ${legacy}` : ""}`,
    });
  });

/**
 * A positional field's argument. Optional here: whether it's required is the
 * action's input Schema's call. A list takes every word left, including
 * those after `--` (`bunny apps console -- ls -la`).
 */
export const fieldArgument = (field: Field) =>
  field.type === "list"
    ? Argument.String(field.flag).pipe(
        Argument.withDescription(field.description),
        Argument.variadic(),
        Argument.map((words) => (words.length > 0 ? Option.some(words) : Option.none())),
      )
    : Argument.String(field.flag).pipe(Argument.withDescription(field.description), Argument.optional);
