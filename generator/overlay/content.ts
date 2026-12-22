/**
 * Reading the overlay's content: the long tables and templates a product
 * hands its handlers as `args` (Dockerfiles, DNS presets, client configs,
 * code snippets), kept as plain files under `content/<product>/` so a
 * product team edits them without TypeScript. A table is JSONC (comments
 * allowed); a template is a file of its own, named from the table.
 *
 * What a table holds is checked where it's used: the handler's Schema in
 * `@bunny.net/domain` decodes it (`objects.test.ts` decodes every action's
 * `args`), and the product's tests render it.
 *
 * Owned by the CLI team.
 */
import { readFileSync } from "node:fs";
import { type ParseError, parse, printParseErrorCode } from "jsonc-parser";

const CONTENT = new URL("./content/", import.meta.url);

/** A content file's text, without its final newline: `readText("database/quickstart/go.go")`. */
export const readText = (path: string) => readFileSync(new URL(path, CONTENT), "utf8").replace(/\r?\n$/, "");

/** A content file's lines. */
export const readLines = (path: string) => readText(path).split(/\r?\n/);

/** A JSONC table, failing with the file and what's wrong where. */
export function readTable<A>(path: string): A {
  const errors: Array<ParseError> = [];
  const value = parse(readText(path), errors, { allowTrailingComma: true });
  if (errors.length > 0) {
    const problems = errors.map((error) => `${printParseErrorCode(error.error)} at offset ${error.offset}`);
    throw new Error(`generator/overlay/content/${path}: ${problems.join(", ")}`);
  }
  return value as A;
}
