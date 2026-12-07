import { Data } from "effect";
import type { SegmentRefusal } from "./path.ts";

/**
 * The failures of the storage client. Each is prefixed so that none shares
 * a tag with a failure of whoever uses the client. **None keeps a cause**,
 * a header, a URL or a body: a transport error holds the `AccessKey`
 * header of the request it failed on.
 */

/** The storage host answered 401. */
export class StorageClientUnauthorized extends Data.TaggedError(
  "StorageClientUnauthorized",
)<Record<never, never>> {}

/** The storage host answered 404. */
export class StorageClientNotFound extends Data.TaggedError(
  "StorageClientNotFound",
)<Record<never, never>> {}

/** The storage host answered with a status that is neither a success, 401 nor 404. Nothing of the answer's body is read. */
export class StorageClientRejected extends Data.TaggedError(
  "StorageClientRejected",
)<{ readonly status: number }> {}

/** No answer was had: the host could not be reached, a redirect could not be followed, or redirects went round. `code` is a word of capitals, digits and underscores, or `UNKNOWN`. */
export class StorageClientUnreachable extends Data.TaggedError(
  "StorageClientUnreachable",
)<{ readonly code: string }> {}

/** A success whose body was not read: a listing that is not one or is longer than the client reads, or a download longer than the limit it was given. */
export class StorageClientAnswerUnread extends Data.TaggedError(
  "StorageClientAnswerUnread",
)<Record<never, never>> {}

/** The path, or the zone's name, is not one the client sends. Nothing was sent. */
export class StorageClientPathRefused extends Data.TaggedError(
  "StorageClientPathRefused",
)<{ readonly reason: SegmentRefusal }> {}

/** What every operation can fail with. */
export type StorageClientFailure =
  | StorageClientUnauthorized
  | StorageClientNotFound
  | StorageClientRejected
  | StorageClientUnreachable
  | StorageClientPathRefused;

/** A listing can also answer something that is not a listing. */
export type ListFailure = StorageClientFailure | StorageClientAnswerUnread;
/** A download can also answer a body longer than its limit. */
export type DownloadFailure = StorageClientFailure | StorageClientAnswerUnread;
export type UploadFailure = StorageClientFailure;
export type RemoveFailure = StorageClientFailure;
