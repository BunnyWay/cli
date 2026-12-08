import { Context, type Effect, type Option, type Stream } from "effect";
import type { LocalAsset } from "../domain/asset.ts";
import type {
  AssetsDirectory,
  AssetsDirectoryText,
  DirectoryFacts,
} from "../domain/assets-directory.ts";
import type {
  AssetsFailure,
  AssetsUnreadable,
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
   * What is on the way to an assets directory: the project's root, then
   * each name of the relative path, each looked at by its own name and
   * never through a link. It ends at the first component that is not a
   * directory: a link, something else, or nothing. The root's own parents
   * are not looked at; a root below something that is no directory has
   * nothing at it.
   *
   * When every component is a directory, and only then, it also answers
   * where the directory really is against where the root really is
   * (`real`, by `placedBelow`): nothing from the root down is a link then,
   * so what is resolved is the root's parents and the spelling of each
   * name, which is the one the file system holds. Some systems open
   * what they resolve: a directory that may not be opened is then
   * `AssetsUnreadable` here, with the code the walk would have met.
   *
   * It gathers and refuses nothing: what the facts allow is the domain's
   * to say (`acceptableDirectory`). A component that cannot be looked at
   * for another reason than not being there is `AssetsUnreadable`, with
   * the system's code and no path.
   */
  readonly inspect: (
    root: string,
    relative: AssetsDirectoryText,
  ) => Effect.Effect<DirectoryFacts, AssetsUnreadable>;
  /**
   * Where a file really is against where the root really is: the names
   * from the real root down to it, the file's own last, or none when it
   * is not below the root (`placedBelow`). Both paths are absolute, and
   * both are resolved whole by the system: every symbolic link is
   * followed, on the way and at the name, and each name is the one the
   * file system holds, whatever case it was typed in. It is what says
   * where the deployed file is, which its path as typed does not: a link
   * to a file inside the assets directory is placed inside it.
   *
   * It reads no content; some systems open what they resolve, and read
   * nothing of it. A path with nothing at it, a
   * link that leads to nothing or to itself, and one that cannot be
   * looked at are `AssetsUnreadable`, with the system's code and no path.
   */
  readonly realPlace: (
    root: string,
    file: string,
  ) => Effect.Effect<Option.Option<ReadonlyArray<string>>, AssetsUnreadable>;
  /**
   * The regular files under the directory the sync owns, in order of
   * path, each with its length and checksum, hashed one at a time. The
   * directory is `root` joined with the names of `relative`.
   *
   * Each entry is walked by the domain's one rule (`walkable`). `owns` is
   * asked of every name before anything else is looked at: what it
   * refuses is not entered, not hashed and not counted, whatever it is.
   * Of what is owned, the name must be one segment of a path
   * (`AssetNameRefused`) before the entry is looked at. **Every symbolic
   * link fails the walk** (`AssetLinkRefused`): the directory's own name,
   * looked at again here, a directory below and a file alike, wherever
   * it leads; a link among the directory's parents is not looked at
   * again. Something that is neither a file, a directory nor a link
   * fails it with `AssetNotAFile`. At most `LOCAL_FILES_LIMIT` files,
   * else `AssetsTooMany`.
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
