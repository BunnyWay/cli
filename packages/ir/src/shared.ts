/** Shorthands the IR's Schemas share. Not exported from the package. */
import { Schema } from "effect";

export const Strings = Schema.Array(Schema.String);
export const Json = Schema.Record(Schema.String, Schema.Unknown);
export const opt = Schema.optionalKey;
