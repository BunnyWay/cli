/**
 * Searches the fixtures and every snapshot for the literals of a
 * recording session: the key, the secret values, the domain, the account
 * e-mail, the throwaway script's deployment key.
 *
 * Each literal is searched plain, URL-encoded and base64-encoded. The output
 * names a literal by its line number in the list and its length, never by its
 * text. Exit code 1 when any count is not 0.
 *
 *   bun packages/cli/test/snapshots/conformance/literal-search.ts <literals-file>
 *
 * The list is one literal per line, in a file outside any git repository.
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { insideGitWorkTree, insideOwnTree } from "./outside-repo.ts";
import { scannedFiles } from "./scan.ts";

export interface LiteralCount {
  /** 1-based position in the list. */
  index: number;
  length: number;
  /** Occurrences across every form and every text. */
  count: number;
  /** Too short to search without matching by accident; counted as found. */
  tooShort: boolean;
}

/** Below this, a plain search matches ordinary text. */
export const DEFAULT_MIN_LITERAL = 6;
/** Below this, an encoded form is too short to mean anything. */
const MIN_ENCODED = 8;

/**
 * The base64 text a literal produces at each of the three byte alignments it
 * can have inside a longer encoded string, trimmed to the characters that
 * depend on the literal alone.
 */
export function base64Forms(literal: string): string[] {
  const bytes = new TextEncoder().encode(literal);
  const forms: string[] = [];
  for (let offset = 0; offset < 3; offset++) {
    const padded = new Uint8Array(offset + bytes.length);
    padded.set(bytes, offset);
    let encoded = Buffer.from(padded).toString("base64").replace(/=+$/, "");
    // Characters that also carry bits of the bytes before or after.
    encoded = encoded.slice(offset === 0 ? 0 : offset + 1);
    if ((offset + bytes.length) % 3 !== 0) encoded = encoded.slice(0, -1);
    forms.push(encoded, encoded.replaceAll("+", "-").replaceAll("/", "_"));
  }
  return forms;
}

function occurrences(haystack: string, needle: string): number {
  if (needle === "") return 0;
  let count = 0;
  let from = haystack.indexOf(needle);
  while (from !== -1) {
    count += 1;
    from = haystack.indexOf(needle, from + 1);
  }
  return count;
}

/** How often one literal occurs in a text, in any of its forms. */
export function countLiteral(haystack: string, literal: string): number {
  const lower = haystack.toLowerCase();
  // Plain and URL-encoded, whatever the case: a hostname may be upper-cased.
  const encoded = encodeURIComponent(literal);
  const escaped = JSON.stringify(literal).slice(1, -1);
  const plain = new Set([
    literal.toLowerCase(),
    encoded.toLowerCase(),
    encoded.replaceAll("%20", "+").toLowerCase(),
    // Encoded twice: a URL carried inside a query value.
    encodeURIComponent(encoded).toLowerCase(),
    // As a JSON string writes it, with and without the optional `\/`.
    escaped.toLowerCase(),
    escaped.replaceAll("/", "\\/").toLowerCase(),
    // The bytes in hexadecimal, either case.
    Buffer.from(literal, "utf8").toString("hex"),
  ]);
  let count = 0;
  for (const needle of plain) count += occurrences(lower, needle);
  for (const needle of new Set(base64Forms(literal))) {
    if (needle.length >= MIN_ENCODED) count += occurrences(haystack, needle);
  }
  return count;
}

export function searchLiterals(
  literals: ReadonlyArray<string>,
  texts: ReadonlyArray<string>,
  minLength: number = DEFAULT_MIN_LITERAL,
): LiteralCount[] {
  return literals.map((literal, position) => {
    const tooShort = literal.length < minLength;
    const count = tooShort
      ? 0
      : texts.reduce((sum, text) => sum + countLiteral(text, literal), 0);
    return { index: position + 1, length: literal.length, count, tooShort };
  });
}

const SNAPSHOTS = join(import.meta.dir, "..");

/** The scripting package's test fixtures: the fake API's seed and handler, and the account as the model reads it. */
const FIXTURES = join(SNAPSHOTS, "../../../scripting/src/testing");

/**
 * Everything the search reads: what the scan reads, and the places a value
 * from a recording gets written back by hand, the scripting package's test
 * fixtures and the scenarios.
 */
export function searchedFiles(): string[] {
  const files = [
    ...scannedFiles(),
    join(FIXTURES, "fake-api", "seed.ts"),
    join(FIXTURES, "fake-api", "handler.ts"),
    join(FIXTURES, "account.ts"),
  ];
  const scenarios = join(SNAPSHOTS, "scenarios");
  if (existsSync(scenarios)) {
    const glob = new Bun.Glob("**/*");
    for (const name of glob.scanSync({ cwd: scenarios, onlyFiles: true })) {
      files.push(join(scenarios, name));
    }
  }
  return [...new Set(files)].filter((file) => existsSync(file)).sort();
}

async function main(argv: string[]): Promise<number> {
  const [path] = argv;
  if (!path) {
    console.error("Usage: literal-search.ts <literals-file>");
    return 1;
  }
  if (insideGitWorkTree(resolve(path)) || insideOwnTree(resolve(path))) {
    console.error("The literal list must be outside any git repository.");
    return 1;
  }
  const literals = (await Bun.file(path).text())
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (literals.length === 0) {
    console.error("The literal list is empty.");
    return 1;
  }
  const files = searchedFiles();
  const texts = await Promise.all(files.map((file) => Bun.file(file).text()));
  const counts = searchLiterals(literals, texts);
  let failed = false;
  for (const entry of counts) {
    if (entry.tooShort) {
      failed = true;
      console.log(
        `literal ${entry.index} (length ${entry.length}): not searched, shorter than ${DEFAULT_MIN_LITERAL} characters`,
      );
      continue;
    }
    if (entry.count > 0) failed = true;
    console.log(
      `literal ${entry.index} (length ${entry.length}): ${entry.count}`,
    );
  }
  console.log(
    `${literals.length} literals searched in ${files.length} files: ${failed ? "FOUND, or not searched" : "every count is 0"}.`,
  );
  return failed ? 1 : 0;
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}
