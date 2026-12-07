import type { Option } from "effect";
import { type AssetPath, segmentsOf } from "./asset-path.ts";
import type { Sha256 } from "./sha256.ts";

/** A file of the assets directory, as the walk found it. */
export interface LocalAsset {
  readonly path: AssetPath;
  /** Its length in bytes when it was walked. */
  readonly length: number;
  readonly sha256: Sha256;
}

/** A file of the zone, as a listing shows it. */
export interface StoredAsset {
  readonly path: AssetPath;
  readonly length: number;
  /** None when the listing gives no checksum, or one that is not a SHA-256. */
  readonly sha256: Option.Option<Sha256>;
}

/** How many files a listing of a zone returns, at most. */
export const STORED_ENTRIES_LIMIT = 10_000;

/** How many directories a listing of a zone enters, at most, the root not among them. */
export const STORED_DIRECTORIES_LIMIT = 1_000;

/** The one dot-named directory the sync owns: what a site serves from it is asked for by that name. */
const WELL_KNOWN = ".well-known";

/**
 * **The one rule of what the sync owns**, on both sides: false for a name
 * that starts with a dot, `.well-known` aside.
 *
 * It takes the raw name and is asked before anything else is looked at: a
 * dot-named entry is skipped whatever else is wrong with it (a name that
 * is no segment, a symbolic link). The local walk and the remote listing
 * do not enter what it refuses, and a plan holds nothing it refuses, to
 * upload or to remove: a `.env` is never uploaded, and what another tool
 * keeps in the zone under a dot name is never listed, counted or removed.
 */
export const ownsName = (name: string): boolean =>
  !name.startsWith(".") || name === WELL_KNOWN;

/** Whether every name on the way to an asset, its own included, is one the sync owns. */
export const ownsPath = (path: AssetPath): boolean =>
  segmentsOf(path).every(ownsName);
