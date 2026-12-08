import { relative, resolve } from "node:path";
import {
  decodeScriptsConfig,
  type ScriptsConfig,
  type ScriptsConfigIssue,
} from "@bunny.net/config";
import {
  PROJECT_CONFIG_FILE,
  ProjectConfig,
  type ProjectConfigFile,
  ProjectFileUnavailable,
} from "@bunny.net/effect-kit";
import {
  type ConfiguredName,
  type ConfiguredNameRefusal,
  CREATABLE_KINDS,
  configuredNameFrom,
  isInvisible,
  type MainFile,
  type MainFileRefusal,
  mainFileFrom,
  type ScriptsConfiguration,
  scriptIdFrom,
} from "@bunny.net/scripting";
import { Data, Effect, Either, Option } from "effect";
import { ScriptsConfigNotAFile } from "./config-flag.ts";

/** The project's `bunny.jsonc` cannot be used. Nothing was sent. */
export class ScriptsConfigInvalid extends Data.TaggedError(
  "ScriptsConfigInvalid",
)<{
  /** The file, as the person would name it from where they are. */
  readonly path: string;
  /** `file` when the file itself cannot be read, so whether it holds a `scripts` section is not known; `section` when the section is wrong. */
  readonly of: "file" | "section";
  /** One line per issue: where, and what was expected. Built here, never from the file's own text. */
  readonly issues: ReadonlyArray<string>;
}> {}

/** A project's `scripts` section, in the model's values, with what the command knows of the file it came from. */
export interface ScriptsProjectFile extends ScriptsConfiguration {
  /** The file, relative to the working directory: what a document names, as it is. */
  readonly path: string;
  /** The file as every sentence names it: for a run given its file, `path` through `printablePath`, so a character that is not seen or that changes how a line reads is written as its code point; `path` as it is otherwise, since a file the search found is `..` segments and `bunny.jsonc`. Worked out once, here, so that no sentence has to remember it. */
  readonly shown: string;
  /** The working directory: where the search for the file started, and what a path is printed relative to. */
  readonly from: string;
  /** Whether the file is in the working directory itself. */
  readonly here: boolean;
  /** The directory `main` is relative to: where the file's name was found. */
  readonly directory: string;
  /** The file as the service handed it out: what a recording of a new script's id is made on. */
  readonly file: ProjectConfigFile;
  /** `scripts.assets` as the file has it, decoded and nothing more: only `deploy` reads it, and makes the storage context's values from it. */
  readonly assets: Option.Option<NonNullable<ScriptsConfig["assets"]>>;
  /** `scripts.pullZones` as the file has it, in its order; empty when the key is absent. Decoded and nothing more: only `deploy` reads it. */
  readonly pullZones: NonNullable<ScriptsConfig["pullZones"]>;
}

/** How much of a key's name is printed. */
const KEY_LENGTH = 60;

/**
 * A key's name as it may be printed: it is the file's own text, and the file
 * may come from a cloned repository. Quoted, cut short, and with every
 * character that is not seen or that changes how a line reads written as
 * its code point.
 */
export const printableKey = (key: string): string => {
  const characters = [...key];
  return escapedText(
    characters.length > KEY_LENGTH
      ? `${characters.slice(0, KEY_LENGTH).join("")}…`
      : key,
  );
};

/** Text quoted, with every character that is not seen or that changes how a line reads written as its code point. */
const escapedText = (text: string): string =>
  // JSON's own escapes cover the quote, the backslash and everything below a space; the rest of what is not seen is written out here.
  [...JSON.stringify(text)]
    .map((character) =>
      isInvisible(character)
        ? `\\u{${(character.codePointAt(0) ?? 0).toString(16)}}`
        : character,
    )
    .join("");

/**
 * A path found in a project a template made, as it may be printed: the
 * names of its directories are the template's. As it is when every
 * character of it is seen; otherwise quoted and escaped as a key's name
 * is, and never cut, so that it still names the file.
 */
export const printablePath = (path: string): string =>
  [...path].some(isInvisible) ? escapedText(path) : path;

/** Why a `main` is refused, as a sentence. `file` is the configuration file as a sentence names it: `bunny.jsonc`, wherever it was found, unless the run was given a file. */
export const mainRefused = (file: string): Record<MainFileRefusal, string> => ({
  empty: "expected a path, as text",
  "invisible-character":
    "a path may not hold an invisible or control character",
  backslash: 'write "/" between directories, not "\\"',
  absolute: `the path is relative to ${file}; it may not start with /`,
  drive: `the path is relative to ${file}; it may not name a drive`,
  parent: 'the file must be inside the project; ".." is not allowed',
  directory: "expected a file, not a directory",
  "trailing-dot-or-space": "a name may not end with a dot or a space",
});

/** Why a `name` is refused, as a sentence. The schema refuses an empty one first, in its own words; the arm is here so that the two cannot come to disagree in silence. */
export const nameRefused = (
  reason: ConfiguredNameRefusal,
  name: string,
): string =>
  reason === "empty"
    ? "expected a non-empty string"
    : `holds a character that is not shown (${printableKey(name)})`;

const quoted = (values: ReadonlyArray<string>): string =>
  values.map((value) => JSON.stringify(value)).join(" or ");

/** One issue as a line. Every word of it is written here or comes from the schema, a key's name aside, which is printed through `printableKey`. */
export const issueLine = (issue: ScriptsConfigIssue): string => {
  switch (issue.code) {
    case "syntax":
      return `line ${issue.line}, column ${issue.column}: not valid JSONC`;
    case "too-deep":
      return "the file is nested too deeply to read";
    case "root-not-object":
      return "the file must hold an object";
    case "duplicate-key":
      return issue.key === undefined
        ? `${issue.path}: written more than once`
        : `${issue.path}: key ${printableKey(issue.key)} is written more than once`;
    case "version-missing":
      return "version: required beside a scripts section";
    case "version-unknown":
      return `version: expected ${quoted(issue.known)}`;
    case "unknown-key":
      return `${issue.path}: unknown key ${printableKey(issue.key)}`;
    case "invalid":
      return `${issue.path}: expected ${issue.expected}`;
  }
};

/** Where `main` is on this machine. The one place the configuration's directory and the path meet. */
export const mainPath = (file: ScriptsProjectFile, main: MainFile): string =>
  resolve(file.directory, main);

/**
 * A decoded section in the model's own values. The model's constructors
 * have the last word: what they refuse is an issue, worded as the codec's
 * are. For `id` the schema and the model agree today on what a script id
 * is; the branch is here so that they cannot come to disagree in silence.
 * The same for `type`: the schema lists the kinds a script is created
 * with, the model owns that list, and a test holds the two together.
 * `file` names the configuration file in the sentence of a refused `main`.
 */
export const scriptsProjectFrom = (
  section: ScriptsConfig,
  file: string = PROJECT_CONFIG_FILE,
): Either.Either<ScriptsConfiguration, ReadonlyArray<string>> => {
  const issues: string[] = [];
  const id =
    section.id === undefined ? Option.none() : scriptIdFrom(section.id);
  if (section.id !== undefined && Option.isNone(id)) {
    issues.push("scripts.id: expected a positive whole number");
  }
  const main =
    section.main === undefined
      ? Option.none<MainFile>()
      : Either.match(mainFileFrom(section.main), {
          onRight: Option.some,
          onLeft: (reason) => {
            issues.push(`scripts.main: ${mainRefused(file)[reason]}`);
            return Option.none<MainFile>();
          },
        });
  const name =
    section.name === undefined
      ? Option.none<ConfiguredName>()
      : Either.match(configuredNameFrom(section.name), {
          onRight: Option.some,
          onLeft: (reason) => {
            issues.push(
              `scripts.name: ${nameRefused(reason, section.name ?? "")}`,
            );
            return Option.none<ConfiguredName>();
          },
        });
  const kind = Option.fromNullable(
    CREATABLE_KINDS.find((creatable) => creatable === section.type),
  );
  if (section.type !== undefined && Option.isNone(kind)) {
    issues.push(`scripts.type: expected ${quoted(CREATABLE_KINDS)}`);
  }
  return issues.length > 0
    ? Either.left(issues)
    : Either.right({ id, name, kind, main });
};

/** A `scripts` section as a text holds it: decoded, and in the model's values. */
export interface ScriptsSectionRead {
  /** The section as the codec decoded it: what the model has no value for is read from here (`assets`, `pullZones`). */
  readonly decoded: ScriptsConfig;
  readonly project: ScriptsConfiguration;
}

/**
 * The `scripts` section of a `bunny.jsonc`'s text: none when the text has
 * none, and the family's failure, worded once, when the text cannot be
 * read as a configuration or its section does not decode. `path` is the
 * file as the person reads it, and goes into the failure as it is. `file`
 * is how the sentence of a refused `main` names it.
 */
export const scriptsSectionIn = (
  text: string,
  path: string,
  file: string = PROJECT_CONFIG_FILE,
): Either.Either<Option.Option<ScriptsSectionRead>, ScriptsConfigInvalid> => {
  const decoded = decodeScriptsConfig(text);
  switch (decoded.kind) {
    case "none":
      return Either.right(Option.none());
    case "invalid":
      return Either.left(
        new ScriptsConfigInvalid({
          path,
          of: decoded.of,
          issues: decoded.issues.map(issueLine),
        }),
      );
    case "config":
      return Either.match(scriptsProjectFrom(decoded.value, file), {
        onLeft: (issues) =>
          Either.left(
            new ScriptsConfigInvalid({ path, of: "section", issues }),
          ),
        onRight: (project) =>
          Either.right(Option.some({ decoded: decoded.value, project })),
      });
  }
};

/**
 * The project's `scripts` section, or none when the nearest `bunny.jsonc`
 * has none or there is no `bunny.jsonc`. When the run was given a file
 * (`--config`), that file alone: a missing one or a directory is
 * `ScriptsConfigNotAFile`, never none.
 *
 * A file that is there and is broken or unreadable fails
 * here whether or not it has a section: that cannot be known.
 *
 * For a run given its file, the `path` of the `ProjectFileUnavailable` this
 * answers is the display form (`printablePath`'s), for a sentence, and never
 * a path to open; so is the answer's `shown`, beside the true `path`.
 */
export const readScriptsProject: Effect.Effect<
  Option.Option<ScriptsProjectFile>,
  ProjectFileUnavailable | ScriptsConfigInvalid | ScriptsConfigNotAFile,
  ProjectConfig
> = Effect.gen(function* () {
  const config = yield* ProjectConfig;
  const from = yield* config.directory();
  const { given } = yield* config.runFile();
  // A path a sentence names, for a run given its file: escaped where it holds a character that is not seen. The answer's `path` keeps the true path, for the documents, and its `shown` is this.
  const shown = (path: string) => (given ? printablePath(path) : path);
  const found = yield* config.read().pipe(
    // A failure is worded from its own fields, so the path the person reads is put in it here.
    Effect.catchTags({
      ProjectConfigNotAFile: (failure) =>
        Effect.fail(
          new ScriptsConfigNotAFile({
            path: relative(from, failure.path),
            found: failure.found,
          }),
        ),
      ProjectFileUnavailable: (failure) =>
        Effect.fail(
          new ProjectFileUnavailable({
            path: shown(relative(from, failure.path)),
            operation: failure.operation,
            code: failure.code,
          }),
        ),
    }),
  );
  if (Option.isNone(found)) return Option.none();
  const path = relative(from, found.value.path);
  const section = scriptsSectionIn(
    found.value.text,
    shown(path),
    given ? printablePath(path) : PROJECT_CONFIG_FILE,
  );
  if (Either.isLeft(section)) return yield* Effect.fail(section.left);
  if (Option.isNone(section.right)) return Option.none();
  const { decoded, project } = section.right.value;
  // Where the file is: the kit's answer, the same one the link beside the file is looked for in.
  const directory = yield* config.directoryOf(found.value);
  return Option.some({
    ...project,
    path,
    shown: shown(path),
    from,
    here: directory === from,
    directory,
    file: found.value,
    assets: Option.fromNullable(decoded.assets),
    pullZones: decoded.pullZones ?? [],
  });
});

/** How many issues are listed. A file can hold any number of wrong keys, and the list is for a person. */
const LISTED = 20;

const count = (issues: ReadonlyArray<string>): string =>
  issues.length === 1 ? "1 issue" : `${issues.length} issues`;

const listed = (issues: ReadonlyArray<string>): string =>
  [
    ...issues.slice(0, LISTED).map((issue) => `- ${issue}`),
    ...(issues.length > LISTED ? [`- and ${issues.length - LISTED} more`] : []),
  ].join("\n");

/** How the configuration's own failures read, for the table of a command that reads it. */
export const scriptsConfigErrors = {
  ScriptsConfigInvalid: (failure: ScriptsConfigInvalid) => ({
    message:
      failure.of === "file"
        ? `${failure.path} cannot be used (${count(failure.issues)}).`
        : `${failure.path} is not a valid scripts configuration (${count(failure.issues)}).`,
    hint: listed(failure.issues),
  }),
};
