/**
 * The bunny.net IR: what the generator knows, as data, in one versioned
 * document (`generated/ir.json`). OpenAPI is too low-level to say what
 * people should see, and TypeScript is invisible to other generators, so
 * everything a front end needs sits here, in two layers:
 *
 * 1. `operations` (`operations.ts`): every API operation as a command.
 * 2. `objects` (`objects.ts`): business objects, built from several
 *    resources, with handlers named here and registered in code.
 *
 * This file is the document around them and its version. The generator
 * validates what it writes against `Ir`, and every consumer decodes through
 * it. See docs/architecture.md, "The IR", for the versioning rule.
 */
import { Schema } from "effect";
import { BusinessObject } from "./objects.ts";
import { Operations } from "./operations.ts";

/**
 * Bump on a breaking change: a field removed, renamed or retyped, or a
 * meaning changed. Adding an optional field is not breaking (decoders
 * ignore what they don't know), so it doesn't bump.
 */
export const IR_VERSION = 8;

export const Ir = Schema.Struct({
  irVersion: Schema.Literal(IR_VERSION),
  spec: Schema.Struct({ name: Schema.String, version: Schema.String }),
  operations: Operations,
  objects: Schema.Array(BusinessObject),
});
export type Ir = typeof Ir.Type;

/** Decode an IR document, failing with every problem found. */
export const decodeIr = (input: unknown): Ir => Schema.decodeUnknownSync(Ir)(input, { errors: "all" });
