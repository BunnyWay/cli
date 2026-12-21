/**
 * @bunny.net/ir: the Schema of the bunny.net IR. The generated document
 * itself, decoded, is `@bunny.net/ir/data`; this entry point doesn't load
 * it, so the generator can validate a new document before one exists.
 */
export * from "./ir.ts";
export * from "./links.ts";
export * from "./names.ts";
export * from "./objects.ts";
export * from "./operations.ts";
