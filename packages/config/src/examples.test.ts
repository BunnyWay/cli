// The repo's examples: each bunny.jsonc is valid for the config the CLI reads today, in every environment.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { Effect, Exit } from "effect";
import { describe, expect, test } from "vitest";
import { type BunnyConfig, parseConfig, resolveEnvironment } from "./config.ts";
import { declarations } from "./declarations.ts";

const EXAMPLES = join(import.meta.dirname, "../../../examples");

const examples = (await readdir(EXAMPLES, { withFileTypes: true }))
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

describe("examples", () => {
  test("there are some", () => {
    expect(examples.length).toBeGreaterThan(1);
  });

  test.each(examples)("%s/bunny.jsonc declares what it says, in each environment", async (name) => {
    const root = join(EXAMPLES, name);
    // The secrets each example asks for, by the names in its .env.example.
    const example = await readFile(join(root, ".env.example"), "utf8").catch(() => "");
    const env = Object.fromEntries(
      example
        .split("\n")
        .map((line) => line.match(/^([A-Z0-9_]+)=/)?.[1])
        .filter((key) => key !== undefined)
        .map((key) => [key, "example"]),
    );
    const text = await readFile(join(root, "bunny.jsonc"), "utf8");
    // parseConfig needs nothing; its requirements read as `any` through the Schema it decodes with.
    const parsed = await Effect.runPromiseExit(parseConfig(text) as Effect.Effect<BunnyConfig, unknown, never>);
    if (Exit.isFailure(parsed)) throw new Error(`${name}: ${JSON.stringify(parsed.cause)}`);
    for (const environment of [undefined, ...Object.keys(parsed.value.environments ?? {})]) {
      const declared = await Effect.runPromiseExit(
        resolveEnvironment(parsed.value, environment).pipe(
          Effect.flatMap((resolved) => declarations(resolved, { root, env })),
          Effect.provide(NodeServices.layer),
        ),
      );
      if (Exit.isFailure(declared))
        throw new Error(`${name} (${environment ?? "default"}): ${JSON.stringify(declared.cause)}`);
      expect(declared.value.length, `${name} (${environment ?? "default"})`).toBeGreaterThan(0);
    }
  });
});
