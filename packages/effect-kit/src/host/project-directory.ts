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
  /** Remove a file from `root`'s state directory. Resolves with whether it existed. */
  readonly remove: (
    root: string,
    name: string,
  ) => Effect.Effect<boolean, UnsafeProjectPath | ProjectFileUnavailable>;
}

/**
 * The files a command keeps in a project: a link to a remote resource, a
 * pulled `.env`. Every write under the state directory goes through here,
 * so its rules hold in one place: owner-only mode, no write through a
 * symbolic link that leaves the project, and no name that is not one file
 * name. `write` and `remove` refuse; `read` and `pathOf` do not, since a
 * read changes nothing.
 */
export class ProjectDirectory extends Context.Tag(
  "@bunny.net/effect-kit/ProjectDirectory",
)<ProjectDirectory, ProjectDirectoryService>() {}
