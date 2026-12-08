import { posix } from "node:path";
import { Effect, Either, Option } from "effect";
import { handedOut } from "../host/handed-out.ts";
import {
  PROJECT_CONFIG_FILE,
  PROJECT_CONFIG_READ_LIMIT,
  type ProjectConfigFile,
  ProjectConfigNotAFile,
  type ProjectConfigService,
  type RunFile,
} from "../host/project-config.ts";
import {
  ProjectFileNotPlain,
  ProjectFileUnavailable,
} from "../host/project-directory.ts";
import type { MemoryFiles } from "./memory-files.ts";

/**
 * A `bunny.jsonc` as the in-memory `ProjectConfig` holds it: its text, and
 * the system's code for refusing a write when it is not to be written; or
 * the system's code for why it cannot be read; or a symbolic link, to an
 * absolute path or one relative to the link's directory.
 *
 * `unwritableAfter` is a file that takes some writes and then no more: it
 * is found writable and rewritten `writes` times, and from then on every
 * write is refused with `code`. It is how a test fails the second of two
 * rewrites and not the first. A rewrite whose change is refused writes
 * nothing and is not counted.
 *
 * A `link` is followed by `read`, `readHere` and the rewrite of what they
 * handed out, as the system follows one; one that leads nowhere is
 * `ENOENT`. `readPlainIn` refuses it, `readAbove` finds it, and a link put
 * at the name of a file handed out by `readPlainIn`, `createIn` or
 * `createHere` makes its rewrite fail with `ELOOP`.
 */
export type MemoryConfigFile =
  | {
      readonly text: string;
      readonly unwritable?: string;
      readonly unwritableAfter?: {
        readonly writes: number;
        readonly code: string;
      };
      readonly unreadable?: never;
      readonly link?: never;
    }
  | {
      readonly unreadable: string;
      readonly text?: never;
      readonly link?: never;
    }
  | {
      readonly link: string;
      readonly text?: never;
      readonly unreadable?: never;
    };

export interface MemoryConfigHost {
  /** The working directory. */
  readonly cwd?: string;
  /** The system's code for refusing to make a file in `directory` (the run's file's directory, for `createHere`), asked on every call; nothing when one can be made. */
  readonly uncreatable?: (directory: string) => string | undefined;
  /** The file the service is bound to, an absolute path of any name: the run's file in place of the working directory's `bunny.jsonc`. A relative one is a defect of every call that acts on the run's file. */
  readonly config?: string;
}

/** What the service remembers of a file it handed out: where its name is, and whether a link may lead from that name to the file. */
interface Remembered {
  readonly path: string;
  readonly nofollow: boolean;
}

/** How many links in a row are followed before a path is said to loop, as the system says `ELOOP`. */
const MAX_LINKS = 40;

/** A directory handed in must be absolute, as for the live service. */
const absolute = (directory: string, method: string) =>
  posix.isAbsolute(directory)
    ? Effect.void
    : Effect.dieMessage(
        `ProjectConfig.${method} was handed a relative directory.`,
      );

/**
 * The run's file of a service working in `from`, bound to `config` or not,
 * or a defect when `config` is relative, as for the live service.
 */
const runFileOf = (
  from: string,
  config: string | undefined,
): Effect.Effect<RunFile> => {
  if (config === undefined) {
    return Effect.succeed({
      path: posix.join(from, PROJECT_CONFIG_FILE),
      directory: from,
      given: false,
    });
  }
  return posix.isAbsolute(config)
    ? Effect.succeed({
        path: config,
        directory: posix.dirname(config),
        given: true,
      })
    : Effect.dieMessage("ProjectConfig was bound to a relative path.");
};

/** Whether `directory` stands in a world that holds no directories of its own: the working directory and those above it are there, and so is any directory something lives under. */
const directoryThere = (
  from: string,
  directory: string,
  holdsSomething: (directory: string) => boolean,
): boolean =>
  from === directory ||
  from.startsWith(directory === "/" ? "/" : `${directory}/`) ||
  holdsSomething(directory);

/**
 * A bound `read`: the run's file looked at by `look`, which answers
 * nothing for a name nothing has. Nothing there is `ProjectConfigNotAFile`
 * `nothing`, and a directory there (`EISDIR`, through a link too) is
 * `ProjectConfigNotAFile` `directory`.
 */
const boundRead = (
  path: string,
  look: (
    path: string,
  ) =>
    | Effect.Effect<Option.Option<ProjectConfigFile>, ProjectFileUnavailable>
    | undefined,
): Effect.Effect<
  Option.Option<ProjectConfigFile>,
  ProjectFileUnavailable | ProjectConfigNotAFile
> =>
  Effect.suspend(() => {
    const found = look(path);
    if (found === undefined) {
      return Effect.fail(new ProjectConfigNotAFile({ path, found: "nothing" }));
    }
    return Effect.catchIf(
      found,
      (failure) => failure.code === "EISDIR",
      () =>
        Effect.fail(new ProjectConfigNotAFile({ path, found: "directory" })),
    );
  });

/**
 * `ProjectConfig` over files held in memory. `files` maps an absolute path
 * to its file and may be changed between calls. A file `createHere` or
 * `createIn` makes is put into the map as a plain text.
 */
export const memoryProjectConfig = (
  files: Map<string, MemoryConfigFile>,
  host: MemoryConfigHost | string = {},
): ProjectConfigService => {
  const {
    cwd = "/work",
    uncreatable = () => undefined,
    config,
  }: MemoryConfigHost = typeof host === "string" ? { cwd: host } : host;
  const from = posix.resolve(cwd);
  const runFile = runFileOf(from, config);
  /** A directory, as the map holds one: something lives under it. */
  const holdsSomething = (directory: string) => {
    const prefix = directory === "/" ? "/" : `${directory}/`;
    for (const path of files.keys()) {
      if (path.startsWith(prefix)) return true;
    }
    return false;
  };
  const handed = handedOut<ProjectConfigFile, Remembered>();
  const unavailable = (path: string, code: string) =>
    new ProjectFileUnavailable({ path, operation: "write", code });
  /** Where a path leads once every link at it is followed: the entry there, or the system's code for a path that leads nowhere or loops. */
  const followed = (
    path: string,
  ):
    | { readonly path: string; readonly held: MemoryConfigFile | undefined }
    | { readonly code: string } => {
    let at = path;
    for (let step = 0; step <= MAX_LINKS; step += 1) {
      const held = files.get(at);
      if (held?.link === undefined) {
        return step > 0 && held === undefined && !holdsSomething(at)
          ? { code: "ENOENT" }
          : { path: at, held };
      }
      at = posix.resolve(posix.dirname(at), held.link);
    }
    return { code: "ELOOP" };
  };
  /** The file at the path remembered for `file`, as it is now, or why it cannot be written. An object this service did not hand out dies here. */
  const current = (file: ProjectConfigFile) =>
    Effect.suspend(() => {
      const known = handed.known(file);
      const named = files.get(known.path);
      if (known.nofollow && named?.link !== undefined) {
        return Effect.fail(unavailable(known.path, "ELOOP"));
      }
      const target = followed(known.path);
      if ("code" in target) {
        return Effect.fail(unavailable(known.path, target.code));
      }
      const { held } = target;
      if (held === undefined) {
        return Effect.fail(
          unavailable(
            known.path,
            holdsSomething(target.path) ? "EISDIR" : "ENOENT",
          ),
        );
      }
      if (held.unreadable !== undefined) {
        return Effect.fail(unavailable(known.path, held.unreadable));
      }
      if (held.text === undefined) {
        return Effect.fail(unavailable(known.path, "EINVAL"));
      }
      if (held.unwritable !== undefined) {
        return Effect.fail(unavailable(known.path, held.unwritable));
      }
      if (
        held.unwritableAfter !== undefined &&
        held.unwritableAfter.writes <= 0
      ) {
        return Effect.fail(unavailable(known.path, held.unwritableAfter.code));
      }
      return Effect.succeed({ target: target.path, held, text: held.text });
    });
  /** The file at `path`, followed through a link, handed out; a failure when it is there and cannot be read (a directory is `EISDIR`); nothing when nothing has the name. */
  const fileAt = (
    path: string,
  ):
    | Effect.Effect<Option.Option<ProjectConfigFile>, ProjectFileUnavailable>
    | undefined => {
    const fail = (code: string) =>
      Effect.fail(
        new ProjectFileUnavailable({ path, operation: "read", code }),
      );
    if (!files.has(path)) {
      return holdsSomething(path) ? fail("EISDIR") : undefined;
    }
    const target = followed(path);
    if ("code" in target) return fail(target.code);
    const file = target.held;
    if (file === undefined) {
      return fail(holdsSomething(target.path) ? "EISDIR" : "ENOENT");
    }
    if (file.unreadable !== undefined) return fail(file.unreadable);
    if (file.text === undefined) return fail("EINVAL");
    return Effect.succeed(
      Option.some(
        handed.remember(Object.freeze({ text: file.text, path }), {
          path,
          nofollow: false,
        }),
      ),
    );
  };
  const fileIn = (directory: string) =>
    fileAt(posix.join(directory, PROJECT_CONFIG_FILE));
  /** Where a file at `path` would be made, or why it cannot be: for the bound file, a directory that is not there; then the host's refusal, then anything that has the name, whatever it is. */
  const creatableAt = (path: string, bound = false) =>
    Effect.suspend(() => {
      const directory = posix.dirname(path);
      if (bound && !directoryThere(from, directory, holdsSomething)) {
        return Effect.fail(unavailable(path, "ENOENT"));
      }
      const refusal = uncreatable(directory);
      if (refusal !== undefined) return Effect.fail(unavailable(path, refusal));
      return files.has(path) || holdsSomething(path)
        ? Effect.fail(unavailable(path, "EEXIST"))
        : Effect.succeed(path);
    });
  const creatable = (directory: string) =>
    creatableAt(posix.join(directory, PROJECT_CONFIG_FILE));
  const createdAt = (path: string, text: string, bound = false) =>
    Effect.map(creatableAt(path, bound), (path) => {
      files.set(path, { text });
      return handed.remember(Object.freeze({ text, path }), {
        path,
        nofollow: true,
      });
    });
  const created = (directory: string, text: string) =>
    createdAt(posix.join(directory, PROJECT_CONFIG_FILE), text);
  return {
    directory: () => Effect.succeed(from),
    runFile: () => runFile,
    read: () =>
      Effect.flatMap(
        runFile,
        (
          run,
        ): Effect.Effect<
          Option.Option<ProjectConfigFile>,
          ProjectFileUnavailable | ProjectConfigNotAFile
        > =>
          run.given
            ? boundRead(run.path, fileAt)
            : Effect.suspend(() => {
                let directory = from;
                while (true) {
                  const found = fileIn(directory);
                  if (found !== undefined) return found;
                  const parent = posix.dirname(directory);
                  if (parent === directory) {
                    return Effect.succeed(Option.none());
                  }
                  directory = parent;
                }
              }),
      ),
    readHere: () =>
      Effect.flatMap(runFile, (run) =>
        Effect.suspend(() => fileAt(run.path) ?? Effect.succeed(Option.none())),
      ),
    directoryOf: (file) =>
      Effect.sync(() => posix.dirname(handed.known(file).path)),
    writable: (file) => Effect.asVoid(current(file)),
    creatableHere: () =>
      Effect.flatMap(runFile, (run) =>
        Effect.asVoid(creatableAt(run.path, run.given)),
      ),
    createHere: (text) =>
      Effect.flatMap(runFile, (run) => createdAt(run.path, text, run.given)),
    creatableIn: (directory) =>
      Effect.zipRight(
        absolute(directory, "creatableIn"),
        Effect.asVoid(creatable(directory)),
      ),
    createIn: (directory, text) =>
      Effect.zipRight(
        absolute(directory, "createIn"),
        created(directory, text),
      ),
    readPlainIn: (directory) =>
      Effect.zipRight(
        absolute(directory, "readPlainIn"),
        Effect.suspend(
          (): Effect.Effect<
            Option.Option<ProjectConfigFile>,
            ProjectFileUnavailable | ProjectFileNotPlain
          > => {
            const path = posix.join(directory, PROJECT_CONFIG_FILE);
            const file = files.get(path);
            if (file === undefined) return Effect.succeed(Option.none());
            if (file.link !== undefined) {
              return Effect.fail(
                new ProjectFileNotPlain({ path, why: "link" }),
              );
            }
            if (file.unreadable !== undefined) {
              return Effect.fail(
                new ProjectFileUnavailable({
                  path,
                  operation: "read",
                  code: file.unreadable,
                }),
              );
            }
            // The bound is on what is stored: bytes, not characters.
            if (
              new TextEncoder().encode(file.text).length >
              PROJECT_CONFIG_READ_LIMIT
            ) {
              return Effect.fail(
                new ProjectFileNotPlain({ path, why: "too-long" }),
              );
            }
            return Effect.succeed(
              Option.some(
                handed.remember(Object.freeze({ text: file.text, path }), {
                  path,
                  nofollow: true,
                }),
              ),
            );
          },
        ),
      ),
    readAbove: (directory) =>
      Effect.zipRight(
        absolute(directory, "readAbove"),
        Effect.sync(() => {
          let current = posix.dirname(posix.resolve(directory));
          let previous = posix.resolve(directory);
          while (current !== previous) {
            const path = posix.join(current, PROJECT_CONFIG_FILE);
            // Anything with the name, read or not: a link, one that cannot be read.
            if (files.has(path)) return Option.some(path);
            previous = current;
            current = posix.dirname(current);
          }
          return Option.none<string>();
        }),
      ),
    rewrite: (file, change) =>
      Effect.map(current(file), ({ target, held, text }) =>
        Either.match(change(text), {
          onLeft: (refusal) => Option.some(refusal),
          onRight: (written) => {
            files.set(target, {
              ...held,
              text: written,
              ...(held.unwritableAfter === undefined
                ? {}
                : {
                    unwritableAfter: {
                      ...held.unwritableAfter,
                      writes: held.unwritableAfter.writes - 1,
                    },
                  }),
            });
            return Option.none();
          },
        }),
      ),
  };
};

/**
 * Refusals of the system's that a tree in memory cannot stand for by its
 * shape, by absolute path, for `memoryProjectConfigOn`. A test sets and
 * clears them as it goes, as `MemoryDirectoryRefusals` for
 * `memoryProjectDirectory`:
 *
 * - `read`: the file at that path cannot be read, with that code;
 * - `write`: it cannot be written (`writable` and `rewrite`);
 * - `writeAfter`: it takes `writes` more writes, then each is refused with
 *   `code`. A rewrite whose change is refused writes nothing and is not
 *   counted;
 * - `create`: no file can be made in that directory.
 */
export interface MemoryConfigRefusals {
  read?: Record<string, string>;
  write?: Record<string, string>;
  writeAfter?: Record<string, { writes: number; code: string }>;
  create?: Record<string, string>;
}

/**
 * `ProjectConfig` over a file tree held in memory, the one a template's
 * clone and `memoryProjectDirectory` write: links are followed as that
 * tree follows them, and a file made is a file of the tree. `cwd` is the
 * working directory. What the tree cannot stand for by its shape is set in
 * `refusals`. `config`, an absolute path of any name, binds the service to
 * that file, as `MemoryConfigHost.config` does.
 */
export const memoryProjectConfigOn = (
  files: MemoryFiles,
  cwd: string = files.cwd,
  refusals: MemoryConfigRefusals = {},
  config?: string,
): ProjectConfigService => {
  const from = posix.resolve(cwd);
  const runFile = runFileOf(from, config);
  const handed = handedOut<ProjectConfigFile, Remembered>();
  const refused = (path: string, code: string) =>
    Effect.fail(new ProjectFileUnavailable({ path, operation: "write", code }));
  const unreadable = (path: string, code: string) =>
    Effect.fail(new ProjectFileUnavailable({ path, operation: "read", code }));
  /** Why `path`'s file cannot be read through its name, or its text. */
  const textAt = (
    path: string,
  ): { readonly text: string } | { readonly code: string } => {
    let target: string;
    try {
      target = files.resolve(path);
    } catch {
      return { code: "ELOOP" };
    }
    if (files.isDirectory(target)) return { code: "EISDIR" };
    const code = refusals.read?.[target] ?? refusals.read?.[path];
    if (code !== undefined) return { code };
    const file = files.read(path);
    return file === undefined ? { code: "ENOENT" } : { text: file.content };
  };
  const fileAt = (
    path: string,
  ):
    | Effect.Effect<Option.Option<ProjectConfigFile>, ProjectFileUnavailable>
    | undefined => {
    if (!files.exists(path)) return undefined;
    const read = textAt(path);
    if ("code" in read) return unreadable(path, read.code);
    return Effect.succeed(
      Option.some(
        handed.remember(Object.freeze({ text: read.text, path }), {
          path,
          nofollow: false,
        }),
      ),
    );
  };
  /** Why the file handed out cannot be written now, or its text and where it is. */
  const current = (file: ProjectConfigFile) =>
    Effect.suspend(() => {
      const known = handed.known(file);
      const { path } = known;
      if (known.nofollow && files.isLink(path)) return refused(path, "ELOOP");
      if (!files.exists(path)) return refused(path, "ENOENT");
      const read = textAt(path);
      if ("code" in read) return refused(path, read.code);
      const target = files.resolve(path);
      const code = refusals.write?.[target] ?? refusals.write?.[path];
      if (code !== undefined) return refused(path, code);
      const after =
        refusals.writeAfter?.[target] ?? refusals.writeAfter?.[path];
      if (after !== undefined && after.writes <= 0) {
        return refused(path, after.code);
      }
      return Effect.succeed({ path, target, text: read.text, after });
    });
  const fileIn = (directory: string) =>
    fileAt(posix.join(directory, PROJECT_CONFIG_FILE));
  /** Where a file at `path` would be made, or why it cannot be: for the bound file, a directory that is not there; then the refusal set for its directory, then anything that has the name. */
  const creatableAt = (path: string, bound = false) =>
    Effect.suspend(() => {
      const directory = posix.dirname(path);
      if (
        bound &&
        !directoryThere(from, directory, (at) => files.isDirectory(at))
      ) {
        return refused(path, "ENOENT");
      }
      const code = refusals.create?.[directory];
      if (code !== undefined) return refused(path, code);
      return files.exists(path)
        ? refused(path, "EEXIST")
        : Effect.succeed(path);
    });
  const createdAt = (path: string, text: string, bound = false) =>
    Effect.map(creatableAt(path, bound), (path) => {
      files.write(path, text);
      return handed.remember(Object.freeze({ text, path }), {
        path,
        nofollow: true,
      });
    });
  const creatable = (directory: string) =>
    creatableAt(posix.join(directory, PROJECT_CONFIG_FILE));
  const created = (directory: string, text: string) =>
    createdAt(posix.join(directory, PROJECT_CONFIG_FILE), text);
  return {
    directory: () => Effect.succeed(from),
    runFile: () => runFile,
    read: () =>
      Effect.flatMap(
        runFile,
        (
          run,
        ): Effect.Effect<
          Option.Option<ProjectConfigFile>,
          ProjectFileUnavailable | ProjectConfigNotAFile
        > =>
          run.given
            ? boundRead(run.path, fileAt)
            : Effect.suspend(() => {
                let directory = from;
                while (true) {
                  const found = fileIn(directory);
                  if (found !== undefined) return found;
                  const parent = posix.dirname(directory);
                  if (parent === directory) {
                    return Effect.succeed(Option.none());
                  }
                  directory = parent;
                }
              }),
      ),
    readHere: () =>
      Effect.flatMap(runFile, (run) =>
        Effect.suspend(() => fileAt(run.path) ?? Effect.succeed(Option.none())),
      ),
    directoryOf: (file) =>
      Effect.sync(() => posix.dirname(handed.known(file).path)),
    writable: (file) => Effect.asVoid(current(file)),
    creatableHere: () =>
      Effect.flatMap(runFile, (run) =>
        Effect.asVoid(creatableAt(run.path, run.given)),
      ),
    createHere: (text) =>
      Effect.flatMap(runFile, (run) => createdAt(run.path, text, run.given)),
    creatableIn: (directory) =>
      Effect.zipRight(
        absolute(directory, "creatableIn"),
        Effect.asVoid(creatable(directory)),
      ),
    createIn: (directory, text) =>
      Effect.zipRight(
        absolute(directory, "createIn"),
        created(directory, text),
      ),
    readPlainIn: (directory) =>
      Effect.zipRight(
        absolute(directory, "readPlainIn"),
        Effect.suspend(
          (): Effect.Effect<
            Option.Option<ProjectConfigFile>,
            ProjectFileUnavailable | ProjectFileNotPlain
          > => {
            const path = posix.join(directory, PROJECT_CONFIG_FILE);
            if (files.isLink(path)) {
              return Effect.fail(
                new ProjectFileNotPlain({ path, why: "link" }),
              );
            }
            if (!files.exists(path)) return Effect.succeed(Option.none());
            const read = textAt(path);
            if ("code" in read) return unreadable(path, read.code);
            if (
              new TextEncoder().encode(read.text).length >
              PROJECT_CONFIG_READ_LIMIT
            ) {
              return Effect.fail(
                new ProjectFileNotPlain({ path, why: "too-long" }),
              );
            }
            return Effect.succeed(
              Option.some(
                handed.remember(Object.freeze({ text: read.text, path }), {
                  path,
                  nofollow: true,
                }),
              ),
            );
          },
        ),
      ),
    readAbove: (directory) =>
      Effect.zipRight(
        absolute(directory, "readAbove"),
        Effect.sync(() => {
          let current = posix.dirname(posix.resolve(directory));
          let previous = posix.resolve(directory);
          while (current !== previous) {
            const path = posix.join(current, PROJECT_CONFIG_FILE);
            if (files.exists(path)) return Option.some(path);
            previous = current;
            current = posix.dirname(current);
          }
          return Option.none<string>();
        }),
      ),
    rewrite: (file, change) =>
      Effect.map(current(file), ({ target, text, after }) =>
        Either.match(change(text), {
          onLeft: (refusal) => Option.some(refusal),
          onRight: (written) => {
            files.write(target, written, files.read(target)?.mode ?? 0o644);
            if (after !== undefined) after.writes -= 1;
            return Option.none();
          },
        }),
      ),
  };
};
