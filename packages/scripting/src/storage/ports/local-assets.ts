import { Context, type Effect, type Stream } from "effect";
import type { LocalAsset } from "../domain/asset.ts";
import type {
  AssetsDirectory,
  AssetsFailure,
} from "../domain/local-failures.ts";

/**
 * The files of the assets directory, on this machine.
 *
 * What it does not promise: that a file is, when it is read, what it was
 * when it was walked. A file changed since at the same length is read as
 * it is now; the listing that verifies an upload is what catches it.
 */
export interface LocalAssetsService {
  /**
   * The regular files under the directory the sync owns, in order of
   * path, each with its length and checksum, hashed one at a time.
   *
   * `owns` is asked of every name before anything else is looked at: what
   * it refuses is not entered, not hashed and not counted, whatever it
   * is. Of what is owned, the name must be one segment of a path
   * (`AssetNameRefused`) before the entry is looked at. **Every symbolic
   * link fails the walk** (`AssetLinkRefused`): the directory's own name,
   * a directory below and a file alike, wherever it leads; a link among
   * the directory's parents is not looked at. Something that is neither a
   * file, a directory nor a link fails it with `AssetNotAFile`. At most
   * `LOCAL_FILES_LIMIT` files, else `AssetsTooMany`.
   */
  readonly walk: (
    directory: AssetsDirectory,
    owns: (name: string) => boolean,
  ) => Effect.Effect<ReadonlyArray<LocalAsset>, AssetsFailure>;
  /**
   * The bytes of a walked asset, up to its walked length and no further.
   * The name is opened without following a link and without waiting, and
   * must be a regular file when it is opened. A file that is shorter than
   * it was walked ends the stream with `AssetChanged`. Whatever was opened
   * is closed when the stream ends, fails or is interrupted.
   */
  readonly read: (
    directory: AssetsDirectory,
    asset: LocalAsset,
  ) => Stream.Stream<Uint8Array, AssetsFailure>;
}

/** The assets of the project's directory. */
export class LocalAssets extends Context.Tag(
  "@bunny.net/scripting/LocalAssets",
)<LocalAssets, LocalAssetsService>() {}
