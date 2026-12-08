import { Context, Data, type Effect, type Either, type Option } from "effect";
import type {
  ProjectFileNotPlain,
  ProjectFileUnavailable,
} from "./project-directory.ts";

/** The name of the project's configuration file. */
export const PROJECT_CONFIG_FILE = "bunny.jsonc";

/**
 * How long a `bunny.jsonc` read with `readPlainIn` may be, in bytes: 1 MiB.
 * The link file's 64 KiB (`PLAIN_FILE_LIMIT`) is too little for a file
 * with an `app` block. The author's choice; not measured.
 */
export const PROJECT_CONFIG_READ_LIMIT = 1024 * 1024;

/**
 * A configuration file as it was found. Nothing of it is parsed here.
 *
 * The object is the service's own: `writable` and `rewrite` take the very
 * object a `read`, a `readHere`, a `readPlainIn`, a `createHere` or a
 * `createIn` answered and act on the path the service remembered for it,
 * never on its fields. A copy, a literal or another service's object given
 * to them is a defect.
 *
 * The service remembers too whether the file may be reached through a
 * symbolic link. One from `read` or `readHere` may: its name is followed,
 * as it was to read it. One from `readPlainIn`, `createIn` or `createHere`
 * may not: its name is opened with no link followed, and a link put there
 * since is refused (`ELOOP`).
 */
export interface ProjectConfigFile {
  readonly text: string;
  /** The absolute path of the file, where its name was found: never the target of a link. */
  readonly path: string;
}

/**
 * The run's file: the configuration file a run reads first and makes when
 * there is none. Every path is absolute.
 *
 * - Unbound, it is the working directory's `bunny.jsonc`, the working
 *   directory, and `given: false`.
 * - Bound to a file, it is that path, whatever its name, its directory, and
 *   `given: true`.
 */
export interface RunFile {
  readonly path: string;
  readonly directory: string;
  /** Whether the run was given the file, rather than finding the working directory's. */
  readonly given: boolean;
}

/**
 * A bound service's `read` found no file at the path it was given: nothing
 * has the name, or a directory has it (through a symbolic link too). An
 * unbound service never fails with this. `path` is absolute.
 */
export class ProjectConfigNotAFile extends Data.TaggedError(
  "ProjectConfigNotAFile",
)<{
  readonly path: string;
  readonly found: "nothing" | "directory";
}> {}

export interface ProjectConfigService {
  /** The working directory, which paths are printed from, absolute; unbound, it is also where the search starts. A failure's path is absolute; whoever words it for a person makes it relative to this. */
  readonly directory: () => Effect.Effect<string>;
  /** The run's file: its path, its directory, and whether the run was given it. */
  readonly runFile: () => Effect.Effect<RunFile>;
  /**
   * Unbound, the nearest `bunny.jsonc`, searching from the working
   * directory upward, or none when no directory up to the top has one.
   * Bound, the run's file itself, read through a link, and nothing is
   * searched.
   *
   * - The nearest one that is there and cannot be read is a failure, never
   *   passed over for one further up: a link that leads nowhere or back to
   *   itself, a directory of that name, no permission, something that is
   *   not a file. Only "nothing has that name" continues the search.
   * - Bound, nothing at the name, or a directory there (a link to one
   *   included), is `ProjectConfigNotAFile`; never none. Unbound, `read`
   *   never fails with `ProjectConfigNotAFile`.
   * - Who a file belongs to is not asked: a file the process may read is
   *   read (the owner's ruling, 2026-12-02).
   */
  readonly read: () => Effect.Effect<
    Option.Option<ProjectConfigFile>,
    ProjectFileUnavailable | ProjectConfigNotAFile
  >;
  /**
   * The run's file, or none when nothing has its name: unbound, the
   * `bunny.jsonc` of the working directory itself; bound, the named path.
   * No directory above is looked in: a file further up is not this one,
   * and is not answered.
   *
   * - What is there and cannot be read is a failure, as for `read`; a
   *   directory at the name is `EISDIR`, bound or not.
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
   * For a file from `readPlainIn`, `createIn` or `createHere`, nothing is
   * looked at first: the name is opened with no link followed, and a
   * symbolic link there by now is a failure with `ELOOP`, nothing written.
   *
   * - The file is opened once. Its text is read and the new text written
   *   through that one opening, so what is written goes to the file whose
   *   text `change` saw, whatever the name leads to a moment later.
   * - Never creates: nothing at the path is a failure (`ENOENT`), though a
   *   file of that name exists further up.
   * - Only a file: anything else under the name is a failure, and nothing
   *   waits on it.
   * - The file keeps its mode, its owner and its other names; a link of
   *   that name stays a link, and what it leads to is what is rewritten
   *   (for a file from `read` or `readHere`).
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
  /**
   * Whether the run's file can be made, as the system says now: unbound,
   * the working directory's `bunny.jsonc`; bound, the named path. Its
   * directory is there, the process may make a file in it, and nothing has
   * the name. It changes nothing there: no file is
   * made to find out. It can be stale by the time of a `createHere`: it is
   * for refusing early, before something that cannot be undone.
   *
   * A failure has `operation: "write"` and the path the file would have.
   * Something under the name, in any form, is `EEXIST`. A missing
   * directory is the system's code (`ENOENT`), and no directory is made. A
   * working directory that is gone is a failure with the system's code, and
   * its path is then the file's bare name: no directory is known to put
   * before it.
   */
  readonly creatableHere: () => Effect.Effect<void, ProjectFileUnavailable>;
  /**
   * Make the run's file, holding `text`, and answer it as a `readHere`
   * would: the object is the service's own, and `directoryOf`, `writable`
   * and `rewrite` take it. Unbound it is `createIn` of the working
   * directory; bound, the named path is made by its own name. Its file is
   * remembered as one whose name no link may take.
   *
   * - **Exclusively, in one opening.** The name is made and opened in one
   *   step that fails when anything has it; nothing is looked at first.
   *   A file, a directory, a symbolic link wherever it leads, one that
   *   leads nowhere included: each is a failure with `EEXIST`, what is
   *   there is as it was, and nothing is made where a link leads.
   * - Never replaces and never empties: a file that appeared since a
   *   `readHere` found none, or since `creatableHere` answered, is kept.
   * - The file gets the default mode, `0o666` less the process's umask:
   *   it is meant to be committed and holds no secret.
   * - The text is written through that one opening, as UTF-8, from the
   *   start, as many times as the system needs to take it all.
   * - **A write the system cuts short leaves the file in place**, empty
   *   or holding the bytes it took, and the failure has the write's code.
   *   The file is not removed: removing is by name, and the name may be
   *   another file's by then. Whoever reads it next finds a text that is
   *   blank or does not parse.
   * - No directory above is looked in, and a `bunny.jsonc` further up
   *   neither refuses this nor is touched. No directory is made: a missing
   *   one is `ENOENT`.
   * - Every failure has `operation: "write"`. A working directory that is
   *   gone is a failure with the system's code, never a defect; its path
   *   is then the file's bare name.
   */
  readonly createHere: (
    text: string,
  ) => Effect.Effect<ProjectConfigFile, ProjectFileUnavailable>;
  /**
   * The `bunny.jsonc` of `directory`, an absolute path, as a plain file, or
   * none when nothing there has the name. No directory above is looked in,
   * and no link is followed: what is read is the file of that name in that
   * directory, or nothing is.
   *
   * - The name is looked at first, itself (`lstat`): a symbolic link,
   *   dangling or not, is `ProjectFileNotPlain` with `why: "link"`; a
   *   directory is a failure with `EISDIR`, anything else that is not a
   *   file with `EINVAL`.
   * - Then it is opened once, read-only, with no link followed, without
   *   waiting on something that is not a file and without taking a terminal
   *   as the process's own, where the system has those flags. A link put
   *   there between the look and the open is the open's `ELOOP`, and
   *   answered as the look would have: `ProjectFileNotPlain`, `link`.
   * - What was opened is asked again (`fstat`): not a file is `EINVAL`. A
   *   file longer than `PROJECT_CONFIG_READ_LIMIT` bytes is
   *   `ProjectFileNotPlain` with `why: "too-long"`; at most one byte more
   *   than the bound is read, so a file that grows after it was asked is
   *   refused all the same.
   * - The descriptor is closed on every path.
   * - The object answered is the service's own and is remembered as one
   *   whose name no link may take: `rewrite` refuses a link there by then.
   *   `directoryOf` answers `directory`.
   * - Every path is absolute, `ProjectFileNotPlain.path` too; whoever words
   *   it makes it relative. A relative `directory` is a defect.
   */
  readonly readPlainIn: (
    directory: string,
  ) => Effect.Effect<
    Option.Option<ProjectConfigFile>,
    ProjectFileUnavailable | ProjectFileNotPlain
  >;
  /** `creatableHere`, for `directory`, an absolute path. A relative one is a defect. */
  readonly creatableIn: (
    directory: string,
  ) => Effect.Effect<void, ProjectFileUnavailable>;
  /**
   * `createHere`, in `directory`, an absolute path: the name is made and
   * opened in one exclusive step, and the file is remembered as one whose
   * name no link may take, as `readPlainIn`'s is. `directoryOf` answers
   * `directory`. A relative one is a defect.
   */
  readonly createIn: (
    directory: string,
    text: string,
  ) => Effect.Effect<ProjectConfigFile, ProjectFileUnavailable>;
  /**
   * The absolute path of the nearest `bunny.jsonc` above `directory` (an
   * absolute path): in its parent, or in any directory above that, never in
   * `directory` itself. The search starts at the parent here, not at the
   * caller. Nothing is read: the name is looked at itself (`lstat`), so a
   * link that leads nowhere, a directory and a file nobody may read are
   * found all the same. A look that fails with anything but "nothing has
   * that name" ends the search with none. A relative `directory` is a
   * defect.
   */
  readonly readAbove: (
    directory: string,
  ) => Effect.Effect<Option.Option<string>>;
}

/**
 * The project's configuration file, as text. The service knows no section
 * of the file: whoever reads a section decodes it, and whoever changes
 * one says how through `rewrite`.
 *
 * A service may be bound, for a run, to one file of any name by an
 * absolute path: `read`, `readHere`, `creatableHere` and `createHere` then
 * act on that path, and `runFile` says so. `directory` stays the working
 * directory.
 */
export class ProjectConfig extends Context.Tag(
  "@bunny.net/effect-kit/ProjectConfig",
)<ProjectConfig, ProjectConfigService>() {}
