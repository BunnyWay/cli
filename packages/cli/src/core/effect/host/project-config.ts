import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  ftruncateSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  writeSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
  handedOut,
  PROJECT_CONFIG_FILE,
  PROJECT_CONFIG_READ_LIMIT,
  type ProjectConfigFile,
  ProjectConfigNotAFile,
  type ProjectConfigService,
  ProjectFileNotPlain,
  ProjectFileUnavailable,
  type RunFile,
} from "@bunny.net/effect-kit";
import { Effect, Either, Option } from "effect";
import { codeOf, look } from "./looked.ts";

/** The system's codes for "nothing has that name here": the search goes on. Any other code is something that is there and cannot be read. */
const ABSENT = new Set(["ENOENT", "ENOTDIR"]);

export interface ProjectConfigHost {
  /** The working directory, read on every call. */
  readonly cwd: () => string;
  /** Writes bytes at a position of an open file and answers how many it wrote, which may be fewer than asked. `writeSync`. */
  readonly write: (
    descriptor: number,
    bytes: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ) => number;
  /**
   * Opens a path and answers its descriptor. `openSync`. Every open of the
   * service goes through it, so that a test can put something else at the
   * name between a look and the open, and see what the open's flags make
   * of it.
   */
  readonly open: (path: string, flags: number, mode?: number) => number;
  /**
   * Reads bytes from an open file at a position and answers how many it
   * read. `readSync`. `readPlainIn` reads through it, so that a test can
   * grow a file after it was asked how long it is, or fail the read.
   */
  readonly read: (
    descriptor: number,
    bytes: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ) => number;
}

const HOST: ProjectConfigHost = {
  cwd: () => process.cwd(),
  write: writeSync,
  open: (path, flags, mode) => openSync(path, flags, mode),
  read: readSync,
};

/**
 * How the file is opened to be rewritten: for reading and writing, never
 * created and never emptied by the open. Where the system has them,
 * without waiting on something that is not a file and without taking a
 * terminal as the process's own; Windows has neither flag.
 */
const REWRITE =
  constants.O_RDWR | (constants.O_NONBLOCK ?? 0) | (constants.O_NOCTTY ?? 0);

/**
 * How a file that no link may lead to is opened to be rewritten (one from
 * `readPlainIn`, `createIn` or `createHere`): as `REWRITE`, and with no
 * link followed, so a link put at the name since is the open's `ELOOP`.
 * `O_NONBLOCK` is held here by reading only: `O_RDWR` opens a pipe without
 * waiting, with the flag or without it (measured on macOS, 2026-12-04).
 * `O_NOCTTY` is held by reading only on every open: no test can put a
 * terminal at the name.
 */
const REWRITE_NO_LINK = REWRITE | (constants.O_NOFOLLOW ?? 0);

/** How `readPlainIn` opens: read-only, with no link followed, without waiting on something that is not a file, and without taking a terminal as the process's own, where the system has the flags. */
const READ_NO_LINK =
  constants.O_RDONLY |
  (constants.O_NOFOLLOW ?? 0) |
  (constants.O_NONBLOCK ?? 0) |
  (constants.O_NOCTTY ?? 0);

/**
 * What the name is, without opening it: nothing has it; it cannot be used
 * as a file, with the system's code; or it is a file. Asked of the name
 * itself first, so a link that leads nowhere is there and refused, never
 * absent.
 */
const nameAt = (
  path: string,
): { readonly is: "absent" | "file" } | { readonly refused: string } => {
  const name = look(() => lstatSync(path));
  if ("code" in name) {
    return ABSENT.has(name.code) ? { is: "absent" } : { refused: name.code };
  }
  const target = look(() => statSync(path));
  if ("code" in target) return { refused: target.code };
  if (target.facts.isDirectory()) return { refused: "EISDIR" };
  // Not a file and not a directory: never opened.
  return target.facts.isFile() ? { is: "file" } : { refused: "EINVAL" };
};

/** Why the file a read answered cannot be written now, as a code, or nothing when it can be tried. Nothing under the name any more is a refusal here. For a file no link may lead to, the name itself is asked, and a link there is `ELOOP`, as the open would say. */
const refusalOf = (known: Remembered): string | undefined => {
  if (known.nofollow) {
    const name = look(() => lstatSync(known.path));
    if ("code" in name) return ABSENT.has(name.code) ? "ENOENT" : name.code;
    if (name.facts.isSymbolicLink()) return "ELOOP";
    if (name.facts.isDirectory()) return "EISDIR";
    return name.facts.isFile() ? undefined : "EINVAL";
  }
  const name = nameAt(known.path);
  if ("refused" in name) return name.refused;
  return name.is === "absent" ? "ENOENT" : undefined;
};

/** What the service remembers of a file it handed out: where its name is, and whether a link may lead from that name to the file. */
interface Remembered {
  readonly path: string;
  readonly nofollow: boolean;
}

/**
 * Write `bytes` to an open file from its start, each write at the place
 * the last one ended, as many times as the system needs to take them all.
 * Throws with the system's code, or with `EIO` for a write that takes
 * nothing, which would otherwise be asked for ever.
 */
const writeWhole = (
  write: ProjectConfigHost["write"],
  descriptor: number,
  bytes: Uint8Array,
): void => {
  let done = 0;
  while (done < bytes.length) {
    const count = write(descriptor, bytes, done, bytes.length - done, done);
    if (!(count > 0)) {
      throw Object.assign(new Error(), { code: "EIO" });
    }
    done += count;
  }
};

/**
 * How a new file is opened: made and opened for writing in one step, which
 * fails when anything has the name (`O_WRONLY | O_CREAT | O_EXCL`). A
 * symbolic link of that name is not followed: it has the name. And without
 * taking a terminal as the process's own, where the system has the flag.
 */
const CREATE =
  constants.O_WRONLY |
  constants.O_CREAT |
  constants.O_EXCL |
  (constants.O_NOCTTY ?? 0);

/** The mode a new `bunny.jsonc` is asked for; the process's umask takes its part of it. */
const CREATE_MODE = 0o666;

/**
 * `ProjectConfig` on the file system.
 *
 * Each candidate is looked at before it is opened:
 *
 * 1. Does anything have the name? Asked of the name itself (`lstat`), so a
 *    link that leads nowhere is there, and fails, where an existence check
 *    would pass over it for a file further up.
 * 2. Is it a file? Anything else that is not a directory (a pipe, a
 *    device) is refused without being opened: opening a pipe waits for a
 *    writer that never comes.
 *
 * Only then is it read. Who the file belongs to is not asked: what the
 * process may read is read (the owner's ruling, 2026-12-02).
 *
 * `rewrite` looks the same way, then opens the name **once**: the text is
 * read and the new text written through that one descriptor, so what is
 * written goes to the file whose text was read, whatever the name leads to
 * a moment later. The open never creates and never empties; the
 * descriptor is checked to be a file's; the bytes are written from the
 * start, as many times as the system needs to take them all; and the
 * length is set last, in bytes. Every answer of `read` and of `readHere`
 * is frozen and remembered with its path, and the path remembered is the
 * one used. `readHere` looks at the one name in the working directory, the
 * same way, and at no directory above.
 *
 * `createHere` looks at nothing: it opens the working directory's name
 * once, with create-and-exclusive, and `EEXIST` is that open's own answer.
 * The text goes through that descriptor with the loop `rewrite` writes
 * with, and what a write cut short leaves is left: nothing is removed by
 * name. Its answer is remembered as a read's is. `creatableHere` asks the
 * system whether the process may write and enter the directory, and
 * whether anything has the name, and makes nothing. Both read the working
 * directory inside `look`: `process.cwd()` throws when the directory is
 * gone, and that is a failure of the file, not a defect.
 *
 * `readPlainIn` reads `<directory>/bunny.jsonc` and nothing else: it asks
 * the name itself (`lstat`) and refuses a link, then opens it once with
 * no link followed (`O_NOFOLLOW`), without waiting (`O_NONBLOCK`) and
 * without taking a terminal (`O_NOCTTY`), asks the descriptor again
 * (`fstat`), and reads at most one byte more than the bound, closing the
 * descriptor on every path. `createIn` is `createHere` in a directory
 * handed in; `createHere` is `createIn` of the working directory. Both
 * remember their file, as `readPlainIn` does, as one no link may lead to:
 * `rewrite` then looks at nothing first and opens it with `O_NOFOLLOW`, so
 * a link put there since is its `ELOOP`. `readAbove` asks each name above
 * with `lstat` alone and reads nothing. These use `node:fs`'s descriptors,
 * under `CLAUDE.md`'s "where applicable": `Bun.file` has no open that
 * refuses a link, no `fstat` and no bounded read.
 *
 * Held by reading only, as no test can stage them: `O_NONBLOCK` on the
 * rewrite of a file no link may lead to (`O_RDWR` opens a pipe without
 * waiting either way), and `O_NOCTTY` on every open.
 *
 * **Bound to `config`**, an absolute path of any name, the run's file is
 * that path: `read` and `readHere` look at it and read it as a candidate
 * of the search is looked at and read, and `read` searches nothing.
 * Nothing at the name, or a directory there (through a link too), is
 * `ProjectConfigNotAFile` from `read`; `readHere` answers none and
 * `EISDIR` as it does unbound. `creatableHere` and `createHere` act on the
 * path by its own name, and make no directory. A relative `config` is a
 * defect of every call that acts on the run's file. Unbound, `runFile`
 * reads `cwd()` as `directory` does.
 */
export const liveProjectConfig = (
  host: Partial<ProjectConfigHost> = {},
  config?: string,
): ProjectConfigService => {
  const { cwd, write, open, read } = { ...HOST, ...host };
  const handed = handedOut<ProjectConfigFile, Remembered>();
  const refused = (path: string, code: string) =>
    Effect.fail(new ProjectFileUnavailable({ path, operation: "write", code }));
  const unavailable = (path: string, code: string) =>
    Effect.fail(new ProjectFileUnavailable({ path, operation: "read", code }));
  const notPlain = (path: string, why: ProjectFileNotPlain["why"]) =>
    Effect.fail(new ProjectFileNotPlain({ path, why }));
  /** A directory handed in must be absolute: a relative one would be taken from wherever the process is, which is the caller's bug. */
  const absolute = (directory: string, method: string) =>
    isAbsolute(directory)
      ? Effect.void
      : Effect.dieMessage(
          `ProjectConfig.${method} was handed a relative directory.`,
        );
  /** The run's file: the bound path, or the working directory's `bunny.jsonc`. A relative bound path is the caller's bug. */
  const runFile: Effect.Effect<RunFile> = Effect.suspend(
    (): Effect.Effect<RunFile> => {
      if (config === undefined) {
        const directory = resolve(cwd());
        return Effect.succeed({
          path: join(directory, PROJECT_CONFIG_FILE),
          directory,
          given: false,
        });
      }
      return isAbsolute(config)
        ? Effect.succeed({
            path: config,
            directory: dirname(config),
            given: true,
          })
        : Effect.dieMessage("ProjectConfig was bound to a relative path.");
    },
  );
  /** The file at `path`, looked at and then read, and handed out; a failure when it is there and cannot be read; nothing when nothing has the name. */
  const fileAt = (
    path: string,
  ):
    | Effect.Effect<Option.Option<ProjectConfigFile>, ProjectFileUnavailable>
    | undefined => {
    const name = nameAt(path);
    if ("refused" in name) return unavailable(path, name.refused);
    if (name.is === "absent") return undefined;
    try {
      const text = readFileSync(path, "utf8");
      return Effect.succeed(
        Option.some(
          handed.remember(Object.freeze({ text, path }), {
            path,
            nofollow: false,
          }),
        ),
      );
    } catch (cause) {
      return unavailable(path, codeOf(cause));
    }
  };
  const fileIn = (directory: string) =>
    fileAt(join(directory, PROJECT_CONFIG_FILE));
  /** Whether a file can be made at `path`, asked of the system now. */
  const creatableAt = (path: string) => {
    const directory = dirname(path);
    const asked = look(() =>
      accessSync(directory, constants.W_OK | constants.X_OK),
    );
    if ("code" in asked) return refused(path, asked.code);
    // The name itself, never where it leads: a link to nothing has the name.
    const name = look(() => lstatSync(path));
    if (!("code" in name)) return refused(path, "EEXIST");
    return ABSENT.has(name.code) ? Effect.void : refused(path, name.code);
  };
  const creatable = (directory: string) =>
    creatableAt(join(directory, PROJECT_CONFIG_FILE));
  /** Make a file at `path` with `text`, in one exclusive opening, and hand it out as a file no link may lead to. */
  const createdAt = (
    path: string,
    text: string,
  ): Effect.Effect<ProjectConfigFile, ProjectFileUnavailable> => {
    // One open that makes the name or fails: nothing is looked at first, so nothing can take the name between a look and this.
    const opened = look(() => open(path, CREATE, CREATE_MODE));
    if ("code" in opened) return refused(path, opened.code);
    const descriptor = opened.facts;
    try {
      const bytes = Buffer.from(text, "utf8");
      const written = look(() => writeWhole(write, descriptor, bytes));
      // The file stays as far as it was written: removing is by name, and the name may be another file's by now.
      if ("code" in written) return refused(path, written.code);
      return Effect.succeed(
        handed.remember(Object.freeze({ text, path }), {
          path,
          nofollow: true,
        }),
      );
    } finally {
      look(() => closeSync(descriptor));
    }
  };
  const created = (directory: string, text: string) =>
    createdAt(join(directory, PROJECT_CONFIG_FILE), text);
  /** Read at most `limit` bytes of an open file, from its start. */
  const readBounded = (descriptor: number, limit: number): Buffer => {
    const bytes = Buffer.alloc(limit);
    let done = 0;
    while (done < limit) {
      const count = read(descriptor, bytes, done, limit - done, done);
      if (!(count > 0)) break;
      done += count;
    }
    return bytes.subarray(0, done);
  };
  return {
    directory: () => Effect.sync(() => resolve(cwd())),
    runFile: () => runFile,
    read: () =>
      Effect.flatMap(
        runFile,
        (
          run,
        ): Effect.Effect<
          Option.Option<ProjectConfigFile>,
          ProjectFileUnavailable | ProjectConfigNotAFile
        > => {
          if (run.given) {
            const found = fileAt(run.path);
            if (found === undefined) {
              return Effect.fail(
                new ProjectConfigNotAFile({ path: run.path, found: "nothing" }),
              );
            }
            // A directory at the name, through a link too: nameAt's `EISDIR`.
            return Effect.catchIf(
              found,
              (failure) => failure.code === "EISDIR",
              () =>
                Effect.fail(
                  new ProjectConfigNotAFile({
                    path: run.path,
                    found: "directory",
                  }),
                ),
            );
          }
          let directory = run.directory;
          while (true) {
            const found = fileIn(directory);
            if (found !== undefined) return found;
            // Only "nothing has that name" goes on to the directory above.
            const parent = dirname(directory);
            if (parent === directory) return Effect.succeed(Option.none());
            directory = parent;
          }
        },
      ),
    readHere: () =>
      Effect.flatMap(runFile, (run) =>
        run.given
          ? Effect.suspend(
              () => fileAt(run.path) ?? Effect.succeed(Option.none()),
            )
          : Effect.suspend(
              () => fileIn(resolve(cwd())) ?? Effect.succeed(Option.none()),
            ),
      ),
    directoryOf: (file) => Effect.sync(() => dirname(handed.known(file).path)),
    writable: (file) =>
      Effect.suspend(() => {
        const known = handed.known(file);
        const refusal = refusalOf(known);
        if (refusal !== undefined) return refused(known.path, refusal);
        // Reading too: a rewrite opens for both, and a file that may be written and not read would pass here and fail there.
        const asked = look(() =>
          accessSync(known.path, constants.R_OK | constants.W_OK),
        );
        return "code" in asked ? refused(known.path, asked.code) : Effect.void;
      }),
    creatableHere: () =>
      config === undefined
        ? Effect.suspend(() => {
            const where = look(() => resolve(cwd()));
            if ("code" in where) {
              return refused(PROJECT_CONFIG_FILE, where.code);
            }
            return creatable(where.facts);
          })
        : Effect.flatMap(runFile, (run) =>
            Effect.suspend(() => creatableAt(run.path)),
          ),
    createHere: (text) =>
      config === undefined
        ? Effect.suspend(
            (): Effect.Effect<ProjectConfigFile, ProjectFileUnavailable> => {
              const where = look(() => resolve(cwd()));
              if ("code" in where) {
                return refused(PROJECT_CONFIG_FILE, where.code);
              }
              return created(where.facts, text);
            },
          )
        : Effect.flatMap(runFile, (run) =>
            Effect.suspend(() => createdAt(run.path, text)),
          ),
    creatableIn: (directory) =>
      Effect.zipRight(
        absolute(directory, "creatableIn"),
        Effect.suspend(() => creatable(directory)),
      ),
    createIn: (directory, text) =>
      Effect.zipRight(
        absolute(directory, "createIn"),
        Effect.suspend(() => created(directory, text)),
      ),
    readPlainIn: (directory) =>
      Effect.zipRight(
        absolute(directory, "readPlainIn"),
        Effect.suspend(
          (): Effect.Effect<
            Option.Option<ProjectConfigFile>,
            ProjectFileUnavailable | ProjectFileNotPlain
          > => {
            const path = join(directory, PROJECT_CONFIG_FILE);
            const name = look(() => lstatSync(path));
            if ("code" in name) {
              return ABSENT.has(name.code)
                ? Effect.succeed(Option.none())
                : unavailable(path, name.code);
            }
            if (name.facts.isSymbolicLink()) return notPlain(path, "link");
            if (name.facts.isDirectory()) return unavailable(path, "EISDIR");
            // Not a file and not a directory: never opened.
            if (!name.facts.isFile()) return unavailable(path, "EINVAL");
            const opened = look(() => open(path, READ_NO_LINK));
            if ("code" in opened) {
              // A link put there since the look: what the look would have said.
              if (opened.code === "ELOOP") return notPlain(path, "link");
              return ABSENT.has(opened.code)
                ? Effect.succeed(Option.none())
                : unavailable(path, opened.code);
            }
            const descriptor = opened.facts;
            try {
              // What was opened, not what the name leads to by now.
              const facts = look(() => fstatSync(descriptor));
              if ("code" in facts) return unavailable(path, facts.code);
              if (facts.facts.isDirectory()) return unavailable(path, "EISDIR");
              if (!facts.facts.isFile()) return unavailable(path, "EINVAL");
              if (facts.facts.size > PROJECT_CONFIG_READ_LIMIT) {
                return notPlain(path, "too-long");
              }
              // One byte more than the bound: a file that grew since it was asked is refused all the same.
              const bytes = look(() =>
                readBounded(descriptor, PROJECT_CONFIG_READ_LIMIT + 1),
              );
              if ("code" in bytes) return unavailable(path, bytes.code);
              if (bytes.facts.length > PROJECT_CONFIG_READ_LIMIT) {
                return notPlain(path, "too-long");
              }
              const text = bytes.facts.toString("utf8");
              return Effect.succeed(
                Option.some(
                  handed.remember(Object.freeze({ text, path }), {
                    path,
                    nofollow: true,
                  }),
                ),
              );
            } finally {
              look(() => closeSync(descriptor));
            }
          },
        ),
      ),
    readAbove: (directory) =>
      Effect.zipRight(
        absolute(directory, "readAbove"),
        Effect.sync((): Option.Option<string> => {
          // The parent is computed here, never by the caller: the directory handed in is not looked in.
          let current = dirname(directory);
          let previous = directory;
          while (current !== previous) {
            const path = join(current, PROJECT_CONFIG_FILE);
            const name = look(() => lstatSync(path));
            if (!("code" in name)) return Option.some(path);
            if (!ABSENT.has(name.code)) return Option.none();
            previous = current;
            current = dirname(current);
          }
          return Option.none();
        }),
      ),
    rewrite: <Refusal>(
      file: ProjectConfigFile,
      change: (text: string) => Either.Either<string, Refusal>,
    ) =>
      Effect.suspend(
        (): Effect.Effect<Option.Option<Refusal>, ProjectFileUnavailable> => {
          const known = handed.known(file);
          const { path } = known;
          // A file no link may lead to is opened with nothing looked at first: the open's `O_NOFOLLOW` is the look.
          if (!known.nofollow) {
            const refusal = refusalOf(known);
            if (refusal !== undefined) return refused(path, refusal);
          }
          const opened = look(() =>
            open(path, known.nofollow ? REWRITE_NO_LINK : REWRITE),
          );
          if ("code" in opened) return refused(path, opened.code);
          const descriptor = opened.facts;
          try {
            // What was opened, not what the name leads to by now.
            const facts = look(() => fstatSync(descriptor));
            if ("code" in facts) return refused(path, facts.code);
            if (facts.facts.isDirectory()) return refused(path, "EISDIR");
            if (!facts.facts.isFile()) return refused(path, "EINVAL");
            const read = look(() => readFileSync(descriptor, "utf8"));
            if ("code" in read) return refused(path, read.code);
            // Outside any catch of this adapter: a throw of `change` is its caller's defect, not a failure of the file.
            const changed = change(read.facts);
            if (Either.isLeft(changed)) {
              return Effect.succeed(Option.some(changed.left));
            }
            const bytes = Buffer.from(changed.right, "utf8");
            const written = look(() => {
              writeWhole(write, descriptor, bytes);
              // Last, and in bytes: until here the file is never shorter than it was.
              ftruncateSync(descriptor, bytes.length);
              return fstatSync(descriptor).nlink;
            });
            if ("code" in written) return refused(path, written.code);
            // Written, to a file that had a name when it was opened and has none now: removed, or replaced by another, while this ran. Compared with the count at the open, so a file system that counts no names at all is not taken for a file that is gone.
            if (facts.facts.nlink > 0 && written.facts === 0) {
              return refused(path, "ENOENT");
            }
            return Effect.succeed(Option.none());
          } finally {
            // A close the system refuses changes nothing of what was answered: the bytes were written, or were not, before it.
            look(() => closeSync(descriptor));
          }
        },
      ),
  };
};
