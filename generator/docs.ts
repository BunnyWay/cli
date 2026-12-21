/**
 * Write docs/reference from the IR: a second consumer next to the CLI and
 * the MCP server, reading nothing but `@bunny.net/ir`. Runs after
 * generate.ts, since it reads the new IR.
 */
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { ir } from "@bunny.net/ir/data";
import { renderReference } from "./reference.ts";

const OUT = new URL("../docs/reference/", import.meta.url);
const pages = renderReference(ir);

await mkdir(OUT, { recursive: true });
// A group that's gone takes its page with it.
for (const file of await readdir(OUT)) {
  if (file.endsWith(".md") && !(file in pages)) await rm(new URL(file, OUT));
}
for (const [file, text] of Object.entries(pages)) await writeFile(new URL(file, OUT), text);
console.error(`Generated docs/reference: ${Object.keys(pages).length} pages`);
