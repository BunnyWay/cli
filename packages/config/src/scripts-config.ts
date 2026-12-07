import {
  createScanner,
  getNodeValue,
  type Node,
  type ParseError,
  parse,
  parseTree,
} from "jsonc-parser";
import {
  CURRENT_VERSION,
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
  /** Nested deeper than the parser can follow, or than the value the parser read can be walked. */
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

/** Why a text is not a JSONC object: the three issues of a file that cannot be read as one. */
export type ScriptsRootIssue = Extract<
  ScriptsConfigIssue,
  { readonly code: "syntax" | "too-deep" | "root-not-object" }
>;

/** A text as a JSONC object, or why it is not one. The one parsing of a file's root: `decodeScriptsConfig` and `scriptsRootOf` both read through it, so they cannot disagree on what parses. */
function rootOf(
  source: string,
):
  | { readonly kind: "blank" }
  | { readonly kind: "broken"; readonly issue: ScriptsRootIssue }
  | { readonly kind: "object"; readonly root: Node } {
  const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  if (isBlank(text)) return { kind: "blank" };

  const errors: ParseError[] = [];
  let root: Node | undefined;
  try {
    root = parseTree(text, errors, { allowTrailingComma: true });
  } catch {
    return { kind: "broken", issue: { code: "too-deep" } };
  }
  const first = errors[0];
  if (first !== undefined) {
    return {
      kind: "broken",
      issue: { code: "syntax", ...position(text, first.offset) },
    };
  }
  if (root === undefined || root.type !== "object") {
    return { kind: "broken", issue: { code: "root-not-object" } };
  }
  return { kind: "object", root };
}

/**
 * A node's value, or nothing when it is nested deeper than the walk can
 * follow. `getNodeValue` recurses as the parser does, and overflows at
 * depths the parser still took: that is the parser's refusal, one step
 * later, and is answered as it.
 */
function walked(node: Node): { readonly value: unknown } | undefined {
  try {
    return { value: getNodeValue(node) };
  } catch {
    return undefined;
  }
}

/**
 * What the root of a `bunny.jsonc` says of its `version`, judged whether or
 * not there is a `scripts` section (whether there is one is the decoder's
 * to say: `decodeScriptsConfig` answers `none` where there is not):
 *
 * - `blank`: only white space and comments;
 * - `invalid`: the text is not a JSONC object, with the decoder's own issue
 *   for it (`syntax`, `too-deep`, `root-not-object`). A `version` that is
 *   not the known one and is nested deeper than its value can be read is
 *   `too-deep` as well: the value found cannot be handed over;
 * - `object`: `version` is `known`, `missing`, or `unknown` with the value
 *   found. A `version` written twice is `unknown`, whichever of the two is
 *   right, with the last one as the value found: `decodeScriptsConfig`
 *   would refuse the file for it once it has a section.
 *
 * The value found is the file's own: escape it before printing. Nothing of
 * the section is judged here; that is `decodeScriptsConfig`'s.
 */
export type ScriptsRoot =
  | { readonly kind: "blank" }
  | { readonly kind: "invalid"; readonly issue: ScriptsRootIssue }
  | {
      readonly kind: "object";
      readonly version: "known" | "missing" | { readonly unknown: unknown };
    };

export function scriptsRootOf(source: string): ScriptsRoot {
  const read = rootOf(source);
  switch (read.kind) {
    case "blank":
      return { kind: "blank" };
    case "broken":
      return { kind: "invalid", issue: read.issue };
    case "object": {
      const versions = property(read.root, "version");
      const last = versions.at(-1)?.children?.[1];
      if (last === undefined) {
        return { kind: "object", version: "missing" };
      }
      const known =
        versions.length === 1 &&
        last.type === "string" &&
        KNOWN_VERSIONS.includes(last.value);
      if (known) return { kind: "object", version: "known" };
      const found = walked(last);
      return found === undefined
        ? { kind: "invalid", issue: { code: "too-deep" } }
        : { kind: "object", version: { unknown: found.value } };
    }
  }
}

function decoded(
  source: string,
  schema: typeof ScriptsConfigSchema,
  isKnown: Known,
): ScriptsConfigDecoded {
  const read = rootOf(source);
  if (read.kind === "blank") return { kind: "none" };
  if (read.kind === "broken") return brokenFile(read.issue);
  const { root } = read;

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

  // A section nested deeper than its value can be read: the file's one issue, as for nesting the parser cannot follow.
  const held = walked(section);
  if (held === undefined) return brokenFile({ code: "too-deep" });
  const parsed = schema.safeParse(held.value);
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

/** Where keys go first in an object, and the text that goes there, each of `keys` being a key with its value (`"id": <id>` for a section with no `id`). One place, one run of characters; nothing else of the file moves. */
function insertionOf(
  text: string,
  section: Node,
  keys: ReadonlyArray<string>,
): { at: number; run: string } {
  const open = section.offset;
  const first = section.children?.[0];
  if (first !== undefined) {
    if (hasBreak(text.slice(open + 1, first.offset))) {
      // The first key is on a later line: a line of its own after the brace's, indented as that key. A comment on the brace's line stays there, one above the key stays above it.
      const end = lineEnd(text, open);
      const indentation = indentationBefore(text, first.offset);
      return {
        at: end.at,
        run: keys.map((key) => `${end.break}${indentation}${key},`).join(""),
      };
    }
    return { at: first.offset, run: keys.map((key) => `${key}, `).join("") };
  }
  const close = open + section.length - 1;
  if (!hasBreak(text.slice(open + 1, close))) {
    return { at: open + 1, run: keys.join(", ") };
  }
  // Empty over several lines: one level deeper than the brace's line. The level is a tab when that line starts with one, else its own indentation, else two spaces.
  const end = lineEnd(text, open);
  const outer = lineIndentation(text, open);
  const unit = outer.startsWith("\t") ? "\t" : outer === "" ? "  " : outer;
  return {
    at: end.at,
    run: keys.map((key) => `${end.break}${outer}${unit}${key}`).join(","),
  };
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
    const { at, run } = insertionOf(body, section, [`"id": ${id}`]);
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

/** Where a new last key goes in an object: the place, what is written before and after the key, and, when the key gets a line of its own, that line's indentation and the break that ends the line before it. */
interface LastKeyPlace {
  readonly at: number;
  readonly before: string;
  readonly after: string;
  readonly line?: { readonly indentation: string; readonly break: string };
}

/** Where a new last key goes in an object. Nothing when a comment follows the last key and no comma does: the comment would come to follow the new key. */
function lastKeyPlace(text: string, object: Node): LastKeyPlace | undefined {
  const open = object.offset;
  const close = open + object.length - 1;
  const last = object.children?.at(-1);
  if (last === undefined) {
    if (!hasBreak(text.slice(open + 1, close))) {
      return { at: open + 1, before: "", after: "" };
    }
    // Empty over several lines: one level deeper than the brace's line, as an id is put there.
    const end = lineEnd(text, open);
    const outer = lineIndentation(text, open);
    const unit = outer.startsWith("\t") ? "\t" : outer === "" ? "  " : outer;
    const indentation = `${outer}${unit}`;
    return {
      at: end.at,
      before: `${end.break}${indentation}`,
      after: "",
      line: { indentation, break: end.break },
    };
  }
  const end = last.offset + last.length;
  const next = afterWhiteSpace(text, end);
  const comma = text[next] === "," ? next + 1 : undefined;
  if (!hasBreak(text.slice(end, close))) {
    // The closing brace is on the last key's line: the new key stays on it.
    if (comma !== undefined) return { at: comma, before: " ", after: "," };
    return text.slice(end, close).trim() === ""
      ? { at: end, before: ", ", after: "" }
      : undefined;
  }
  // A line of its own after the last key's, indented as that key's line.
  const indentation = lineIndentation(text, last.offset);
  if (comma !== undefined) {
    // The last key has a comma: the new one goes after that comma's line and takes a comma too. A comment on the line stays on it.
    const line = lineEnd(text, comma);
    return {
      at: line.at,
      before: `${line.break}${indentation}`,
      after: ",",
      line: { indentation, break: line.break },
    };
  }
  const line = lineEnd(text, end);
  if (text.slice(end, line.at).trim() !== "") return undefined;
  return {
    at: end,
    before: `,${line.break}${indentation}`,
    after: "",
    line: { indentation, break: line.break },
  };
}

/** Where a new last key goes in a section, and the text that goes there, `key` being the key with its value. */
function lastKeyInsertion(
  text: string,
  section: Node,
  key: string,
): { at: number; run: string } | undefined {
  const place = lastKeyPlace(text, section);
  return place === undefined
    ? undefined
    : { at: place.at, run: `${place.before}${key}${place.after}` };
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
    const { at, run } = insertionOf(body, entry, [`"id": ${id}`]);
    const edited = `${text.slice(0, mark + at)}${run}${text.slice(mark + at)}`;
    return isPullZoneIdRecordingOf(text, edited, index, name, id)
      ? edited
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What `withCreatedScript` writes: the id of a script that was just
 * created, or that `link` or the picker's offer records, and of the name,
 * the type and the linked pull zone those that are to be written. `schema` is the `$schema` of a file made new, and is
 * not read for a file that exists.
 *
 * The id is optional: a project recorded before any script exists (`bunny
 * scripts init`) is written with its name and its type alone. At least one
 * key is handed in, and a zone only with an id: a zone is a created
 * script's.
 */
export interface CreatedScript {
  readonly schema: string;
  readonly id?: number;
  readonly name?: string;
  readonly type?: NonNullable<ScriptsConfig["type"]>;
  readonly zone?: RecordedPullZone;
}

/** The types the edit writes: every value of the schema's `type`, as keys, so a type added to the schema does not compile until it is listed here. */
const CREATED_TYPES: Readonly<
  Record<NonNullable<ScriptsConfig["type"]>, true>
> = { standalone: true, middleware: true };

/** Whether what was handed in is something the edit writes: checked on the values, since a caller's types are not here at run time. */
function isCreated(created: CreatedScript): boolean {
  const { schema, id, name, type, zone } = created;
  if (typeof schema !== "string") return false;
  if (id !== undefined && !isId(id)) return false;
  if (
    id === undefined &&
    name === undefined &&
    type === undefined &&
    zone === undefined
  ) {
    return false;
  }
  if (name !== undefined && typeof name !== "string") return false;
  if (
    type !== undefined &&
    !(typeof type === "string" && Object.hasOwn(CREATED_TYPES, type))
  ) {
    return false;
  }
  if (zone === undefined) return true;
  if (id === undefined) return false;
  if (!isRecord(zone) || !isId(zone.id)) return false;
  return zone.name === undefined || typeof zone.name === "string";
}

/** The keys that go first in the section, each with its value, in the order they are written: the id, the name, the type, each when handed in. Strings as JSON writes them. */
const headKeys = (created: CreatedScript): string[] => [
  ...(created.id === undefined ? [] : [`"id": ${created.id}`]),
  ...(created.name === undefined
    ? []
    : [`"name": ${JSON.stringify(created.name)}`]),
  ...(created.type === undefined
    ? []
    : [`"type": ${JSON.stringify(created.type)}`]),
];

const zoneKey = (zone: RecordedPullZone): string =>
  `"pullZones": [${entryText(zone)}]`;

/** The section as a file made new holds it, and as the law expects it of every form: exactly the keys handed in. */
const createdSection = (created: CreatedScript): Record<string, unknown> => ({
  ...(created.id === undefined ? {} : { id: created.id }),
  ...(created.name === undefined ? {} : { name: created.name }),
  ...(created.type === undefined ? {} : { type: created.type }),
  ...(created.zone === undefined
    ? {}
    : {
        pullZones: [
          {
            id: created.zone.id,
            ...(created.zone.name === undefined
              ? {}
              : { name: created.zone.name }),
          },
        ],
      }),
});

/** Whether two values a JSON text can hold are the same, whatever order their keys were written in. */
function sameValue(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((element, index) => sameValue(element, right[index]))
    );
  }
  if (isRecord(left) || isRecord(right)) {
    if (!isRecord(left) || !isRecord(right)) return false;
    const keys = Object.keys(left);
    return (
      keys.length === Object.keys(right).length &&
      keys.every(
        (key) => Object.hasOwn(right, key) && sameValue(left[key], right[key]),
      )
    );
  }
  return left === right;
}

const sameList = (
  left: ReadonlyArray<string>,
  right: ReadonlyArray<string>,
): boolean =>
  left.length === right.length &&
  left.every((key, index) => key === right[index]);

/** A text as a pattern that matches it and nothing else. */
const literally = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether `edited` is `original` with two runs of characters inserted, the
 * first one `first` accepts and, after it, one `second` accepts; the two
 * may touch. As `isInsertionOf`, any reading that is two pure insertions of
 * the right forms will do.
 */
function isTwoInsertionsOf(
  original: string,
  edited: string,
  first: (run: string) => boolean,
  second: (run: string) => boolean,
): boolean {
  const added = edited.length - original.length;
  if (added < 2) return false;
  let prefix = 0;
  while (prefix < original.length && original[prefix] === edited[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < original.length &&
    original[original.length - 1 - suffix] ===
      edited[edited.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  for (let at = prefix; at >= 0 && at >= prefix - added; at -= 1) {
    for (let length = 1; length < added; length += 1) {
      if (!first(edited.slice(at, at + length))) continue;
      // What follows the first run is the rest of the original with one run inserted: its place is looked for as `isInsertionOf` looks for one.
      const rest = added - length;
      let shared = 0;
      while (
        at + shared < original.length &&
        original[at + shared] === edited[at + length + shared]
      ) {
        shared += 1;
      }
      for (let more = shared; more >= 0 && more >= shared - rest; more -= 1) {
        const from = at + length + more;
        if (
          suffix >= original.length - (at + more) &&
          second(edited.slice(from, from + rest))
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

/** The law for a file made new: the whole text, in its one form. */
function isNewFileOf(edited: string, created: CreatedScript): boolean {
  const after = decodeScriptsConfig(edited);
  if (after.kind !== "config") return false;
  // Strict JSON: a file made new has no comment and no trailing comma.
  const value: unknown = JSON.parse(edited);
  if (!isRecord(value) || !isRecord(value.scripts)) return false;
  if (!sameList(Object.keys(value), ["$schema", "version", "scripts"])) {
    return false;
  }
  if (value.$schema !== created.schema || value.version !== CURRENT_VERSION) {
    return false;
  }
  // Exactly the keys handed in, in the order they are written, the zone's two keys too: as JSON writes both, the two are the same text.
  if (
    JSON.stringify(value.scripts) !== JSON.stringify(createdSection(created))
  ) {
    return false;
  }
  // Two-space indented, one key a line, a line break at the end: read back and written again, it is the same text. A key written twice does not survive that.
  return edited === `${JSON.stringify(value, null, 2)}\n`;
}

/**
 * Whether `edited` is `original` with a created script recorded in it and
 * nothing else done. The law of `withCreatedScript`, held against edits
 * that function never makes. With `created` being, of the id, the name,
 * the type and the zone, those handed in (the id may be absent: a project
 * recorded with its name and type alone):
 *
 * - **A file made new** (`original` is nothing): `edited` is strict JSON
 *   whose root holds `$schema`, `version` and `scripts`, in that order and
 *   nothing else; the schema is the one handed in and the version the
 *   current one; the section holds exactly the keys handed in, in the
 *   order id, name, type, pullZones; two-space indented, one line break at
 *   the end.
 * - **A section added** (`original` is an object with no `scripts` key):
 *   `edited` decodes; its whole value is `original`'s with a `scripts`
 *   section of exactly the keys handed in, so a `version` or anything else
 *   that changed with it is no such edit; and `edited` is `original` with
 *   one run of characters inserted, `"scripts": { … }` with those keys in
 *   their order, at most one comma on each side and white space round it
 *   and between the keys.
 * - **A section filled** (`original` decodes to a section with no `id`,
 *   and with none of the keys handed in; an empty `pullZones` counts as
 *   none): `edited` decodes; its whole value is `original`'s with exactly
 *   the keys handed in added to the section; and `edited` is `original`
 *   with one run inserted that holds those of the id, the name and the
 *   type handed in, in that order, and, when a zone is handed in, a second
 *   run after it:
 *   `"pullZones": [<entry>]`, or the entry alone inside the list that was
 *   there and empty.
 *
 * In every form each value is written as JSON writes it: the id and the
 * zone's id as digits, each string as `JSON.stringify` gives it. No run
 * holds a comment or a key that was not handed in, and every byte outside
 * the runs is as it was.
 */
export function isCreatedScriptInsertionOf(
  original: string | undefined,
  edited: string,
  created: CreatedScript,
): boolean {
  try {
    if (!isCreated(created)) return false;
    if (original === undefined) return isNewFileOf(edited, created);

    const before = decodeScriptsConfig(original);
    const after = decodeScriptsConfig(edited);
    if (after.kind !== "config") return false;
    const was: unknown = fileValue(original);
    if (!isRecord(was)) return false;
    const head = headKeys(created).map(literally).join(`,${SPACE}`);
    const entry = created.zone === undefined ? "" : entryText(created.zone);
    const list = `"pullZones": \\[${literally(entry)}\\]`;

    if (before.kind === "none") {
      if (Object.hasOwn(was, "scripts")) return false;
      const expected = { ...was, scripts: createdSection(created) };
      if (!sameValue(fileValue(edited), expected)) return false;
      const keys =
        created.zone === undefined ? head : `${head},${SPACE}${list}`;
      const form = new RegExp(
        `^${SPACE}(?:,${SPACE})?"scripts": \\{${SPACE}${keys}${SPACE}\\}(?:${SPACE},)?${SPACE}$`,
      );
      return isInsertionOf(original, edited, (run) => form.test(run));
    }

    if (before.kind !== "config" || !isRecord(was.scripts)) return false;
    const held = before.value;
    if (held.id !== undefined) return false;
    if (created.name !== undefined && held.name !== undefined) return false;
    if (created.type !== undefined && held.type !== undefined) return false;
    const listed = held.pullZones;
    if (
      created.zone !== undefined &&
      listed !== undefined &&
      listed.length > 0
    ) {
      return false;
    }
    const expected = {
      ...was,
      scripts: { ...was.scripts, ...createdSection(created) },
    };
    if (!sameValue(fileValue(edited), expected)) return false;
    const first = new RegExp(`^${SPACE}${head},?${SPACE}$`);
    if (created.zone === undefined) {
      return isInsertionOf(original, edited, (run) => first.test(run));
    }
    const second =
      listed === undefined
        ? new RegExp(`^${SPACE}(?:,${SPACE})?${list}(?:${SPACE},)?${SPACE}$`)
        : new RegExp(`^${literally(entry)}$`);
    return isTwoInsertionsOf(
      original,
      edited,
      (run) => first.test(run),
      (run) => second.test(run),
    );
  } catch {
    return false;
  }
}

/** `text` with `run` put in at `at`, an offset of the text with no byte-order mark. */
const spliced = (text: string, at: number, run: string): string => {
  const mark = text.length - withoutMark(text).length;
  return `${text.slice(0, mark + at)}${run}${text.slice(mark + at)}`;
};

/** `text`, an object with no `scripts` key, with the section as its new last key; nothing when the key cannot be placed. Spread over lines where the root's keys are, on one line where they are not. */
function withSectionAdded(
  text: string,
  created: CreatedScript,
): string | undefined {
  const body = withoutMark(text);
  const root = parseTree(body, [], { allowTrailingComma: true });
  if (root === undefined || root.type !== "object") return undefined;
  const place = lastKeyPlace(body, root);
  if (place === undefined) return undefined;
  const keys = [
    ...headKeys(created),
    ...(created.zone === undefined ? [] : [zoneKey(created.zone)]),
  ];
  let section: string;
  if (place.line === undefined) {
    section = `"scripts": { ${keys.join(", ")} }`;
  } else {
    // One level deeper than the section's own line: a tab when that line starts with one, else its own indentation, else two spaces.
    const { indentation, break: end } = place.line;
    const unit = indentation.startsWith("\t")
      ? "\t"
      : indentation === ""
        ? "  "
        : indentation;
    const lines = keys.map((key) => `${end}${indentation}${unit}${key}`);
    section = `"scripts": {${lines.join(",")}${end}${indentation}}`;
  }
  return spliced(text, place.at, `${place.before}${section}${place.after}`);
}

/** `text`, which decodes to a section, with the keys handed in put into it; nothing when one cannot be placed. */
function withSectionFilled(
  text: string,
  created: CreatedScript,
): string | undefined {
  const section = sectionOf(withoutMark(text));
  if (section === undefined) return undefined;
  // The id, the name and the type first, where `recordScriptId` puts an id.
  const head = insertionOf(withoutMark(text), section, headKeys(created));
  const headed = spliced(text, head.at, head.run);
  if (created.zone === undefined) return headed;
  // Then the zone, on the text that has the first run, where `recordPullZone` puts one: a new last key, or the entry inside a list that is there and empty.
  const body = withoutMark(headed);
  const filled = sectionOf(body);
  if (filled === undefined) return undefined;
  const list = property(filled, "pullZones")[0]?.children?.[1];
  const insertion =
    list === undefined
      ? lastKeyInsertion(body, filled, zoneKey(created.zone))
      : list.type === "array" && (list.children ?? []).length === 0
        ? { at: list.offset + 1, run: entryText(created.zone) }
        : undefined;
  return insertion === undefined
    ? undefined
    : spliced(headed, insertion.at, insertion.run);
}

/**
 * A `bunny.jsonc` with a script that was just created, or that `link` or
 * the picker's offer records, recorded in it: the id, and of the name, the type and the
 * linked pull zone those handed in.
 * With no id, the name and the type alone: a project recorded before its
 * script exists. One of three edits, by what `text` is:
 *
 * - **nothing** (no file): the whole text of a new file, `$schema` then
 *   `version` then `scripts`, two-space indented, with a line break at the
 *   end;
 * - **an object with no `scripts` key**: the section, as the root's new
 *   last key, spread over lines where the root's keys are. The file's
 *   `version` is not touched, so a file whose version is missing, unknown
 *   or written twice takes no section;
 * - **a section with no `id`**: the id, the name and the type go first in
 *   the section, where `recordScriptId` puts an id, and the zone goes
 *   where `recordPullZone` puts one: `"pullZones": [<entry>]` as the last
 *   key, or the entry alone inside a list that is there and empty.
 *
 * Nothing when that cannot be done: the text is blank or does not decode;
 * the section has an `id`, or one of the keys handed in (a `pullZones`
 * with entries, for a zone); what was handed in is not something a section
 * can hold (no key at all, or a zone without an id among them); or a place
 * an insertion would go cannot be used (a comment
 * after the last key on its line, a comment an insertion would land in).
 * Whether it can be done does not depend on the values handed in, and
 * where it can be done for some keys it can for every part of them that
 * has the id.
 *
 * No formatter runs on a file that exists: comments, line ends, a
 * byte-order mark and every other byte are as they were. Strings are
 * written as JSON writes them. What it answers always satisfies
 * `isCreatedScriptInsertionOf`: it checks, so no caller has to. Never
 * throws.
 */
export function withCreatedScript(
  text: string | undefined,
  created: CreatedScript,
): string | undefined {
  try {
    if (!isCreated(created)) return undefined;
    let edited: string | undefined;
    if (text === undefined) {
      edited = `${JSON.stringify(
        {
          $schema: created.schema,
          version: CURRENT_VERSION,
          scripts: createdSection(created),
        },
        null,
        2,
      )}\n`;
    } else {
      const decoded = decodeScriptsConfig(text);
      edited =
        decoded.kind === "none"
          ? withSectionAdded(text, created)
          : decoded.kind === "config"
            ? withSectionFilled(text, created)
            : undefined;
    }
    return edited !== undefined &&
      isCreatedScriptInsertionOf(text, edited, created)
      ? edited
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The kinds of the scanner's tokens the walks over a template's records
 * look for. The parser declares them in a `const enum`, which a build that
 * compiles each file alone cannot read: these are its values.
 */
const COMMA_TOKEN = 5;
const LINE_COMMENT = 12;
const BLOCK_COMMENT = 13;
const END_OF_FILE = 17;

/** One token of a text, with where it starts and ends. */
interface Token {
  readonly kind: number;
  readonly offset: number;
  readonly end: number;
}

/** Every token of a text, white space, line breaks, commas and comments among them. One pass of the scanner, which never recurses. */
function tokensOf(text: string): ReadonlyArray<Token> {
  const scanner = createScanner(text, false);
  const tokens: Token[] = [];
  let kind: number = scanner.scan();
  while (kind !== END_OF_FILE) {
    const offset = scanner.getTokenOffset();
    tokens.push({ kind, offset, end: offset + scanner.getTokenLength() });
    kind = scanner.scan();
  }
  return tokens;
}

const isComment = (token: Token): boolean =>
  token.kind === LINE_COMMENT || token.kind === BLOCK_COMMENT;

/** The texts of a text's comments, in order. */
const commentsOf = (text: string): ReadonlyArray<string> =>
  tokensOf(text)
    .filter(isComment)
    .map((token) => text.slice(token.offset, token.end));

/** Whether a line break is anywhere in `text` between `from` and `to`. */
const breakBetween = (text: string, from: number, to: number): boolean =>
  hasBreak(text.slice(Math.min(from, to), Math.max(from, to)));

/**
 * Whether a comment is beside a key of `object`, so that taking the key
 * out would take the comment with it or leave it saying something of a key
 * that is gone. A comment is beside the key when it is:
 *
 * - inside the key or its value;
 * - after the value and before the comma that follows it, or after that
 *   comma on its line; for the last key, after the value on its line;
 * - before the key and after the comma before it (the opening brace, for
 *   the first key), on a line of its own or on the key's line: a comment on
 *   the line of that comma or brace is the key's before it.
 */
function hasCommentBeside(
  text: string,
  tokens: ReadonlyArray<Token>,
  object: Node,
  key: Node,
): boolean {
  const siblings = object.children ?? [];
  const index = siblings.indexOf(key);
  const start = key.offset;
  const end = key.offset + key.length;
  const previous = siblings[index - 1];
  const next = siblings[index + 1];
  const from =
    previous === undefined
      ? object.offset + 1
      : previous.offset + previous.length;
  const until =
    next === undefined ? object.offset + object.length - 1 : next.offset;
  const near = tokens.filter(
    (token) => token.offset >= from && token.offset < until,
  );
  const commaBefore = near.find(
    (token) => token.kind === COMMA_TOKEN && token.offset < start,
  );
  const anchor = commaBefore?.offset ?? object.offset;
  const commaAfter = near.find(
    (token) => token.kind === COMMA_TOKEN && token.offset >= end,
  );
  return near.filter(isComment).some((comment) => {
    if (comment.offset >= start && comment.offset < end) return true;
    if (comment.offset < start) {
      return breakBetween(text, anchor, comment.offset);
    }
    if (commaAfter !== undefined && comment.offset < commaAfter.offset) {
      return true;
    }
    const after = commaAfter?.offset ?? end;
    return !breakBetween(text, after, comment.offset);
  });
}

/** Where a key of a template's records is in a text's root, found again on every text an edit makes: the object that holds it and the key's node. */
type Locate = (
  root: Node,
) => { readonly object: Node; readonly key: Node } | undefined;

/** The one `scripts` section of a root, when it is an object. */
const sectionNode = (root: Node): Node | undefined => {
  const section = property(root, "scripts")[0]?.children?.[1];
  return section?.type === "object" ? section : undefined;
};

/** A key of the section itself, found by its decoded name, as `property` finds every key. */
const sectionKey =
  (name: string): Locate =>
  (root) => {
    const object = sectionNode(root);
    const key = object === undefined ? undefined : property(object, name)[0];
    return object === undefined || key === undefined
      ? undefined
      : { object, key };
  };

/** `scripts.assets.binding`, when `assets` is an object. */
const assetsBinding: Locate = (root) => {
  const section = sectionNode(root);
  const assets =
    section === undefined
      ? undefined
      : property(section, "assets")[0]?.children?.[1];
  if (assets?.type !== "object") return undefined;
  const key = property(assets, "binding")[0];
  return key === undefined ? undefined : { object: assets, key };
};

/** A run of characters taken out of a text: from `from` up to `to`, which is not taken. Offsets of the whole text, a byte-order mark included. */
export interface TextSpan {
  readonly from: number;
  readonly to: number;
}

/** The offset in the first text of the character at `offset` of a text made of it by taking out `removed` (offsets of the first text, in order). */
const offsetBefore = (
  offset: number,
  removed: ReadonlyArray<TextSpan>,
): number => {
  let at = offset;
  for (const span of removed) {
    if (span.from > at) break;
    at += span.to - span.from;
  }
  return at;
};

/** `spans` with `span` among them, in order, those that meet or touch made one. */
const withSpan = (
  spans: ReadonlyArray<TextSpan>,
  span: TextSpan,
): ReadonlyArray<TextSpan> => {
  const sorted = [...spans, span].sort((a, b) => a.from - b.from);
  const merged: TextSpan[] = [];
  for (const each of sorted) {
    const last = merged.at(-1);
    if (last !== undefined && each.from <= last.to) {
      merged[merged.length - 1] = {
        from: last.from,
        to: Math.max(last.to, each.to),
      };
    } else {
      merged.push(each);
    }
  }
  return merged;
};

/**
 * `body` (a text with no byte-order mark whose root is an object with one
 * `scripts` section, an object with no key written twice) with the keys
 * of a template's records taken out: `scripts.id`, `scripts.pullZones`,
 * `scripts.assets.binding`, and `scripts.name` when `withName`. Each goes
 * as `removeScriptId` takes an id out: the property, the comma that goes
 * with it, and its line when it has one to itself. The keys are taken out
 * last first, each found again on the text the one before left.
 *
 * `comment` when a comment is beside one of them, or sits where its comma
 * would go: nothing is taken out then.
 */
function strippedBody(
  body: string,
  withName: boolean,
):
  | { readonly body: string; readonly spans: ReadonlyArray<TextSpan> }
  | "comment"
  | undefined {
  const root = parseTree(body, [], { allowTrailingComma: true });
  if (root === undefined) return undefined;
  const locators = [
    sectionKey("id"),
    sectionKey("pullZones"),
    assetsBinding,
    ...(withName ? [sectionKey("name")] : []),
  ];
  const tokens = tokensOf(body);
  const found = locators.flatMap((locate) => {
    const at = locate(root);
    return at === undefined ? [] : [{ locate, at }];
  });
  if (
    found.some(({ at }) => hasCommentBeside(body, tokens, at.object, at.key))
  ) {
    return "comment";
  }
  found.sort((a, b) => b.at.key.offset - a.at.key.offset);
  let text = body;
  let spans: ReadonlyArray<TextSpan> = [];
  for (const { locate } of found) {
    const current = parseTree(text, [], { allowTrailingComma: true });
    const at = current === undefined ? undefined : locate(current);
    if (at === undefined) return undefined;
    const span = removalOf(text, at.object, at.key);
    if (span === undefined) return "comment";
    spans = withSpan(spans, {
      from: offsetBefore(span.from, spans),
      to: offsetBefore(span.to - 1, spans) + 1,
    });
    text = `${text.slice(0, span.from)}${text.slice(span.to)}`;
  }
  return { body: text, spans };
}

/** Why the records of a template cannot be taken out of a text. */
export type TemplateRecordsBlock =
  /** A comment is beside one of the keys, or where its comma would go. */
  | { readonly kind: "comment" }
  /** A key of the section, or of an object or a list element in it, is written twice: the decoder's own issue for it. */
  | {
      readonly kind: "key-twice";
      readonly issue: Extract<ScriptsConfigIssue, { code: "duplicate-key" }>;
    }
  /** The file has `scripts` twice. */
  | { readonly kind: "scripts-twice" }
  /** A value of the records is nested deeper than it can be walked. */
  | { readonly kind: "too-deep" };

/**
 * The records a template's `bunny.jsonc` holds of its own account, read
 * leniently: from every `scripts` section the file writes, whether or not
 * it decodes, and from every time a key is written. Each value is the
 * file's own, as written: escape it before printing.
 */
export interface TemplateRecords {
  /** What the last `scripts` key holds: none, an object, or something else. */
  readonly section: "absent" | "object" | "not-object";
  /** Every `scripts.id`. */
  readonly ids: ReadonlyArray<unknown>;
  /** How many `scripts.pullZones` keys there are. */
  readonly zoneLists: number;
  /** How many zones they list, together: the elements of each list, and one for a value that is not a list. */
  readonly zones: number;
  /** Every `scripts.assets.binding`, in every `assets` that is an object. */
  readonly bindings: ReadonlyArray<unknown>;
  /** Every `scripts.name`. */
  readonly names: ReadonlyArray<unknown>;
  /** Why the records cannot be taken out, when they cannot. */
  readonly blocked?: TemplateRecordsBlock;
  /** Whether a comment is beside `scripts.name`, so that the name cannot be taken out though the records can. False when the records cannot be, or there is no name. */
  readonly nameCommented: boolean;
}

/**
 * The records a template's `bunny.jsonc` holds of its account, and what
 * blocks taking them out, or nothing when the text is not a JSONC object
 * (blank, broken, or another value).
 *
 * The keys are reached by the section's fixed paths alone, through
 * `property` at each level, so a key is matched by its decoded name: an
 * escaped `"id"` is `id`. A value is read only through `walked`; a key
 * written twice is found by the decoder's own check. Nothing here recurses
 * over the file's nodes. A stack that overflows is `too-deep`; nothing
 * else is caught.
 */
export function templateRecordsOf(text: string): TemplateRecords | undefined {
  const empty = {
    ids: [],
    zoneLists: 0,
    zones: 0,
    bindings: [],
    names: [],
    nameCommented: false,
  };
  try {
    const read = rootOf(text);
    if (read.kind !== "object") return undefined;
    const sections = property(read.root, "scripts");
    const last = sections.at(-1)?.children?.[1];
    const section =
      last === undefined
        ? "absent"
        : last.type === "object"
          ? "object"
          : "not-object";
    let deep = false;
    const walkedValue = (node: Node | undefined): unknown => {
      if (node === undefined) return undefined;
      const held = walked(node);
      if (held === undefined) deep = true;
      return held?.value;
    };
    const ids: unknown[] = [];
    const bindings: unknown[] = [];
    const names: unknown[] = [];
    let zoneLists = 0;
    let zones = 0;
    for (const each of sections) {
      const object = each.children?.[1];
      if (object?.type !== "object") continue;
      // A section nested deeper than its value can be walked: what blocks it, as the decoder finds it.
      if (walked(object) === undefined) deep = true;
      for (const key of property(object, "id"))
        ids.push(walkedValue(key.children?.[1]));
      for (const key of property(object, "name")) {
        names.push(walkedValue(key.children?.[1]));
      }
      for (const key of property(object, "pullZones")) {
        const list = key.children?.[1];
        zoneLists += 1;
        zones += list?.type === "array" ? (list.children ?? []).length : 1;
      }
      for (const key of property(object, "assets")) {
        const assets = key.children?.[1];
        if (assets?.type !== "object") continue;
        for (const binding of property(assets, "binding")) {
          bindings.push(walkedValue(binding.children?.[1]));
        }
      }
    }
    const held = { section, ids, zoneLists, zones, bindings, names } as const;
    if (sections.length > 1) {
      return {
        ...held,
        blocked: { kind: "scripts-twice" },
        nameCommented: false,
      };
    }
    const twice =
      last?.type === "object"
        ? duplicates(last, "scripts", knownByTable)[0]
        : undefined;
    if (twice !== undefined && twice.code === "duplicate-key") {
      return {
        ...held,
        blocked: { kind: "key-twice", issue: twice },
        nameCommented: false,
      };
    }
    if (deep) {
      return { ...held, blocked: { kind: "too-deep" }, nameCommented: false };
    }
    if (section !== "object") return { ...held, nameCommented: false };
    const body = withoutMark(text);
    if (strippedBody(body, false) === "comment") {
      return { ...held, blocked: { kind: "comment" }, nameCommented: false };
    }
    return {
      ...held,
      nameCommented: names.length > 0 && strippedBody(body, true) === "comment",
    };
  } catch (cause) {
    if (cause instanceof RangeError) {
      return { ...empty, section: "object", blocked: { kind: "too-deep" } };
    }
    throw cause;
  }
}

/** A text with a template's records taken out, and the runs that were taken out of it, in order. */
export interface TemplateRecordsRemoved {
  readonly text: string;
  readonly spans: ReadonlyArray<TextSpan>;
}

/** A section's value with a template's records taken out: `id`, `pullZones`, `assets.binding`, and `name` unless it is the text `keep.name`. */
function apartFromRecords(
  value: unknown,
  keep: { readonly name?: string },
): unknown {
  if (!isRecord(value)) return value;
  const { id: _id, pullZones: _pullZones, name, ...rest } = value;
  const section: Record<string, unknown> = { ...rest };
  if (
    Object.hasOwn(value, "name") &&
    typeof name === "string" &&
    name === keep.name
  ) {
    section.name = name;
  }
  if (isRecord(section.assets)) {
    const { binding: _binding, ...assets } = section.assets;
    section.assets = assets;
  }
  return section;
}

/** Whether a text names no record of an account in any `scripts` it writes, by the lenient reader, and none where the decoder reads its section. */
const namesNoRecord = (text: string): boolean => {
  const read = templateRecordsOf(text);
  if (
    read === undefined ||
    read.ids.length > 0 ||
    read.zoneLists > 0 ||
    read.bindings.length > 0
  ) {
    return false;
  }
  const decoded = decodeScriptsConfig(text);
  return (
    decoded.kind !== "config" ||
    (decoded.value.id === undefined &&
      decoded.value.pullZones === undefined &&
      decoded.value.assets?.binding === undefined)
  );
};

/**
 * Whether `removed` is `original` with a template's records taken out and
 * nothing else done. The law of `withoutTemplateRecords`, held against
 * edits that function never makes:
 *
 * - `original` is a JSONC object with at most one `scripts`, which, when
 *   there, is an object in which no key is written twice;
 * - `removed.text` is `original` with exactly the runs `removed.spans`
 *   says taken out (in order, apart, none empty, each inside the section:
 *   none at all when there is no section), and every comment of
 *   `original` is in it, in order;
 * - its section's value is `original`'s without `id`, `pullZones` and
 *   `assets.binding`, and without `name` unless that is the text
 *   `keep.name`. Only the section is walked: a value nested deep elsewhere
 *   in the file is neither read nor compared, and is kept by the spans;
 * - it names no record of an account: none in any `scripts` it writes, by
 *   the lenient reader, and none where the decoder reads its section.
 */
export function isTemplateRecordsRemovalOf(
  original: string,
  removed: TemplateRecordsRemoved,
  keep: { readonly name?: string },
): boolean {
  try {
    const read = rootOf(original);
    if (read.kind !== "object") return false;
    const sections = property(read.root, "scripts");
    if (sections.length > 1) return false;
    const section = sections[0]?.children?.[1];
    if (
      section !== undefined &&
      (section.type !== "object" ||
        duplicates(section, "scripts", knownByTable).length > 0)
    ) {
      return false;
    }
    const mark = original.length - withoutMark(original).length;
    // Where the section's value is in `original`; nothing may be taken out of the file outside it.
    const inside =
      section === undefined
        ? undefined
        : {
            from: mark + section.offset,
            to: mark + section.offset + section.length,
          };
    let at = 0;
    let edited = "";
    for (const span of removed.spans) {
      if (
        inside === undefined ||
        !Number.isSafeInteger(span.from) ||
        !Number.isSafeInteger(span.to) ||
        span.from < at ||
        span.to <= span.from ||
        span.from < inside.from ||
        span.to > inside.to
      ) {
        return false;
      }
      edited += original.slice(at, span.from);
      at = span.to;
    }
    edited += original.slice(at);
    if (edited !== removed.text) return false;
    if (
      !sameList(
        commentsOf(withoutMark(original)),
        commentsOf(withoutMark(edited)),
      )
    ) {
      return false;
    }
    if (section !== undefined) {
      const root = parseTree(withoutMark(edited), [], {
        allowTrailingComma: true,
      });
      const after = root === undefined ? undefined : sectionNode(root);
      const before = walked(section);
      const now = after === undefined ? undefined : walked(after);
      if (
        before === undefined ||
        now === undefined ||
        !sameValue(now.value, apartFromRecords(before.value, keep))
      ) {
        return false;
      }
    }
    return namesNoRecord(edited);
  } catch {
    return false;
  }
}

/**
 * `text` with a template's records of its account taken out: every
 * `scripts.id`, `scripts.pullZones` and `scripts.assets.binding`, and
 * `scripts.name` unless it is the text `keep.name`. A new project keeps
 * nothing that names the template's script or zones, and is named after
 * its own directory.
 *
 * It works on a root and one `scripts`, both objects, whether or not the
 * section decodes. Each key goes in one deletion, with its comma and, when
 * it has one to itself, its line; every other byte stays. A text with no
 * section is answered as it is, with no span.
 *
 * Nothing when that cannot be done: the text is not a JSONC object;
 * `scripts` is written twice or is not an object; a key of the section is
 * written twice, as the decoder reports it, in `assets` and in the
 * `pullZones` elements too; a comment is beside a key to take out, or
 * where its comma would go; the name is nested too deep to compare. What
 * it answers always satisfies `isTemplateRecordsRemovalOf`: it checks, so
 * no caller has to. Never throws.
 */
export function withoutTemplateRecords(
  text: string,
  keep: { readonly name?: string },
): TemplateRecordsRemoved | undefined {
  try {
    const read = rootOf(text);
    if (read.kind !== "object") return undefined;
    const sections = property(read.root, "scripts");
    if (sections.length > 1) return undefined;
    const section = sections[0]?.children?.[1];
    if (section === undefined) return { text, spans: [] };
    if (section.type !== "object") return undefined;
    if (duplicates(section, "scripts", knownByTable).length > 0) {
      return undefined;
    }
    const name = property(section, "name")[0]?.children?.[1];
    let withName = false;
    if (name !== undefined) {
      const held = walked(name);
      if (held === undefined) return undefined;
      withName = !(typeof held.value === "string" && held.value === keep.name);
    }
    const mark = text.length - withoutMark(text).length;
    const stripped = strippedBody(withoutMark(text), withName);
    if (stripped === undefined || stripped === "comment") return undefined;
    const removed = {
      text: `${text.slice(0, mark)}${stripped.body}`,
      spans: stripped.spans.map((span) => ({
        from: span.from + mark,
        to: span.to + mark,
      })),
    };
    return isTemplateRecordsRemovalOf(text, removed, keep)
      ? removed
      : undefined;
  } catch {
    return undefined;
  }
}
