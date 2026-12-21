/**
 * Identifiers as types of their own. A `ScriptId` can't be passed where a
 * `PullZoneId` is expected, and an id that isn't a positive whole number
 * never gets past decoding.
 *
 * The brands are the IR's (`@bunny.net/catalogue`, generated from the
 * commands' id parameters), so the id a business object holds is the one
 * a generated command takes: `read("pullzones.get", { params: { id } })`
 * only type-checks with a `PullZoneId`. Ids no command takes are branded here.
 */
import { PositiveId } from "@bunny.net/catalogue";
import { type Option, Schema } from "effect";

export {
  AppId,
  CollectionId,
  ContainerId,
  DatabaseId,
  DnsZoneId,
  EndpointId,
  PositiveId,
  PullZoneId,
  ScriptId,
  StorageZoneId,
  VideoId,
  VideoLibraryId,
} from "@bunny.net/catalogue";

/** A script's release. Read from the script, never sent as a path parameter. */
export const ReleaseId = PositiveId.pipe(Schema.brand("ReleaseId"));
export type ReleaseId = typeof ReleaseId.Type;

/**
 * An id read from one answer, branded to send in the next request. None
 * when the answer has no usable id (missing, zero, or the -1 some fields use
 * for "none").
 */
export const idFrom = <S extends Schema.Top>(brand: S, value: unknown): Option.Option<S["Type"]> =>
  Schema.decodeUnknownOption(brand as unknown as Schema.Decoder<S["Type"]>)(value);
