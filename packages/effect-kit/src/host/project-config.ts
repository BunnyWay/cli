import { Context, type Effect, type Either, type Option } from "effect";
import type { ProjectFileUnavailable } from "./project-directory.ts";

/** The name of the project's configuration file. */
export const PROJECT_CONFIG_FILE = "bunny.jsonc";

/**
 * A configuration file as it was found. Nothing of it is parsed here.
 *
 * The object is the service's own: `writable` and `rewrite` take the very
 * object a `read` or a `readHere` answered and act on the path the service
 * remembered for it, never on its fields. A copy, a literal or another
 * service's object given to them is a defect.
 */
export interface ProjectConfigFile {
  readonly text: string;
  /** The absolute path of the file, where its name was found: never the target of a link. */
  readonly path: string;
}

export interface ProjectConfigService {
  /** The directory a search starts in: the working directory, absolute. A failure's path is absolute; whoever words it for a person makes it relative to this. */
  readonly directory: () => Effect.Effect<string>;
  /**
   * The nearest `bunny.jsonc`, searching from the working directory upward,
   * or none when no directory up to the top has one.
   *
   * - The nearest one that is there and cannot be read is a failure, never
   *   passed over for one further up: a link that leads nowhere or back to
   *   itself, a directory of that name, no permission, something that is
   *   not a file. Only "nothing has that name" continues the search.
   * - Who a file belongs to is not asked: a file the process may read is
   *   read (the owner's ruling, 2026-12-02).
   */
  readonly read: () => Effect.Effect<
    Option.Option<ProjectConfigFile>,
    ProjectFileUnavailable
  >;
  /**
   * The `bunny.jsonc` of the working directory itself, or none when
   * nothing there has that name. No directory above is looked in: a file
   * further up is not this one, and is not answered.
   *
   * - What is there and cannot be read is a failure, as for `read`.
   * - The object answered is the service's own, as `read`'s is:
   *   `directoryOf`, `writable` and `rewrite` take it.
   */
  readonly readHere: () => Effect.Effect<
    Option.Option<ProjectConfigFile>,
    ProjectFileUnavailable
  >;
  /**
   * The directory of the name a `read` found the file at: where what is
   * "beside the file" is. For a file that is a symbolic link, the
   * directory of the link's name, not of where it leads. A file this
   * service did not hand out is a defect, as for `rewrite`.
   */
  readonly directoryOf: (file: ProjectConfigFile) => Effect.Effect<string>;
  /**
   * Whether the process may read and write the file a `read` answered, as
   * the system says now. It can be stale by the time of a `rewrite`: it is
   * for refusing early, before something that cannot be undone.
   */
  readonly writable: (
    file: ProjectConfigFile,
  ) => Effect.Effect<void, ProjectFileUnavailable>;
  /**
   * Change the text of the file a `read` answered. `change` is handed the
   * text **as it is now** and answers the new text, or a refusal: then
   * nothing is written and the refusal is the answer.
   *
   * - The file is opened once. Its text is read and the new text written
   *   through that one opening, so what is written goes to the file whose
   *   text `change` saw, whatever the name leads to a moment later.
   * - Never creates: nothing at the path is a failure (`ENOENT`), though a
   *   file of that name exists further up.
   * - Only a file: anything else under the name is a failure, and nothing
   *   waits on it.
   * - The file keeps its mode, its owner and its other names; a link of
   *   that name stays a link, and what it leads to is what is rewritten.
   *   (`ProjectDirectory.write` refuses a link that leaves the project;
   *   this follows one, on purpose: the file is the user's own
   *   configuration wherever they keep it.)
   * - The length is set last. With a new text that is the old one with
   *   something inserted, the file is at no moment empty or shorter than
   *   it was; a write the system cuts short leaves the old text whole up
   *   to the insertion.
   * - The text is written as UTF-8: bytes that were not valid UTF-8 are
   *   not kept as they were.
   * - Every failure has `operation: "write"`. `change` is called once, and
   *   must not throw: a throw is a defect, not a failure of the file.
   */
  readonly rewrite: <Refusal>(
    file: ProjectConfigFile,
    change: (text: string) => Either.Either<string, Refusal>,
  ) => Effect.Effect<Option.Option<Refusal>, ProjectFileUnavailable>;
}

/**
 * The project's configuration file, as text. The service knows no section
 * of the file: whoever reads a section decodes it, and whoever changes
 * one says how through `rewrite`.
 */
export class ProjectConfig extends Context.Tag(
  "@bunny.net/effect-kit/ProjectConfig",
)<ProjectConfig, ProjectConfigService>() {}
