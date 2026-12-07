import {
  createScanner,
  getNodeValue,
  type Node,
  type ParseError,
  parseTree,
} from "jsonc-parser";
import {
  KNOWN_VERSIONS,
  type ScriptsConfig,
  ScriptsConfigSchema,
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
  /** A key written twice: the parser would keep the last and say nothing. `path` is the key when the schema knows it; for one it does not know, `path` is the object it is in and `key` its name, the file's own text: escape it before printing. */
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
 */
export const SCRIPTS_EXPECTED: Readonly<Record<string, string>> = {
  scripts: "an object",
  "scripts.id": "a positive whole number",
  "scripts.main": "a path, as text",
  "scripts.engine": "an object",
  "scripts.engine.kind": '"bunny-deno"',
  "scripts.engine.compatibilityDate": "a date, YYYY-MM-DD",
};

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

/** Keys written twice in an object, and in every object below it. */
function duplicates(object: Node, path: string): ScriptsConfigIssue[] {
  const issues: ScriptsConfigIssue[] = [];
  const seen = new Set<string>();
  const reported = new Set<string>();
  for (const child of object.children ?? []) {
    const key = child.children?.[0]?.value;
    const value = child.children?.[1];
    if (typeof key !== "string") continue;
    // The path names a key the schema knows, or the parent: an unknown key's name stays out of it.
    const known = `${path}.${key}` in SCRIPTS_EXPECTED;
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
      for (const issue of duplicates(value, at)) issues.push(issue);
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
    for (const issue of duplicates(section, "scripts")) issues.push(issue);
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

  const parsed = ScriptsConfigSchema.safeParse(getNodeValue(section));
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const path = ["scripts", ...issue.path].join(".");
      if (issue.code === "unrecognized_keys") {
        for (const key of issue.keys) {
          issues.push({ code: "unknown-key", path, key });
        }
      } else {
        issues.push({
          code: "invalid",
          path,
          expected: SCRIPTS_EXPECTED[path] ?? "another value",
        });
      }
    }
  }
  if (parsed.success && issues.length === 0) {
    return { kind: "config", value: parsed.data };
  }
  return { kind: "invalid", of: "section", issues };
}
