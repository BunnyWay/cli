/**
 * The whole generator, in memory, over the pinned specs and the overlay:
 * every check passes, and what it generates is what's committed. A change
 * to the overlay or the generator that forgets `pnpm generate` fails here.
 */
import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { generate } from "./generate.ts";
import { readSpecs } from "./specs.ts";

test("the specs and overlay generate the committed IR and files", async () => {
  const generated = generate(await readSpecs());
  expect(generated.files.length).toBe(5);
  for (const [url, text] of generated.files) {
    expect(text, `${url.pathname} is stale: run pnpm generate`).toBe(await readFile(url, "utf8"));
  }
  expect(generated.messages.at(-1)).toMatch(/^Generated IR v\d+: \d+ commands in \d+ groups/);
});

test("a failing check stops generation with its message", async () => {
  const specs = await readSpecs();
  const core = specs.find((each) => each.client === "core");
  if (!core) throw new Error("no core spec");
  // Drop every operation's id under one path: the spec no longer names it, and nothing hides it.
  const [path, item] = Object.entries(core.spec.paths)[0] as [string, Record<string, { operationId: string }>];
  for (const operation of Object.values(item)) if (typeof operation === "object") operation.operationId = "";
  expect(() => generate(specs)).toThrow(`core: ${Object.keys(item)[0]?.toUpperCase()} ${path} has no operationId`);
});
