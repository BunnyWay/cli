import { expect, test } from "bun:test";
import { jsonSchemaText } from "./json-schema.ts";

test("generated/schema.json is what the schemas generate today", async () => {
  const committed = await Bun.file(
    new URL("../generated/schema.json", import.meta.url),
  ).text();
  // Compared as values: the committed file is formatted by the repository's formatter. Regenerate with `bun run generate:schema` in packages/config.
  expect(JSON.parse(committed)).toEqual(JSON.parse(jsonSchemaText()));
});

test("the scripts section is the strict one: an editor completes and refuses inside it", () => {
  const schema = JSON.parse(jsonSchemaText());
  expect(Object.keys(schema.properties.scripts.properties)).toEqual([
    "id",
    "name",
    "type",
    "main",
    "engine",
    "pullZones",
    "assets",
  ]);
  expect(schema.properties.scripts.properties.assets.additionalProperties).toBe(
    false,
  );
  expect(
    schema.properties.scripts.properties.pullZones.items.additionalProperties,
  ).toBe(false);
  expect(schema.properties.scripts.additionalProperties).toBe(false);
});
