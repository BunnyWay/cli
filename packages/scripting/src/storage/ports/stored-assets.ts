import { Context, type Effect, type Stream } from "effect";
import type { StorageAccess } from "../domain/access.ts";
import type { LocalAsset, StoredAsset } from "../domain/asset.ts";
import type { AssetPath } from "../domain/asset-path.ts";
import type { StorageFailure } from "../domain/failures.ts";

/**
 * The files of a storage zone, read and changed.
 *
 * What it does not promise, because nothing says it of storage: that an
 * upload it accepted is stored. `upload` succeeding means the storage host
 * answered with a success, and no more; whoever needs the file to be there
 * lists the zone and compares (`unverified`).
 */
export interface StoredAssetsService {
  /**
   * The files of the zone the sync owns, in order of path, read directory
   * by directory, one request at a time.
   *
   * `owns` is asked of every name, as the zone gives it, before anything
   * else: a directory it refuses is not entered, and a name it refuses is
   * not returned, whatever else is wrong with it. A name that is entered
   * or returned must be one segment of a path, else `StoredNameRefused`.
   * Directories are never returned, so one that holds nothing is not seen.
   * At most `STORED_ENTRIES_LIMIT` files and `STORED_DIRECTORIES_LIMIT`
   * directories, else `StoredListingTooLarge`. A listed checksum that is
   * not a SHA-256 is none.
   */
  readonly list: (
    access: StorageAccess,
    owns: (name: string) => boolean,
  ) => Effect.Effect<ReadonlyArray<StoredAsset>, StorageFailure>;
  /**
   * Sends the asset's bytes to its path, with its checksum. A body that
   * fails is the upload's failure, as it failed. The fake storage host and
   * the in-memory port then store nothing, and both refuse a body that is
   * not what its checksum says; whether a real host does either is not
   * known, and the sync relies on neither: it lists and compares.
   */
  readonly upload: <E>(
    access: StorageAccess,
    asset: LocalAsset,
    body: Stream.Stream<Uint8Array, E>,
  ) => Effect.Effect<void, E | StorageFailure>;
  /** Removes the file at a path: `true`, or `false` when nothing was there. Never a directory. */
  readonly remove: (
    access: StorageAccess,
    path: AssetPath,
  ) => Effect.Effect<boolean, StorageFailure>;
}

/** The assets a storage zone holds. */
export class StoredAssets extends Context.Tag(
  "@bunny.net/scripting/StoredAssets",
)<StoredAssets, StoredAssetsService>() {}
