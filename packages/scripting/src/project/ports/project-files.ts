import type { UnsafeProjectPath } from "@bunny.net/effect-kit";
import { Context, type Effect, type Option } from "effect";
import type { NestedFile, NestedWalk } from "../domain/nested.ts";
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
  /**
   * The `bunny.jsonc` and `.bunny/script.json` of every directory below
   * the project's, with their text, in the order of `directoriesBelow`
   * (which bounds the walk), a directory's `bunny.jsonc` before its link
   * file. Not the project's own two. Nothing is written, and nothing is
   * read through a symbolic link: a link at either name, or a `.bunny`
   * that is one, is passed over, and so is anything that is not a plain
   * file, a `bunny.jsonc` over `PROJECT_CONFIG_READ_LIMIT` bytes and a
   * link file over `PLAIN_FILE_LIMIT`. What cannot be listed or read is
   * passed over too: this never fails.
   *
   * Each file is handed to `judge` as it is read, and only what the judge
   * answers is kept, so no more than one file's text is held at a time.
   * The reads add up to at most `NESTED_BUDGET` bytes, by the domain's
   * `nestedRead`: at the first file that would pass it the walk stops and
   * answers `cut`. An adapter that runs on an event loop lets it turn
   * between two directories, so an interrupt (Ctrl-C) ends the walk there.
   * A project this package did not make is a defect, before anything is
   * read.
   */
  readonly filesBelow: <A>(
    project: FetchedProject,
    judge: (file: NestedFile) => Option.Option<A>,
  ) => Effect.Effect<NestedWalk<A>>;
}

/**
 * The file work of making a project that is not its link file. Every
 * method that changes something takes a `FetchedProject`, so none can be
 * aimed at a directory `init` did not make.
 */
export class ProjectFiles extends Context.Tag(
  "@bunny.net/scripting/ProjectFiles",
)<ProjectFiles, ProjectFilesService>() {}
