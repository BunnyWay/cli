/**
 * Write the JSON Schema for bunny.jsonc, for editor autocomplete via
 * `"$schema"`. It comes from the same Effect Schema `bunny deploy` validates
 * with, which is itself built from the IR's resources layer, so the two
 * can't drift. Runs after generate.ts, since it reads the new IR.
 */
import { writeFile } from "node:fs/promises";
import { BunnyConfig } from "@bunny.net/config";
import { Schema } from "effect";

const document = Schema.toJsonSchemaDocument(BunnyConfig);
const schema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  ...document.schema,
  $defs: document.definitions,
};

await writeFile(
  new URL("../packages/config/bunny.schema.json", import.meta.url),
  `${JSON.stringify(schema, null, 2)}\n`,
);
console.error("Generated bunny.schema.json");
