import { Option } from "effect";
import type { ScriptId } from "../../script/domain/script.ts";
import { linkedScriptId } from "./link.ts";
import {
  namesAccountKey,
  type TemplateRecords,
  type TemplateRecordsIn,
} from "./recording.ts";

/** How many directories below a project the walk goes: the project's own entries are at depth 1. */
export const NESTED_DEPTH = 8;

/** How many directories below a project the walk looks in, at most: past that it stops, and what is further is not looked at. */
export const NESTED_DIRECTORIES = 10_000;

/**
 * How many bytes of files below a project the walk reads, in all: eight
 * files at `bunny.jsonc`'s own bound, and over a thousand configurations of
 * a usual size. Past it the walk stops, and what is further is not read
 * (without it, the other two bounds allow 10,000 files of 1 MiB).
 */
export const NESTED_BUDGET = 8 * 1024 * 1024;

/** What the walk does with a plain file: read it, pass over it, or stop there. */
export type NestedRead = "read" | "pass" | "stop";

/**
 * What the walk does with a plain file of `size` bytes, whose own bound is
 * `limit`, when `left` bytes of `NESTED_BUDGET` remain: a file over its
 * bound is passed over, as before the budget; one over what remains stops
 * the walk. Judged on the size the name shows, again on the size the
 * opened file shows, and again on the bytes read.
 */
export const nestedRead = (
  size: number,
  limit: number,
  left: number,
): NestedRead => (size > limit ? "pass" : size > left ? "stop" : "read");

/** What `ProjectFiles.filesBelow` answers: what its judge made of each file read, in the walk's order, and whether it stopped at `NESTED_BUDGET`. */
export interface NestedWalk<A> {
  readonly found: ReadonlyArray<A>;
  /** Whether a file was left unread because the budget was spent: files further down were then not looked at. */
  readonly cut: boolean;
}

/** Directories the walk never enters, at any depth: what an install and git write, which no template author's configuration is in. */
const NOT_ENTERED: ReadonlySet<string> = new Set(["node_modules", ".git"]);

/** What an entry of a directory is, by its own name: a symbolic link is never what it points at. */
export type NestedEntryKind = "directory" | "link" | "file" | "other";

/** An entry of a directory, as an adapter lists it. */
export interface NestedEntry {
  readonly name: string;
  readonly kind: NestedEntryKind;
}

/**
 * The directories below a project to look in, nearest first, each at most
 * once: every real directory under it to `NESTED_DEPTH`, and no more than
 * `NESTED_DIRECTORIES` of them, never through a link and never into
 * `node_modules` or `.git`. The project's own directory is not one. The
 * entries of each directory are taken in the order of their names, so
 * that two adapters answer the same list for the same tree. `entries`
 * answers nothing for a directory that cannot be listed.
 */
export const directoriesBelow = (
  root: string,
  join: (directory: string, name: string) => string,
  entries: (directory: string) => ReadonlyArray<NestedEntry>,
): ReadonlyArray<string> => {
  const found: string[] = [];
  let level: ReadonlyArray<string> = [root];
  for (
    let depth = 1;
    depth <= NESTED_DEPTH &&
    level.length > 0 &&
    found.length < NESTED_DIRECTORIES;
    depth++
  ) {
    const next: string[] = [];
    for (const directory of level) {
      const names = entries(directory)
        .filter((entry) => entry.kind === "directory")
        .map((entry) => entry.name)
        .filter((name) => !NOT_ENTERED.has(name))
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      for (const name of names) {
        if (found.length >= NESTED_DIRECTORIES) break;
        const below = join(directory, name);
        found.push(below);
        next.push(below);
      }
    }
    level = next;
  }
  return found;
};

/** A configuration or a link file found below a project by `ProjectFiles.filesBelow`, with its text. */
export interface NestedFile {
  readonly kind: "config" | "link";
  /** The file, absolute. */
  readonly path: string;
  /** The directory a command run in would read it: the one that holds the `bunny.jsonc`, or the `.bunny`. Absolute. */
  readonly directory: string;
  readonly text: string;
}

/** A file below a project that names something of an account, which `init` leaves as it is and names. Each value is the file's own: escape it before printing. */
export type NestedRecord =
  | {
      readonly kind: "config";
      readonly path: string;
      readonly directory: string;
      readonly records: TemplateRecords;
    }
  | {
      readonly kind: "link";
      readonly path: string;
      readonly directory: string;
      readonly id: ScriptId;
    };

/** The records of a text, none when the reader throws: a file below the project is the template's, and naming it is never worth a defect. */
const readRecords = (
  text: string,
  recordsIn: TemplateRecordsIn,
): Option.Option<TemplateRecords> => {
  try {
    return recordsIn(text);
  } catch {
    return Option.none();
  }
};

/**
 * What a file found below a project names of an account: a configuration
 * that holds a `scripts.id`, a `scripts.pullZones` or a
 * `scripts.assets.binding` anywhere, read as loosely as `init` reads its
 * own (`recordsIn`), whether or not it decodes; a link file that names a
 * script. Nothing otherwise.
 */
export const nestedRecordOf = (
  file: NestedFile,
  recordsIn: TemplateRecordsIn,
): Option.Option<NestedRecord> => {
  switch (file.kind) {
    case "config":
      return Option.map(
        Option.filter(readRecords(file.text, recordsIn), namesAccountKey),
        (records) => ({
          kind: "config" as const,
          path: file.path,
          directory: file.directory,
          records,
        }),
      );
    case "link":
      return Option.map(linkedScriptId(file.text), (id) => ({
        kind: "link" as const,
        path: file.path,
        directory: file.directory,
        id,
      }));
  }
};
