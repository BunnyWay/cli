import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { z } from "zod";
import {
  BunnyAppConfigSchema,
  BunnyConfigDocumentSchema,
  BunnyConfigSchema,
  type ScriptsConfig,
  ScriptsConfigSchema,
} from "./schema.ts";

const issuesOf = (value: unknown) => {
  const parsed = ScriptsConfigSchema.safeParse(value);
  return parsed.success
    ? []
    : parsed.error.issues.map((issue) => issue.path.join("."));
};

describe("ScriptsConfigSchema", () => {
  test("accepts every key", () => {
    const block: ScriptsConfig = {
      id: 12345,
      name: "my-script",
      type: "standalone",
      main: "dist/index.js",
      engine: { kind: "bunny-deno", compatibilityDate: "2026-12-01" },
      pullZones: [{ id: 67890, name: "my-script" }, { name: "to-create" }],
      assets: {
        directory: "./public",
        binding: "my-assets",
        uploadMode: "in-sync",
      },
    };
    expect(ScriptsConfigSchema.parse(block)).toEqual(block);
  });

  test("accepts an empty block", () => {
    expect(ScriptsConfigSchema.parse({})).toEqual({});
  });

  test.each([
    [{ unknown: true }, ""],
    [{ engine: { kind: "bunny-deno", extra: 1 } }, "engine"],
    [{ assets: { directory: "a", extra: 1 } }, "assets"],
    [{ pullZones: [{ id: 1, extra: 1 }] }, "pullZones.0"],
  ])("refuses an unknown key: %j", (block, path) => {
    expect(issuesOf(block)).toEqual([path]);
  });

  test.each([
    [{ id: 0 }, "id"],
    [{ id: -1 }, "id"],
    [{ id: 1.5 }, "id"],
    [{ id: "12345" }, "id"],
    [{ name: "" }, "name"],
    [{ type: "dns" }, "type"],
    [{ main: "" }, "main"],
    [{ engine: { kind: "node" } }, "engine.kind"],
    [{ engine: {} }, "engine.kind"],
    [
      { engine: { kind: "bunny-deno", compatibilityDate: "Dec 1" } },
      "engine.compatibilityDate",
    ],
    [{ assets: {} }, "assets.directory"],
    [{ assets: { directory: "" } }, "assets.directory"],
    [{ assets: { directory: "a", binding: "" } }, "assets.binding"],
    [{ assets: { directory: "a", uploadMode: "mirror" } }, "assets.uploadMode"],
  ])("refuses a wrong value: %j", (block, path) => {
    expect(issuesOf(block)).toEqual([path]);
  });

  test("refuses a pull zone with neither id nor name", () => {
    expect(issuesOf({ pullZones: [{ id: 1 }, {}] })).toEqual(["pullZones.1"]);
  });

  test("refuses an id listed twice, at the later entry", () => {
    expect(
      issuesOf({ pullZones: [{ id: 1 }, { name: "x" }, { id: 1, name: "y" }] }),
    ).toEqual(["pullZones.2.id"]);
  });

  test("refuses a name listed twice among entries without an id", () => {
    expect(
      issuesOf({ pullZones: [{ name: "x" }, { id: 2 }, { name: "x" }] }),
    ).toEqual(["pullZones.2.name"]);
  });

  test("allows a name twice when one entry has an id", () => {
    expect(
      issuesOf({ pullZones: [{ id: 1, name: "x" }, { name: "x" }] }),
    ).toEqual([]);
  });
});

describe("the root schemas", () => {
  const file = {
    version: "2026-05-11",
    app: { name: "a", containers: {} },
    scripts: { id: "not judged here", anything: [1, 2] },
  };

  test("BunnyConfigSchema carries a scripts block without judging it", () => {
    expect(BunnyConfigSchema.parse(file).scripts).toEqual(file.scripts);
  });

  test("BunnyAppConfigSchema keeps the scripts block, so apps saves keep it", () => {
    expect(BunnyAppConfigSchema.parse(file).scripts).toEqual(file.scripts);
  });

  test("BunnyConfigDocumentSchema judges the scripts block", () => {
    expect(BunnyConfigDocumentSchema.safeParse(file).success).toBe(false);
    expect(
      BunnyConfigDocumentSchema.safeParse({
        version: "2026-05-11",
        scripts: { id: 1, main: "dist/index.js" },
      }).success,
    ).toBe(true);
  });

  test("generated/schema.json is the document schema", () => {
    const committed = JSON.parse(
      readFileSync(
        new URL("../generated/schema.json", import.meta.url),
        "utf-8",
      ),
    );
    const expected = z.toJSONSchema(BunnyConfigDocumentSchema, {
      target: "draft-2020-12",
    });
    expect(committed).toEqual(JSON.parse(JSON.stringify(expected)));
  });
});
