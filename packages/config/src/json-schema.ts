import { z } from "zod";
import { BunnyConfigDocumentSchema } from "./schema.ts";

/** The text of `generated/schema.json`. A function, so that a test can compare it with the committed file without writing it. */
export function jsonSchemaText(): string {
  const jsonSchema = z.toJSONSchema(BunnyConfigDocumentSchema, {
    target: "draft-2020-12",
  });
  return `${JSON.stringify(jsonSchema, null, 2)}\n`;
}
