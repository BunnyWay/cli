import type { UnsafeProjectPath } from "@bunny.net/effect-kit";
import { Context, type Effect } from "effect";
import type { FetchedProject } from "../domain/scaffold.ts";

export interface ProjectFilesService {
  /** Whether anything is at `path`: a file, a directory, or a link, wherever it leads. */
  readonly exists: (path: string) => Effect.Effect<boolean>;
  /**
   * Remove entries of the project's top directory, by name; one that is not
   * there is no failure. A symbolic link is removed as a link, never what
   * it points at. A name that is not one path segment is refused, and then
   * nothing is removed.
   */
  readonly strip: (
    project: FetchedProject,
    names: ReadonlyArray<string>,
  ) => Effect.Effect<void, UnsafeProjectPath>;
  /** Remove the project's directory and all it holds, a link as a link. For a project whose making failed half-way. */
  readonly discard: (project: FetchedProject) => Effect.Effect<void>;
  /** Whether the project has a `package.json`, following a link: nothing is written. */
  readonly hasPackageJson: (project: FetchedProject) => Effect.Effect<boolean>;
  /**
   * Have the project's `.gitignore` ignore `entry`: a line is added, and the
   * file made if need be, unless the file already holds the entry's name
   * (the entry without a trailing slash) anywhere. A `.gitignore` that is a
   * link out of the project is refused and nothing is written.
   */
  readonly ignore: (
    project: FetchedProject,
    entry: string,
  ) => Effect.Effect<void, UnsafeProjectPath>;
}

/**
 * The file work of making a project that is not its link file. Every
 * method that changes something takes a `FetchedProject`, so none can be
 * aimed at a directory `init` did not make.
 */
export class ProjectFiles extends Context.Tag(
  "@bunny.net/scripting/ProjectFiles",
)<ProjectFiles, ProjectFilesService>() {}
