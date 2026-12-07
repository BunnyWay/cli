import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  ftruncateSync,
  lstatSync,
  openSync,
  readFileSync,
  statSync,
  writeSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  handedOut,
  PROJECT_CONFIG_FILE,
  type ProjectConfigFile,
  type ProjectConfigService,
  ProjectFileUnavailable,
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
}

const HOST: ProjectConfigHost = {
  cwd: () => process.cwd(),
  write: writeSync,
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

/** Why the file a read answered cannot be written now, as a code, or nothing when it can be tried. Nothing under the name any more is a refusal here. */
const refusalOf = (path: string): string | undefined => {
  const name = nameAt(path);
  if ("refused" in name) return name.refused;
  return name.is === "absent" ? "ENOENT" : undefined;
};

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
 * symbolic link of that name is not followed: it has the name.
 */
const CREATE = "wx";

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
 */
export const liveProjectConfig = (
  host: Partial<ProjectConfigHost> = {},
): ProjectConfigService => {
  const { cwd, write } = { ...HOST, ...host };
  const handed = handedOut<ProjectConfigFile, string>();
  const refused = (path: string, code: string) =>
    Effect.fail(new ProjectFileUnavailable({ path, operation: "write", code }));
  const unavailable = (path: string, code: string) =>
    Effect.fail(new ProjectFileUnavailable({ path, operation: "read", code }));
  /** The file of that name in `directory`, looked at and then read, and handed out; a failure when it is there and cannot be read; nothing when nothing there has the name. */
  const fileIn = (
    directory: string,
  ):
    | Effect.Effect<Option.Option<ProjectConfigFile>, ProjectFileUnavailable>
    | undefined => {
    const path = join(directory, PROJECT_CONFIG_FILE);
    const name = nameAt(path);
    if ("refused" in name) return unavailable(path, name.refused);
    if (name.is === "absent") return undefined;
    try {
      const text = readFileSync(path, "utf8");
      return Effect.succeed(
        Option.some(handed.remember(Object.freeze({ text, path }), path)),
      );
    } catch (cause) {
      return unavailable(path, codeOf(cause));
    }
  };
  return {
    directory: () => Effect.sync(() => resolve(cwd())),
    read: () =>
      Effect.suspend(
        (): Effect.Effect<
          Option.Option<ProjectConfigFile>,
          ProjectFileUnavailable
        > => {
          let directory = resolve(cwd());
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
      Effect.suspend(
        () => fileIn(resolve(cwd())) ?? Effect.succeed(Option.none()),
      ),
    directoryOf: (file) => Effect.sync(() => dirname(handed.known(file))),
    writable: (file) =>
      Effect.suspend(() => {
        const path = handed.known(file);
        const refusal = refusalOf(path);
        if (refusal !== undefined) return refused(path, refusal);
        // Reading too: a rewrite opens for both, and a file that may be written and not read would pass here and fail there.
        const asked = look(() =>
          accessSync(path, constants.R_OK | constants.W_OK),
        );
        return "code" in asked ? refused(path, asked.code) : Effect.void;
      }),
    creatableHere: () =>
      Effect.suspend(() => {
        const where = look(() => resolve(cwd()));
        if ("code" in where) return refused(PROJECT_CONFIG_FILE, where.code);
        const path = join(where.facts, PROJECT_CONFIG_FILE);
        const asked = look(() =>
          accessSync(where.facts, constants.W_OK | constants.X_OK),
        );
        if ("code" in asked) return refused(path, asked.code);
        // The name itself, never where it leads: a link to nothing has the name.
        const name = look(() => lstatSync(path));
        if (!("code" in name)) return refused(path, "EEXIST");
        return ABSENT.has(name.code) ? Effect.void : refused(path, name.code);
      }),
    createHere: (text) =>
      Effect.suspend(
        (): Effect.Effect<ProjectConfigFile, ProjectFileUnavailable> => {
          const where = look(() => resolve(cwd()));
          if ("code" in where) return refused(PROJECT_CONFIG_FILE, where.code);
          const path = join(where.facts, PROJECT_CONFIG_FILE);
          // One open that makes the name or fails: nothing is looked at first, so nothing can take the name between a look and this.
          const opened = look(() => openSync(path, CREATE, CREATE_MODE));
          if ("code" in opened) return refused(path, opened.code);
          const descriptor = opened.facts;
          try {
            const bytes = Buffer.from(text, "utf8");
            const written = look(() => writeWhole(write, descriptor, bytes));
            // The file stays as far as it was written: removing is by name, and the name may be another file's by now.
            if ("code" in written) return refused(path, written.code);
            return Effect.succeed(
              handed.remember(Object.freeze({ text, path }), path),
            );
          } finally {
            look(() => closeSync(descriptor));
          }
        },
      ),
    rewrite: <Refusal>(
      file: ProjectConfigFile,
      change: (text: string) => Either.Either<string, Refusal>,
    ) =>
      Effect.suspend(
        (): Effect.Effect<Option.Option<Refusal>, ProjectFileUnavailable> => {
          const path = handed.known(file);
          const refusal = refusalOf(path);
          if (refusal !== undefined) return refused(path, refusal);
          const opened = look(() => openSync(path, REWRITE));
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
