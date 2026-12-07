import {
  createScanner,
  getNodeValue,
  type Node,
  type ParseError,
  parse,
  parseTree,
} from "jsonc-parser";
import {
  KNOWN_VERSIONS,
  type ScriptsConfig,
  ScriptsConfigSchema,
  type ScriptsPullZonesRule,
} from "./schema.ts";

/**
 * One reason a `bunny.jsonc` cannot be used by `bunny scripts`.
 *
 * It carries a code, a place and what was expected, and never a sentence of the parser's or of Zod's: those quote the file (an unknown key's name, raw), and the file may come from a cloned repository. The caller words it.
 */
export type ScriptsConfigIssue =
  /** The file does not parse. One issue for the first error, so one typo is one issue. */
  | { readonly code: "syntax"; readonly line: number; readonly column: number }
  /** Nested deeper than the parser can follow. */
  | { readonly code: "too-deep" }
  /** The file parses to something other than an object. */
  | { readonly code: "root-not-object" }
  /** A key written twice: the parser would keep the last and say nothing. `path` is the key when the schema knows it; for one it does not know, `path` is the object it is in and `key` its name, the file's own text: escape it before printing. An element of a list is spelled with its index, counted from 0: `scripts.pullZones[1].id`. */
  | {
      readonly code: "duplicate-key";
      readonly path: string;
      readonly key?: string;
    }
  /** A `scripts` section in a file with no `version`. */
  | { readonly code: "version-missing" }
  /** A `version` this CLI does not know. */
  | {
      readonly code: "version-unknown";
      readonly known: ReadonlyArray<string>;
    }
  /** A key the section does not have. `key` is the file's own text: escape it before printing. */
  | {
      readonly code: "unknown-key";
      readonly path: string;
      readonly key: string;
    }
  /** A value of the wrong type or form. */
  | {
      readonly code: "invalid";
      readonly path: string;
      readonly expected: string;
    };

export type ScriptsConfigDecoded =
  /** The file has no `scripts` section: nothing else of it was judged. */
  | { readonly kind: "none" }
  | { readonly kind: "config"; readonly value: ScriptsConfig }
  | {
      readonly kind: "invalid";
      /** `file` when the file itself cannot be read as an object, so that whether it has a `scripts` section is not known; `section` when it has one and the section, or the `version` beside it, is wrong. */
      readonly of: "file" | "section";
      readonly issues: ReadonlyArray<ScriptsConfigIssue>;
    };

/**
 * What each key holds, said by the schema's author and never read from the
 * file. It is also the list of the keys the section has: the check for a
 * key written twice looks inside an object only when it is one of these. A
 * test holds its keys to the schema's, so a key added to the schema and not
 * here fails there.
 *
 * The elements of a list have one entry, spelled `[]`: an issue's path has
 * the element's index (`scripts.pullZones[1].id`), and is looked up here
 * with the index taken out.
 */
export const SCRIPTS_EXPECTED: Readonly<Record<string, string>> = {
  scripts: "an object",
  "scripts.id": "a positive whole number",
  "scripts.name": "a non-empty string",
  "scripts.type": '"standalone" or "middleware"',
  "scripts.main": "a path, as text",
  "scripts.engine": "an object",
  "scripts.engine.kind": '"bunny-deno"',
  "scripts.engine.compatibilityDate": "a date, YYYY-MM-DD",
  "scripts.pullZones": "a list",
  "scripts.pullZones[]": "an object with an id, a name, or both",
  "scripts.pullZones[].id": "a positive whole number",
  "scripts.pullZones[].name": "a non-empty string",
  "scripts.assets": "an object",
  "scripts.assets.directory": "a path, as text",
  "scripts.assets.binding": "a non-empty string",
  "scripts.assets.uploadMode": '"in-sync"',
};

/** What a list of pull zones holds where one of its own rules is broken: the schema says which rule, and the words are here. */
const PULL_ZONES_RULE: Readonly<Record<ScriptsPullZonesRule, string>> = {
  "id-twice": "an id that no earlier entry has",
  "name-twice": "a name that no earlier entry without an id has",
};

const isPullZonesRule = (value: unknown): value is ScriptsPullZonesRule =>
  typeof value === "string" && value in PULL_ZONES_RULE;

/** A path as `SCRIPTS_EXPECTED` spells it: every index taken out of its brackets. */
const tableKey = (path: string): string => path.replace(/\[\d+\]/g, "[]");

/** A path as an issue spells it: keys joined by dots, an element's index in brackets after the list's key. */
const spelled = (segments: ReadonlyArray<PropertyKey>): string =>
  segments.reduce<string>(
    (path, segment) =>
      typeof segment === "number"
        ? `${path}[${segment}]`
        : `${path}.${String(segment)}`,
    "scripts",
  );

/** Whether a key of the object at `path` is one the section has there, by the table. */
type Known = (path: string, key: string) => boolean;

/** A key the schema knows holds no dot and no bracket: a key written with one is never taken for the path it spells. */
const knownByTable: Known = (path, key) =>
  !/[.[\]]/.test(key) && tableKey(`${path}.${key}`) in SCRIPTS_EXPECTED;

const brokenFile = (issue: ScriptsConfigIssue): ScriptsConfigDecoded => ({
  kind: "invalid",
  of: "file",
  issues: [issue],
});

function position(
  text: string,
  offset: number,
): { line: number; column: number } {
  const before = text.slice(0, offset);
  const line = before.split("\n").length;
  return { line, column: offset - before.lastIndexOf("\n") };
}

/** Only white space and comments: the scanner's first token is the end of the file, the one token with no length. A lone `}` is a token, so it is broken and not blank. */
function isBlank(text: string): boolean {
  const scanner = createScanner(text, true);
  scanner.scan();
  return scanner.getTokenLength() === 0;
}

const property = (object: Node, key: string): ReadonlyArray<Node> =>
  (object.children ?? []).filter((child) => child.children?.[0]?.value === key);

/** Keys written twice in an object, and in every object below it, the elements of a list the schema knows included. */
function duplicates(
  object: Node,
  path: string,
  isKnown: Known,
): ScriptsConfigIssue[] {
  const issues: ScriptsConfigIssue[] = [];
  const seen = new Set<string>();
  const reported = new Set<string>();
  for (const child of object.children ?? []) {
    const key = child.children?.[0]?.value;
    const value = child.children?.[1];
    if (typeof key !== "string") continue;
    // The path names a key the schema knows, or the parent: an unknown key's name stays out of it.
    const known = isKnown(path, key);
    const at = known ? `${path}.${key}` : path;
    if (seen.has(key) && !reported.has(key)) {
      reported.add(key);
      issues.push(
        known
          ? { code: "duplicate-key", path: at }
          : { code: "duplicate-key", path, key },
      );
    }
    seen.add(key);
    if (known && value?.type === "object") {
      // Never spread: a file decides how long this list is, and a spread of a very long one is more arguments than a call may take.
      for (const issue of duplicates(value, at, isKnown)) issues.push(issue);
    }
    if (known && value?.type === "array") {
      (value.children ?? []).forEach((element, index) => {
        if (element.type !== "object") return;
        for (const issue of duplicates(element, `${at}[${index}]`, isKnown)) {
          issues.push(issue);
        }
      });
    }
  }
  return issues;
}

/**
 * Read the `scripts` section of a `bunny.jsonc`.
 *
 * - Comments and trailing commas are allowed and a leading byte-order mark is dropped, as the readers of `app` and `sites` accept them in effect.
 * - A file that does not parse whole is refused, never half read: the parser returns what it could read beside its errors.
 * - With no `scripts` section the answer is `none`, and nothing else of the file is judged, its `version` included.
 * - With one, the file's `version` must be known, and the section must satisfy the strict schema.
 */
export function decodeScriptsConfig(source: string): ScriptsConfigDecoded {
  return decoded(source, ScriptsConfigSchema, knownByTable);
}

function decoded(
  source: string,
  schema: typeof ScriptsConfigSchema,
  isKnown: Known,
): ScriptsConfigDecoded {
  const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  if (isBlank(text)) return { kind: "none" };

  const errors: ParseError[] = [];
  let root: Node | undefined;
  try {
    root = parseTree(text, errors, { allowTrailingComma: true });
  } catch {
    return brokenFile({ code: "too-deep" });
  }
  const first = errors[0];
  if (first !== undefined) {
    return brokenFile({ code: "syntax", ...position(text, first.offset) });
  }
  if (root === undefined || root.type !== "object") {
    return brokenFile({ code: "root-not-object" });
  }

  const sections = property(root, "scripts");
  const section = sections.at(-1)?.children?.[1];
  if (section === undefined) return { kind: "none" };

  const issues: ScriptsConfigIssue[] = [];
  if (sections.length > 1) {
    issues.push({ code: "duplicate-key", path: "scripts" });
  }
  if (section.type === "object") {
    for (const issue of duplicates(section, "scripts", isKnown)) {
      issues.push(issue);
    }
  }

  const versions = property(root, "version");
  if (versions.length > 1) {
    issues.push({ code: "duplicate-key", path: "version" });
  }
  const version = versions.at(-1)?.children?.[1];
  if (version === undefined) {
    issues.push({ code: "version-missing" });
  } else if (
    version.type !== "string" ||
    !KNOWN_VERSIONS.includes(version.value)
  ) {
    issues.push({ code: "version-unknown", known: KNOWN_VERSIONS });
  }

  const parsed = schema.safeParse(getNodeValue(section));
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const path = spelled(issue.path);
      if (issue.code === "unrecognized_keys") {
        for (const key of issue.keys) {
          issues.push({ code: "unknown-key", path, key });
        }
      } else {
        const rule: unknown =
          issue.code === "custom" ? issue.params?.rule : undefined;
        issues.push({
          code: "invalid",
          path,
          expected: isPullZonesRule(rule)
            ? PULL_ZONES_RULE[rule]
            : (SCRIPTS_EXPECTED[tableKey(path)] ?? "another value"),
        });
      }
    }
  }
  if (parsed.success && issues.length === 0) {
    return { kind: "config", value: parsed.data };
  }
  return { kind: "invalid", of: "section", issues };
}

const BYTE_ORDER_MARK = 0xfeff;

const isBreak = (character: string | undefined): boolean =>
  character === "\n" || character === "\r";

/** Where the line that holds `offset` ends, and the break that ends it (none at the end of the text). */
function lineEnd(text: string, offset: number): { at: number; break: string } {
  let at = offset;
  while (at < text.length && !isBreak(text[at])) at += 1;
  const pair = text[at] === "\r" && text[at + 1] === "\n";
  return { at, break: pair ? "\r\n" : (text[at] ?? "\n") };
}

/** The spaces and tabs just before `offset`, back to the start of its line or to something else. */
function indentationBefore(text: string, offset: number): string {
  let start = offset;
  while (start > 0 && (text[start - 1] === " " || text[start - 1] === "\t")) {
    start -= 1;
  }
  return text.slice(start, offset);
}

/** The spaces and tabs the line that holds `offset` starts with. */
function lineIndentation(text: string, offset: number): string {
  let start = offset;
  while (start > 0 && !isBreak(text[start - 1])) start -= 1;
  let end = start;
  while (text[end] === " " || text[end] === "\t") end += 1;
  return text.slice(start, end);
}

const hasBreak = (text: string): boolean => /[\r\n]/.test(text);

/** Where `"id": <id>` goes in a section with no `id`, and the text that goes there. One place, one run of characters; nothing else of the file moves. */
function insertionOf(
  text: string,
  section: Node,
  id: number,
): { at: number; run: string } {
  const open = section.offset;
  const first = section.children?.[0];
  if (first !== undefined) {
    if (hasBreak(text.slice(open + 1, first.offset))) {
      // The first key is on a later line: a line of its own after the brace's, indented as that key. A comment on the brace's line stays there, one above the key stays above it.
      const end = lineEnd(text, open);
      const indentation = indentationBefore(text, first.offset);
      return { at: end.at, run: `${end.break}${indentation}"id": ${id},` };
    }
    return { at: first.offset, run: `"id": ${id}, ` };
  }
  const close = open + section.length - 1;
  if (!hasBreak(text.slice(open + 1, close))) {
    return { at: open + 1, run: `"id": ${id}` };
  }
  // Empty over several lines: one level deeper than the brace's line. The level is a tab when that line starts with one, else its own indentation, else two spaces.
  const end = lineEnd(text, open);
  const outer = lineIndentation(text, open);
  const unit = outer.startsWith("\t") ? "\t" : outer === "" ? "  " : outer;
  return { at: end.at, run: `${end.break}${outer}${unit}"id": ${id}` };
}

const withoutMark = (source: string): string =>
  source.charCodeAt(0) === BYTE_ORDER_MARK ? source.slice(1) : source;

/** The file's value as the parser reads it, or nothing when it has none. Only called on a text `decodeScriptsConfig` accepted. */
function fileValue(source: string): unknown {
  return parse(withoutMark(source), [], { allowTrailingComma: true });
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `value` with `scripts.id` left out, as text to compare. */
function apartFromId(value: unknown): string {
  if (!isRecord(value) || !isRecord(value.scripts)) {
    return JSON.stringify(value);
  }
  const { id: _id, ...section } = value.scripts;
  return JSON.stringify({ ...value, scripts: section });
}

/**
 * Whether `edited` is `original` with a script's id recorded in it and
 * nothing else done. The law of `recordScriptId`, as a predicate of its
 * own so that it can be held against edits that function never makes:
 *
 * - `original` decodes to a `scripts` section with no `id`;
 * - `edited` decodes to a section whose `id` is `id`;
 * - the whole value of the file is the same apart from `scripts.id`;
 * - `edited` is `original` with one run of characters inserted, and that
 *   run is `"id": <id>` with a comma and white space round it and nothing
 *   else: no comment, no second key.
 */
export function isRecordingOf(
  original: string,
  edited: string,
  id: number,
): boolean {
  if (!Number.isSafeInteger(id) || id <= 0) return false;
  try {
    const before = decodeScriptsConfig(original);
    if (before.kind !== "config" || before.value.id !== undefined) return false;
    const after = decodeScriptsConfig(edited);
    if (after.kind !== "config" || after.value.id !== id) return false;
    if (apartFromId(fileValue(original)) !== apartFromId(fileValue(edited))) {
      return false;
    }
    const added = edited.length - original.length;
    if (added <= 0) return false;
    let prefix = 0;
    while (prefix < original.length && original[prefix] === edited[prefix]) {
      prefix += 1;
    }
    // One insertion can be read as starting at several places when its first characters repeat what follows it; any reading that is a pure insertion of the right form will do.
    const form = new RegExp(`^[ \\t\\r\\n]*"id": ${id},?[ \\t\\r\\n]*$`);
    for (let at = prefix; at >= 0 && at >= prefix - added; at -= 1) {
      if (
        edited.slice(at + added) === original.slice(at) &&
        form.test(edited.slice(at, at + added))
      ) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * `text` with `"id": <id>` added to its `scripts` section, or nothing when
 * that cannot be done: the text has no section, the section has an `id`
 * already, the text does not decode, or the place the id would go is
 * inside a comment (one that opens on the section's brace line and closes
 * on a later line).
 *
 * One insertion at one place, first in the section; no formatter runs, so
 * comments, line ends, a byte-order mark and the rest of the file are as
 * they were. What it answers always satisfies `isRecordingOf`: it checks,
 * so no caller has to. Never throws.
 */
export function recordScriptId(text: string, id: number): string | undefined {
  try {
    if (!Number.isSafeInteger(id) || id <= 0) return undefined;
    const decoded = decodeScriptsConfig(text);
    if (decoded.kind !== "config" || decoded.value.id !== undefined) {
      return undefined;
    }
    const mark = text.length - withoutMark(text).length;
    const body = text.slice(mark);
    const root = parseTree(body, [], { allowTrailingComma: true });
    const section =
      root === undefined
        ? undefined
        : property(root, "scripts")[0]?.children?.[1];
    if (section === undefined || section.type !== "object") return undefined;
    const { at, run } = insertionOf(body, section, id);
    const edited = `${text.slice(0, mark + at)}${run}${text.slice(mark + at)}`;
    return isRecordingOf(text, edited, id) ? edited : undefined;
  } catch {
    return undefined;
  }
}

const isSpace = (character: string | undefined): boolean =>
  character === " " || character === "\t";

/** Where the white space that starts at `offset` ends: spaces, tabs and line breaks. */
function afterWhiteSpace(text: string, offset: number): number {
  let at = offset;
  while (isSpace(text[at]) || isBreak(text[at])) at += 1;
  return at;
}

/** Where the line break that ends the line before the one holding `offset` starts, when only spaces and tabs sit between it and `offset`; nothing otherwise. */
function breakBefore(text: string, offset: number): number | undefined {
  let at = offset;
  while (at > 0 && isSpace(text[at - 1])) at -= 1;
  if (at === 0 || !isBreak(text[at - 1])) return undefined;
  return text[at - 1] === "\n" && text[at - 2] === "\r" ? at - 2 : at - 1;
}

/** The run of characters that holds a section's `id` and goes with it: the reverse of `insertionOf` where the id was put by it, and the same kind of run elsewhere. Nothing when the id cannot be taken out alone. */
function removalOf(
  text: string,
  section: Node,
  id: Node,
): { from: number; to: number } | undefined {
  const start = id.offset;
  const end = id.offset + id.length;
  const siblings = section.children ?? [];
  const index = siblings.indexOf(id);
  const next = afterWhiteSpace(text, end);
  const ownLine = breakBefore(text, start);
  if (text[next] === ",") {
    // Followed by its comma: the comma goes with it.
    const comma = next + 1;
    let rest = comma;
    while (isSpace(text[rest])) rest += 1;
    const aloneOnLine =
      ownLine !== undefined && (rest >= text.length || isBreak(text[rest]));
    return aloneOnLine
      ? { from: ownLine, to: comma }
      : { from: start, to: rest };
  }
  if (index < siblings.length - 1) return undefined;
  const previous = siblings[index - 1];
  if (previous !== undefined) {
    // The last key: the comma before it goes with it, when nothing but white space is between them.
    const comma = afterWhiteSpace(text, previous.offset + previous.length);
    if (text[comma] !== "," || afterWhiteSpace(text, comma + 1) !== start) {
      return undefined;
    }
    return { from: comma, to: end };
  }
  // The only key.
  return { from: ownLine ?? start, to: end };
}

/**
 * Whether `edited` is `original` with its script id taken out and nothing
 * else done. The law of `removeScriptId`, as `isRecordingOf` is the law of
 * `recordScriptId`:
 *
 * - `original` decodes to a `scripts` section whose `id` is `id`;
 * - `edited` decodes to a section with no `id`;
 * - the whole value of the file is the same apart from `scripts.id`;
 * - `edited` is `original` with one run of characters deleted, and that
 *   run is `"id": <id>` with at most one comma and white space round it
 *   and nothing else: no comment, no second key.
 */
export function isRemovalOf(
  original: string,
  edited: string,
  id: number,
): boolean {
  if (!Number.isSafeInteger(id) || id <= 0) return false;
  try {
    const before = decodeScriptsConfig(original);
    if (before.kind !== "config" || before.value.id !== id) return false;
    const after = decodeScriptsConfig(edited);
    if (after.kind !== "config" || after.value.id !== undefined) return false;
    if (apartFromId(fileValue(original)) !== apartFromId(fileValue(edited))) {
      return false;
    }
    const removed = original.length - edited.length;
    if (removed <= 0) return false;
    let prefix = 0;
    while (prefix < edited.length && original[prefix] === edited[prefix]) {
      prefix += 1;
    }
    const space = "[ \\t\\r\\n]*";
    const key = `"id"${space}:${space}${id}`;
    const form = new RegExp(
      `^${space}(?:,${space}${key}|${key}${space},?)${space}$`,
    );
    // One deletion can be read as starting at several places when what it took repeats what is beside it; any reading that is a pure deletion of the right form will do.
    for (let at = prefix; at >= 0 && at >= prefix - removed; at -= 1) {
      if (
        original.slice(at + removed) === edited.slice(at) &&
        form.test(original.slice(at, at + removed))
      ) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * `text` with the `id` of its `scripts` section taken out, or nothing when
 * that cannot be done: the section's `id` is not `id` (or it has none), the
 * text does not decode, or a comment sits between the id and the comma
 * that would go with it.
 *
 * One deletion at one place: the property, the comma that goes with it,
 * and, when it has a line to itself, that line. No formatter runs. The
 * section stays, also when the id was its only key. What it answers always
 * satisfies `isRemovalOf`, and it undoes `recordScriptId`. Never throws.
 */
export function removeScriptId(text: string, id: number): string | undefined {
  try {
    if (!Number.isSafeInteger(id) || id <= 0) return undefined;
    const decoded = decodeScriptsConfig(text);
    if (decoded.kind !== "config" || decoded.value.id !== id) return undefined;
    const mark = text.length - withoutMark(text).length;
    const body = text.slice(mark);
    const root = parseTree(body, [], { allowTrailingComma: true });
    const section =
      root === undefined
        ? undefined
        : property(root, "scripts")[0]?.children?.[1];
    if (section === undefined || section.type !== "object") return undefined;
    const held = property(section, "id")[0];
    if (held === undefined) return undefined;
    const span = removalOf(body, section, held);
    if (span === undefined) return undefined;
    const edited = `${text.slice(0, mark + span.from)}${text.slice(mark + span.to)}`;
    return isRemovalOf(text, edited, id) ? edited : undefined;
  } catch {
    return undefined;
  }
}

/** A pull zone as an entry of `scripts.pullZones` records it: its id, and its name when one is to be written. */
export interface RecordedPullZone {
  readonly id: number;
  readonly name?: string;
}

const isId = (id: number): boolean => Number.isSafeInteger(id) && id > 0;

/** `value` with `scripts.pullZones` left out, as text to compare. */
function apartFromPullZones(value: unknown): string {
  if (!isRecord(value) || !isRecord(value.scripts)) {
    return JSON.stringify(value);
  }
  const { pullZones: _pullZones, ...section } = value.scripts;
  return JSON.stringify({ ...value, scripts: section });
}

/** `value` with the `id` of the entry at `index` of `scripts.pullZones` left out, as text to compare. */
function apartFromEntryId(value: unknown, index: number): string {
  if (!isRecord(value) || !isRecord(value.scripts)) {
    return JSON.stringify(value);
  }
  const entries: unknown = value.scripts.pullZones;
  if (!Array.isArray(entries)) return JSON.stringify(value);
  const pullZones = entries.map((entry: unknown, at) => {
    if (at !== index || !isRecord(entry)) return entry;
    const { id: _id, ...rest } = entry;
    return rest;
  });
  return JSON.stringify({ ...value, scripts: { ...value.scripts, pullZones } });
}

/**
 * Whether `edited` is `original` with one run of characters inserted, and
 * that run is one `form` accepts. One insertion can be read as starting at
 * several places when its first characters repeat what follows it; any
 * reading that is a pure insertion of the right form will do.
 */
function isInsertionOf(
  original: string,
  edited: string,
  form: (run: string) => boolean,
): boolean {
  const added = edited.length - original.length;
  if (added <= 0) return false;
  let prefix = 0;
  while (prefix < original.length && original[prefix] === edited[prefix]) {
    prefix += 1;
  }
  for (let at = prefix; at >= 0 && at >= prefix - added; at -= 1) {
    if (
      edited.slice(at + added) === original.slice(at) &&
      form(edited.slice(at, at + added))
    ) {
      return true;
    }
  }
  return false;
}

const SPACE = "[ \\t\\r\\n]*";
/** One JSON string, as a pattern: no raw quote, backslash or control character, and any escape. What it holds is judged by reading it, not here. */
const JSON_STRING = '"(?:[^"\\\\\\u0000-\\u001f]|\\\\.)*"';

/** The entry as the edit writes it: `{ "id": <digits>, "name": <JSON string> }`, or with the id alone when no name is handed in. */
const entryText = (zone: RecordedPullZone): string =>
  zone.name === undefined
    ? `{ "id": ${zone.id} }`
    : `{ "id": ${zone.id}, "name": ${JSON.stringify(zone.name)} }`;

/** Whether `run` is the fixed form of an entry for `zone`, with what is allowed `before` and `after` it. The name is read out of the run as JSON reads it and must be exactly the one handed in. */
function isEntryRun(
  run: string,
  zone: RecordedPullZone,
  before: string,
  after: string,
): boolean {
  const name = zone.name === undefined ? "" : `, "name": (${JSON_STRING})`;
  const found = new RegExp(
    `^${before}\\{ "id": ${zone.id}${name} \\}${after}$`,
  ).exec(run);
  if (found === null) return false;
  if (zone.name === undefined) return true;
  const written: unknown = JSON.parse(found[1] ?? "null");
  return written === zone.name;
}

/**
 * Whether `edited` is `original` with one pull zone recorded in a list
 * that had none, and nothing else done. The law of `recordPullZone`, as
 * `isRecordingOf` is the law of `recordScriptId`:
 *
 * - `original` decodes to a `scripts` section with no `pullZones`, or an
 *   empty one;
 * - `edited` decodes to a section whose `pullZones` is exactly that one
 *   entry: the id, and the name when one was handed in and only then;
 * - the whole value of the file is the same apart from `scripts.pullZones`;
 * - `edited` is `original` with one run of characters inserted, in a fixed
 *   form: `"pullZones": [{ "id": <digits>, "name": <JSON string> }]`, or
 *   the same with the id alone, with at most one comma on each side and
 *   white space round it; or, inside an array that was there and empty,
 *   the entry alone. No comment, no second key;
 * - the JSON string reads as exactly the name handed in.
 */
export function isPullZoneRecordingOf(
  original: string,
  edited: string,
  zone: RecordedPullZone,
): boolean {
  if (!isId(zone.id)) return false;
  if (zone.name !== undefined && typeof zone.name !== "string") return false;
  try {
    const before = decodeScriptsConfig(original);
    if (before.kind !== "config") return false;
    const listed = before.value.pullZones;
    if (listed !== undefined && listed.length > 0) return false;
    const after = decodeScriptsConfig(edited);
    if (after.kind !== "config") return false;
    const [entry, ...others] = after.value.pullZones ?? [];
    if (entry === undefined || others.length > 0) return false;
    if (entry.id !== zone.id || entry.name !== zone.name) return false;
    if (
      apartFromPullZones(fileValue(original)) !==
      apartFromPullZones(fileValue(edited))
    ) {
      return false;
    }
    return isInsertionOf(original, edited, (run) =>
      listed === undefined
        ? isEntryRun(
            run,
            zone,
            `${SPACE}(?:,${SPACE})?"pullZones": \\[`,
            `\\](?:${SPACE},)?${SPACE}`,
          )
        : isEntryRun(run, zone, "", ""),
    );
  } catch {
    return false;
  }
}

/** The `scripts` section of a text `decodeScriptsConfig` accepted, as a node of `body` (the text with no byte-order mark), or nothing. */
function sectionOf(body: string): Node | undefined {
  const root = parseTree(body, [], { allowTrailingComma: true });
  const section =
    root === undefined
      ? undefined
      : property(root, "scripts")[0]?.children?.[1];
  return section?.type === "object" ? section : undefined;
}

/** Where a new last key goes in a section, and the text that goes there, `key` being the key with its value. Nothing when a comment follows the last key and no comma does: the comment would come to follow the new key. */
function lastKeyInsertion(
  text: string,
  section: Node,
  key: string,
): { at: number; run: string } | undefined {
  const open = section.offset;
  const close = open + section.length - 1;
  const last = section.children?.at(-1);
  if (last === undefined) {
    if (!hasBreak(text.slice(open + 1, close))) {
      return { at: open + 1, run: key };
    }
    // Empty over several lines: one level deeper than the brace's line, as an id is put there.
    const end = lineEnd(text, open);
    const outer = lineIndentation(text, open);
    const unit = outer.startsWith("\t") ? "\t" : outer === "" ? "  " : outer;
    return { at: end.at, run: `${end.break}${outer}${unit}${key}` };
  }
  const end = last.offset + last.length;
  const next = afterWhiteSpace(text, end);
  const comma = text[next] === "," ? next + 1 : undefined;
  if (!hasBreak(text.slice(end, close))) {
    // The closing brace is on the last key's line: the new key stays on it.
    if (comma !== undefined) return { at: comma, run: ` ${key},` };
    return text.slice(end, close).trim() === ""
      ? { at: end, run: `, ${key}` }
      : undefined;
  }
  // A line of its own after the last key's, indented as that key's line.
  const indentation = lineIndentation(text, last.offset);
  if (comma !== undefined) {
    // The last key has a comma: the new one goes after that comma's line and takes a comma too. A comment on the line stays on it.
    const line = lineEnd(text, comma);
    return { at: line.at, run: `${line.break}${indentation}${key},` };
  }
  const line = lineEnd(text, end);
  if (text.slice(end, line.at).trim() !== "") return undefined;
  return { at: end, run: `,${line.break}${indentation}${key}` };
}

/**
 * `text` with one pull zone recorded in its `scripts` section, or nothing
 * when that cannot be done: the text has no section, the section lists a
 * pull zone already, the text does not decode (a `pullZones` that is
 * `null` among the ways), the id is not a positive whole number, the name
 * is one the section refuses, or the place the entry would go cannot be
 * used (a comment after the last key on its line, a comment the insertion
 * would land in).
 *
 * One insertion at one place: `"pullZones": [<entry>]` as the last key of
 * the section, or the entry alone inside an array that is there and
 * empty. The entry is `{ "id": <id>, "name": <name> }`, the name written
 * as JSON writes a string, or `{ "id": <id> }` when no name is handed in.
 * No formatter runs. Never appends to a list that has entries. What it
 * answers always satisfies `isPullZoneRecordingOf`. Never throws.
 */
export function recordPullZone(
  text: string,
  zone: RecordedPullZone,
): string | undefined {
  try {
    if (!isId(zone.id)) return undefined;
    if (zone.name !== undefined && typeof zone.name !== "string") {
      return undefined;
    }
    const decoded = decodeScriptsConfig(text);
    if (decoded.kind !== "config") return undefined;
    const listed = decoded.value.pullZones;
    if (listed !== undefined && listed.length > 0) return undefined;
    const mark = text.length - withoutMark(text).length;
    const body = text.slice(mark);
    const section = sectionOf(body);
    if (section === undefined) return undefined;
    const entry = entryText(zone);
    const list = property(section, "pullZones")[0]?.children?.[1];
    const insertion =
      list === undefined
        ? lastKeyInsertion(body, section, `"pullZones": [${entry}]`)
        : list.type === "array"
          ? { at: list.offset + 1, run: entry }
          : undefined;
    if (insertion === undefined) return undefined;
    const { at, run } = insertion;
    const edited = `${text.slice(0, mark + at)}${run}${text.slice(mark + at)}`;
    return isPullZoneRecordingOf(text, edited, zone) ? edited : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether `edited` is `original` with an id recorded in one entry of
 * `scripts.pullZones` and nothing else done. The law of
 * `recordPullZoneId`:
 *
 * - `original` decodes to a section whose entry at `index` has exactly
 *   that `name` and no `id`;
 * - `edited` decodes to a section whose entry at `index` has that `name`
 *   and that `id`;
 * - the whole value of the file is the same apart from that entry's `id`;
 * - `edited` is `original` with one run of characters inserted, and that
 *   run is `"id": <digits>` with a comma and white space round it and
 *   nothing else: no comment, no second key.
 */
export function isPullZoneIdRecordingOf(
  original: string,
  edited: string,
  index: number,
  name: string,
  id: number,
): boolean {
  if (!isId(id) || !Number.isSafeInteger(index) || index < 0) return false;
  try {
    const before = decodeScriptsConfig(original);
    if (before.kind !== "config") return false;
    const entry = before.value.pullZones?.[index];
    if (entry === undefined || entry.id !== undefined || entry.name !== name) {
      return false;
    }
    const after = decodeScriptsConfig(edited);
    if (after.kind !== "config") return false;
    const filled = after.value.pullZones?.[index];
    if (filled === undefined || filled.id !== id || filled.name !== name) {
      return false;
    }
    if (
      JSON.stringify(fileValue(original)) !==
      apartFromEntryId(fileValue(edited), index)
    ) {
      return false;
    }
    const form = new RegExp(`^${SPACE}"id": ${id},?${SPACE}$`);
    return isInsertionOf(original, edited, (run) => form.test(run));
  } catch {
    return false;
  }
}

/**
 * `text` with `"id": <id>` added to the entry at `index` of its
 * `scripts.pullZones`, or nothing when that cannot be done: there is no
 * such entry, it does not hold exactly that `name`, it has an `id`
 * already, another entry has that id, the text does not decode, or the
 * place the id would go is inside a comment.
 *
 * One insertion at one place, first in the entry, as `recordScriptId`
 * puts a script's id first in the section; no formatter runs. What it
 * answers always satisfies `isPullZoneIdRecordingOf`. Never throws.
 */
export function recordPullZoneId(
  text: string,
  index: number,
  name: string,
  id: number,
): string | undefined {
  try {
    if (!isId(id) || !Number.isSafeInteger(index) || index < 0) {
      return undefined;
    }
    const decoded = decodeScriptsConfig(text);
    if (decoded.kind !== "config") return undefined;
    const held = decoded.value.pullZones?.[index];
    if (held === undefined || held.id !== undefined || held.name !== name) {
      return undefined;
    }
    const mark = text.length - withoutMark(text).length;
    const body = text.slice(mark);
    const section = sectionOf(body);
    if (section === undefined) return undefined;
    const entry = property(section, "pullZones")[0]?.children?.[1]?.children?.[
      index
    ];
    if (entry === undefined || entry.type !== "object") return undefined;
    const { at, run } = insertionOf(body, entry, id);
    const edited = `${text.slice(0, mark + at)}${run}${text.slice(mark + at)}`;
    return isPullZoneIdRecordingOf(text, edited, index, name, id)
      ? edited
      : undefined;
  } catch {
    return undefined;
  }
}
