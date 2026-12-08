/**
 * How a project's `bunny.jsonc` and its link file are judged and worded,
 * shared by `create` and `init`: the text as the creation's rule takes it,
 * the edit and decoder a new script is recorded with, the reader, strip and
 * edit `init`'s step 7 records its project with, and the codes and
 * sentences of a file or a link that cannot be used.
 */
import {
  decodeScriptsConfig,
  type TemplateRecords as FileRecords,
  KNOWN_VERSIONS,
  scriptsRootOf,
  templateRecordsOf,
  withCreatedScript,
  withoutTemplateRecords,
} from "@bunny.net/config";
import { PROJECT_CONFIG_FILE } from "@bunny.net/effect-kit";
import {
  type CreationRecordHow,
  type LinkRefusal,
  type ProjectRecordHow,
  scriptIdFrom,
  type TemplateRecords,
  type TemplateRecordsBlock,
  type TextJudged,
} from "@bunny.net/scripting";
import { Either, Option } from "effect";
import { SCHEMA_REF } from "@/core/bunny-config.ts";
import {
  issueLine,
  ScriptsConfigInvalid,
  scriptsSectionIn,
} from "./project-config.ts";
import { linkRefusalText } from "./project-script.ts";

/** Why a project's `bunny.jsonc` cannot be used, as `create` (the working directory's) or `init` (the new project's) found it. */
export type ConfigUnusable =
  /** The system refused the read, with its code. */
  | { readonly kind: "unreadable"; readonly code: string }
  /** No JSON value: empty, or only white space and comments. */
  | { readonly kind: "blank" }
  /** Not a JSONC object, or a section that does not decode: the family's own failure, worded once. */
  | { readonly kind: "invalid"; readonly failure: ScriptsConfigInvalid };

/** How a new script is written into a `bunny.jsonc` and read back from one: the config package's edit and its decoder, in the model's terms. `init`'s step 9 records with it too. */
export const CREATION_RECORD: CreationRecordHow = {
  edit: (text, written) =>
    Option.fromNullable(
      withCreatedScript(Option.getOrUndefined(text), {
        schema: SCHEMA_REF,
        id: written.id,
        ...Option.match(written.name, {
          onNone: () => ({}),
          onSome: (name) => ({ name }),
        }),
        ...Option.match(written.type, {
          onNone: () => ({}),
          onSome: (type) => ({ type }),
        }),
        ...Option.match(written.zone, {
          onNone: () => ({}),
          onSome: (zone) => ({
            zone: Option.match(zone.name, {
              onNone: () => ({ id: zone.id }),
              onSome: (name) => ({ id: zone.id, name }),
            }),
          }),
        }),
      }),
    ),
  keysIn: (text) => {
    const decoded = decodeScriptsConfig(text);
    if (decoded.kind !== "config") return Option.none();
    const { id, name, type, pullZones } = decoded.value;
    return Option.some({
      id: id === undefined ? Option.none() : scriptIdFrom(id),
      name: name !== undefined,
      type: type !== undefined,
      zones: (pullZones ?? []).length,
    });
  },
};

/** A project's `bunny.jsonc` as the rule takes it, from its text as it was read: the run's file for `create` and `link`, a new project's for `init`. `path` is the file as the person reads it; `file` is how the sentence of a refused `main` names it (`bunny.jsonc`, unless the run was given a file). */
export const textHere = (
  text: string,
  path: string,
  file: string = PROJECT_CONFIG_FILE,
): TextJudged<ConfigUnusable> => {
  const root = scriptsRootOf(text);
  switch (root.kind) {
    case "blank":
      return { kind: "unusable", why: { kind: "blank" } };
    case "invalid":
      return {
        kind: "unusable",
        why: {
          kind: "invalid",
          // The decoder reads the root as this reader does, so the failure is its own. The issue is worded here where the two differ: a `version` nested too deep to walk, in a file with no section, which the decoder does not judge.
          failure: Either.match(scriptsSectionIn(text, path, file), {
            onLeft: (failure) => failure,
            onRight: () =>
              new ScriptsConfigInvalid({
                path,
                of: "file",
                issues: [issueLine(root.issue)],
              }),
          }),
        },
      };
    case "object": {
      const section = scriptsSectionIn(text, path, file);
      if (Either.isLeft(section)) {
        return {
          kind: "section-invalid",
          why: { kind: "invalid", failure: section.left },
        };
      }
      return Option.match(section.right, {
        onNone: () => ({
          kind: "no-section" as const,
          version: root.version,
        }),
        onSome: ({ decoded, project }) => ({
          kind: "section" as const,
          id: project.id,
          name: project.name,
          type: project.kind,
          listed: decoded.pullZones ?? [],
        }),
      });
    }
  }
};

/** The codes of a file, or of a directory, the process may not write. Any other code is printed as it is. */
export const READ_ONLY_CODES: ReadonlyArray<string> = [
  "EACCES",
  "EPERM",
  "EROFS",
];

/** The codes of a file that is there and that the process may not read. */
export const NO_READ_PERMISSION_CODES: ReadonlyArray<string> = [
  "EACCES",
  "EPERM",
];

/** The form the versions of `bunny.jsonc` have: a date. */
const VERSION_FORM = /^\d{4}-\d{2}-\d{2}$/;

/** Whether a `version` found in a file is one a newer CLI could have written: text of the form the known versions have, which this CLI does not know. Anything else no update will come to know, and it is to be corrected in the file. */
export const fromNewerCli = (found: unknown): boolean =>
  typeof found === "string" &&
  VERSION_FORM.test(found) &&
  !KNOWN_VERSIONS.includes(found);

/** The remedy for a link file that cannot be used. One the process may not read may name a script, so it is to be made readable before it is removed: what it then says decides. A `.bunny` that is a symbolic link is its own case. */
export const linkUnusableHint = (link: string, reason: LinkRefusal): string => {
  switch (reason.kind) {
    case "unavailable":
      return NO_READ_PERMISSION_CODES.includes(reason.code)
        ? `Make ${link} readable, or remove it.`
        : `Remove ${link}.`;
    case "not-plain":
      switch (reason.why) {
        case "directory-link":
          return "Make .bunny a directory, or pass --no-link.";
        case "link":
        case "not-file":
        case "too-long":
          return `Remove ${link}.`;
      }
  }
};

/** The sentence of a link file that cannot be used: one that could not be read says its code, as the family's does. */
export const linkUnusableMessage = (
  link: string,
  reason: LinkRefusal,
): string => {
  switch (reason.kind) {
    case "unavailable":
      return `Could not read ${link} (${reason.code}).`;
    case "not-plain":
      return `${link} cannot be used: ${linkRefusalText(reason)}.`;
  }
};

/** The template's records of its account, as the config package reads them, in the model's terms. */
const recordsOfFile = (read: FileRecords): TemplateRecords => {
  const blocked = (
    block: NonNullable<FileRecords["blocked"]>,
  ): TemplateRecordsBlock => {
    switch (block.kind) {
      case "key-twice":
        return {
          kind: "key-twice",
          path: block.issue.path,
          key: Option.fromNullable(block.issue.key),
        };
      case "comment":
      case "scripts-twice":
      case "too-deep":
        return block;
    }
  };
  return {
    section: read.section,
    ids: read.ids,
    zoneLists: read.zoneLists,
    zones: read.zones,
    bindings: read.bindings,
    // The last one written, which is the one the decoder would read.
    name:
      read.names.length === 0
        ? Option.none()
        : Option.some(read.names[read.names.length - 1]),
    blocked: Option.map(Option.fromNullable(read.blocked), blocked),
    nameCommented: read.nameCommented,
  };
};

/** How step 7 reads and changes a template's `bunny.jsonc`: the config package's reader, strip and edit, and its decoder, in the model's terms. `file` is the file as the person reads it, for the family's sentence of one that does not decode. */
export const projectRecordHow = (
  file: string,
): ProjectRecordHow<ConfigUnusable> => ({
  judge: (text) => textHere(text, file),
  unreadable: (code) => ({ kind: "unreadable", code }),
  recordsIn: (text) =>
    Option.map(Option.fromNullable(templateRecordsOf(text)), recordsOfFile),
  strip: (text, keep) =>
    Option.map(
      Option.fromNullable(
        withoutTemplateRecords(
          text,
          Option.match(keep.name, {
            onNone: () => ({}),
            onSome: (name) => ({ name }),
          }),
        ),
      ),
      (removed) => removed.text,
    ),
  edit: (text, record) =>
    Option.fromNullable(
      withCreatedScript(Option.getOrUndefined(text), {
        schema: SCHEMA_REF,
        ...Option.match(record.name, {
          onNone: () => ({}),
          onSome: (name) => ({ name }),
        }),
        ...Option.match(record.type, {
          onNone: () => ({}),
          onSome: (type) => ({ type }),
        }),
      }),
    ),
  recordsDecoded: (text) => {
    const decoded = decodeScriptsConfig(text);
    return (
      decoded.kind === "config" &&
      (decoded.value.id !== undefined ||
        decoded.value.pullZones !== undefined ||
        decoded.value.assets?.binding !== undefined)
    );
  },
});
