import { Data, type Option } from "effect";
import type { RegionCode, ZoneName } from "./access.ts";
import type { AssetPath, ShownName } from "./asset-path.ts";
import type { MarkedScript } from "./marker.ts";

/**
 * What storage fails with. The context's own, and not the kit's API
 * failures: those are worded for the account's API (a 401 there says to
 * check the API key and to log in), and a storage zone's password is
 * another credential. **None keeps a cause**, a header, a URL or a body.
 */

/** The storage host refused the zone's password (401 or 403). */
export class ZonePasswordRefused extends Data.TaggedError(
  "ZonePasswordRefused",
)<{ readonly zone: ZoneName }> {}

/** The storage host answered with an error status. Nothing of what it said is kept. */
export class StorageRefused extends Data.TaggedError("StorageRefused")<{
  readonly status: number;
}> {}

/** No answer was had from the storage host. `code` is a word of capitals, digits and underscores of at most 40 characters, or `UNKNOWN`. */
export class StorageUnreachable extends Data.TaggedError("StorageUnreachable")<{
  readonly code: string;
}> {}

/** A listing answered with success and could not be read as one. */
export class StorageAnswerUnread extends Data.TaggedError(
  "StorageAnswerUnread",
) {}

/** The zone's region has no storage host this context knows. Nothing was sent. */
export class StorageRegionUnsupported extends Data.TaggedError(
  "StorageRegionUnsupported",
)<{ readonly region: RegionCode }> {}

/** The zone holds more entries or more directories than a listing reads. */
export class StoredListingTooLarge extends Data.TaggedError(
  "StoredListingTooLarge",
) {}

/** The zone holds, where the sync reads, a name that is not one segment of a path. */
export class StoredNameRefused extends Data.TaggedError("StoredNameRefused")<{
  /** The directory the name is in; none is the zone's root. Made of checked segments. */
  readonly directory: Option.Option<AssetPath>;
  /** The name, bounded and escaped. */
  readonly name: ShownName;
}> {}

/** Why no storage host may be reached in this run. A reason, not a sentence: the command words it. */
export type EndpointRefusal =
  /** The API's address was given for this run, by the variable or by a profile, and no storage address was: a zone password from another API never goes to the production storage hosts. */
  | { readonly kind: "api-elsewhere"; readonly by: "variable" | "profile" }
  /** A storage address was given and is not a loopback address in the form accepted. Its text is not kept: it may hold a credential. */
  | { readonly kind: "override-refused" }
  /** The profile named does not exist, so where the API is cannot be known. */
  | { readonly kind: "profile-not-found"; readonly profile: string };

/** No storage host may be reached in this run. Nothing was sent. */
export class StorageEndpointRefused extends Data.TaggedError(
  "StorageEndpointRefused",
)<{ readonly reason: EndpointRefusal }> {}

/** What reading or changing a zone's files can fail with. */
export type StorageFailure =
  | ZonePasswordRefused
  | StorageRefused
  | StorageUnreachable
  | StorageAnswerUnread
  | StorageRegionUnsupported
  | StoredListingTooLarge
  | StoredNameRefused
  | StorageEndpointRefused;

/**
 * The zone's marker names another script: the zone's files are another
 * script's, and a sync for this one would replace them. `script` is the
 * script the sync was for. Which script the marker names is not kept:
 * nothing of the marker's file is in a failure.
 */
export class ZoneMarkedForAnother extends Data.TaggedError(
  "ZoneMarkedForAnother",
)<{ readonly zone: ZoneName; readonly script: MarkedScript }> {}

/** There is a file at the marker's path and it is not a marker, or it is longer than a marker is read. Nothing of it is kept. */
export class ZoneMarkerUnreadable extends Data.TaggedError(
  "ZoneMarkerUnreadable",
)<{ readonly zone: ZoneName }> {}

/** Why a zone's marker refuses a sync. Neither is answered by a confirmation. */
export type MarkerFailure = ZoneMarkedForAnother | ZoneMarkerUnreadable;
