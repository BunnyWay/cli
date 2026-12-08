import { jsonSchemaText } from "../src/json-schema.ts";

await Bun.write(
  new URL("../generated/schema.json", import.meta.url),
  jsonSchemaText(),
);

console.log("Generated schema.json");
