import { z } from "zod";
import { BunnyConfigDocumentSchema } from "../src/schema.ts";

// Built from the document schema, with the strict `scripts` block, so editors check that block too.
const jsonSchema = z.toJSONSchema(BunnyConfigDocumentSchema, {
  target: "draft-2020-12",
});

const output = `${JSON.stringify(jsonSchema, null, 2)}\n`;

await Bun.write(new URL("../generated/schema.json", import.meta.url), output);

console.log("Generated schema.json");
