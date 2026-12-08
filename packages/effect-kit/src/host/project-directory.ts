import { Context, Data, type Effect, type Option } from "effect";

/** The directory, under a project root, that holds what the CLI remembers about the project. */
export const PROJECT_STATE_DIRECTORY = ".bunny";

/**
 * A write was aimed outside the project: through a symbolic link that
 * leaves it, or by a name that is not a plain file name. Nothing was
 * written.
 */
export class UnsafeProjectPath extends Data.TaggedError("UnsafeProjectPath")<{
  /** The path as the caller would name it, inside the project. */
  readonly path: string;
}> {}

/**
 * A file of the state directory is there and could not be read, written or
 * removed, for a reason the system gave: a directory where the file should
 * be, a file where the directory should be (for a write: a read finds
 * nothing there), no permission, a link that leads back to itself. `code` is the
 * system's code for it (`EISDIR`, `EACCES`), never its message, which holds
 * paths.
 */
export class ProjectFileUnavailable extends Data.TaggedError(
  "ProjectFileUnavailable",
)<{
  /** The path as the caller would name it, inside the project. */
  readonly path: string;
  readonly operation: "read" | "write" | "remove";
  readonly code: string;
}> {}

/** How long a file read with `readPlain` may be, in bytes. */
export const PLAIN_FILE_LIMIT = 65536;

/**
 * A file of the state directory is there and is not a plain file in a
 * plain directory, so it was neither read nor removed. `why` says which
 * check it failed: the name is a symbolic link (`link`), the state
 * directory is one (`directory-link`), the name is a directory or
 * something else that is not a file (`not-file`), or the file is longer
 * than `PLAIN_FILE_LIMIT` (`too-long`, for a read only).
 */
export class ProjectFileNotPlain extends Data.TaggedError(
  "ProjectFileNotPlain",
)<{
  /** The path as the caller would name it, inside the project. */
  readonly path: string;
  readonly why: "link" | "directory-link" | "not-file" | "too-long";
}> {}

/**
 * Whether `name` is one file name on every platform: no separator, no
 * drive or stream (`:`), not a step up or in place, and no trailing dot or
 * space, which Windows drops, so `".. "` would be `..` there.
 */
export const isPlainFileName = (name: string): boolean =>
  name !== "" && !/[\\/:]/.test(name) && !/[. ]$/.test(name);

export interface ProjectLocation {
  /** The directory holding the state directory, or the working directory when none was found. */
  readonly root: string;
  /** Whether a manifest was found; `false` means `root` is the fallback. */
  readonly found: boolean;
}

export interface ProjectDirectoryService {
  /**
   * Search from the working directory upward for a state directory holding
   * `manifest`.
   */
  readonly locate: (manifest: string) => Effect.Effect<ProjectLocation>;
  /** Where `name` lives under `root`'s state directory. Reads nothing. */
  readonly pathOf: (root: string, name: string) => string;
  /** The text of a file in `root`'s state directory, or none when it does not exist. One that is there and cannot be read is a failure, not an absence. */
  readonly read: (
    root: string,
    name: string,
  ) => Effect.Effect<Option.Option<string>, ProjectFileUnavailable>;
  /**
   * Write a file in `root`'s state directory, creating the directory, and
   * leave the file readable by its owner only, whether or not it existed.
   * Resolves with the path written.
   */
  readonly write: (
    root: string,
    name: string,
    content: string,
  ) => Effect.Effect<string, UnsafeProjectPath | ProjectFileUnavailable>;
  /**
   * The text of a file in `root`'s state directory that the caller means
   * to act on, and so must be the file it seems to be: none when it does
   * not exist; a failure when the state directory or the name is a
   * symbolic link, when the name is not a file, or when it is longer than
   * `PLAIN_FILE_LIMIT` bytes. A link found at either is refused, not
   * followed. A file where the state directory should be holds nothing:
   * none.
   *
   * The check and the open are two calls on a path, as for `remove` below:
   * someone who can write in the project and swaps the state directory
   * for a link between the two has a file of that name read elsewhere.
   * On a system with no way to open without following (Windows), the
   * check is all that holds for the name itself too. Recorded, not closed.
   * A second name of a file (a hard link) is a plain file here, and is read.
   */
  readonly readPlain: (
    root: string,
    name: string,
  ) => Effect.Effect<
    Option.Option<string>,
    UnsafeProjectPath | ProjectFileNotPlain | ProjectFileUnavailable
  >;
  /**
   * Remove a file from `root`'s state directory: **the name itself**,
   * never what a link there leads to. Resolves with whether it existed.
   * Refused, with nothing removed, when the state directory or the name is
   * a symbolic link, or the name is not a file.
   *
   * The check and the removal are two calls on a path (the runtime has no
   * removal relative to an open directory): someone who can write in the
   * project and swaps the state directory for a link between the two has
   * a file of that name removed elsewhere. Recorded, not closed.
   */
  readonly remove: (
    root: string,
    name: string,
  ) => Effect.Effect<
    boolean,
    UnsafeProjectPath | ProjectFileNotPlain | ProjectFileUnavailable
  >;
}

/**
 * The files a command keeps in a project: a link to a remote resource, a
 * pulled `.env`. Every write under the state directory goes through here,
 * so its rules hold in one place: owner-only mode, no write through a
 * symbolic link that leaves the project, and no name that is not one file
 * name. `write` and `remove` refuse; `read` and `pathOf` do not, since a
 * read changes nothing. `readPlain` is the read of a caller that goes on to
 * act on the file: it refuses what `remove` refuses.
 */
export class ProjectDirectory extends Context.Tag(
  "@bunny.net/effect-kit/ProjectDirectory",
)<ProjectDirectory, ProjectDirectoryService>() {}
