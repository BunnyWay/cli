/**
 * The generated IR, decoded through its Schema. Every consumer reads it
 * from here, so a document that doesn't match the Schema (or an IR version
 * this code doesn't speak) fails on load, not somewhere downstream.
 */
import document from "./generated/ir.json" with { type: "json" };
import { decodeIr } from "./ir.ts";

export const ir = decodeIr(document);
