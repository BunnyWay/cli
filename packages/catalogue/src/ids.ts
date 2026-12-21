/**
 * The shapes every bunny.net id takes. The brands built on them, one per
 * thing an id names (`PullZoneId`, `StorageZoneId`), are generated from the
 * IR into `generated/ids.ts`.
 */
import { Schema } from "effect";

/** A positive whole number: the shape of every numeric bunny.net id. */
export const PositiveId = Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0)));

/** A non-empty string: the shape of every string id (`db_01KB…`). */
export const TextId = Schema.NonEmptyString;
