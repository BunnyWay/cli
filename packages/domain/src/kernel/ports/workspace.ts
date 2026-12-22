/**
 * The port to the files in the working directory while an action runs: what
 * a template clone left behind, a project's `.env`. A `local` field is read
 * once by the interface before anything runs (`LocalFiles`); this is for a
 * use case that needs to look again mid-action, or to change a file.
 *
 * Paths are relative to the working directory, with `/`, and never leave it:
 * every adapter refuses an absolute path or one through `..`, so a name built
 * from an answer or a flag can't reach the rest of the machine. Writes are
 * atomic and never through a symbolic link out of the working directory
 * (the CLI's adapter uses the same safe writer as `bunny.jsonc` and `.env`).
 * A dry run reads through and records every change instead of making it.
 */
import { Context, Data, Effect, Layer } from "effect";
import type { LocalPlan } from "./plan.ts";

/** It couldn't be read or changed: outside the working directory, not a file, no permission. */
export class WorkspaceFailed extends Data.TaggedError("WorkspaceFailed")<{
  readonly path: string;
  readonly reason: string;
}> {
  override get message() {
    return `Couldn't use ${this.path}: ${this.reason}`;
  }
}

/** One file a directory holds: its path under the directory, and its size. */
export interface WorkspaceFile {
  readonly path: string;
  /** Bytes, from a stat. */
  readonly size: number;
}

/** What `files` lists: every file, and the symbolic links met on the way (as in `LocalDirectory`). */
export interface WorkspaceListing {
  readonly files: ReadonlyArray<WorkspaceFile>;
  readonly links?: ReadonlyArray<string>;
}

/** Folders `files` never reads: version control and installed packages are never content, and can be huge. */
export const NEVER_READ: ReadonlySet<string> = new Set([".git", "node_modules"]);

export interface WriteOptions {
  /** It holds something private (a project's `.env`): readable by you only (0600), even if it existed. */
  readonly private?: boolean;
}

export interface WorkspaceService {
  /** Whether anything is at the path. */
  readonly exists: (path: string) => Effect.Effect<boolean, WorkspaceFailed>;
  /** The names in a directory, sorted; none when it doesn't exist. */
  readonly list: (dir: string) => Effect.Effect<ReadonlyArray<string>, WorkspaceFailed>;
  /**
   * Every file under a directory, with paths relative to it and `/`, and
   * sizes, sorted; none when it doesn't exist. Listed, not read (`LocalFile`
   * reads each when it's wanted); `.git` and `node_modules` are skipped. For
   * a use case that lists a directory after making it (a build's output).
   */
  readonly files: (dir: string) => Effect.Effect<WorkspaceListing, WorkspaceFailed>;
  /** A file's text, or undefined when there's no such file. */
  readonly read: (path: string) => Effect.Effect<string | undefined, WorkspaceFailed>;
  /** Write a file's text, atomically, making its directory. */
  readonly write: (path: string, text: string, options?: WriteOptions) => Effect.Effect<void, WorkspaceFailed>;
  /** Remove a file or a directory with everything in it. Nothing there is fine. */
  readonly remove: (path: string) => Effect.Effect<void, WorkspaceFailed>;
}

export class Workspace extends Context.Service<Workspace, WorkspaceService>()("@bunny.net/domain/Workspace") {}

/**
 * The path as the adapters take it (`a/b`), or a failure when it would leave
 * the working directory. The working directory itself (`.`) is `"."`, and
 * only where `root` allows it: it can be read (listed, its files), never
 * written or removed.
 */
export const insideWorkspace = (path: string, root = false) =>
  Effect.suspend(() => {
    const parts = path.replace(/\\/g, "/").split("/");
    const outside = path === "" || path.startsWith("/") || /^[A-Za-z]:/.test(path) || parts.includes("..");
    const clean = parts.filter((part) => part !== "" && part !== ".").join("/");
    if (!outside && clean === "" && root) return Effect.succeed(".");
    return outside || clean === ""
      ? Effect.fail(new WorkspaceFailed({ path, reason: "it isn't inside the working directory" }))
      : Effect.succeed(clean);
  });

/** Join path segments with `/`, for use cases building paths (`my-script/.github`). */
export const joinPath = (...parts: ReadonlyArray<string>) =>
  parts
    .flatMap((part) => part.split("/"))
    .filter((part) => part !== "" && part !== ".")
    .join("/");

/**
 * The port for a dry run, over the port it wraps: reads go through,
 * changes are recorded in `plan` and not made.
 */
export const workspacePlanning = (plan: LocalPlan): Layer.Layer<Workspace, never, Workspace> =>
  Layer.effect(
    Workspace,
    Effect.map(Workspace, (through) => ({
      exists: through.exists,
      list: through.list,
      files: through.files,
      read: through.read,
      write: (path, _text, options) =>
        Effect.map(insideWorkspace(path), (clean) => {
          plan.steps.push(`would write ${clean}${options?.private ? " (readable by you only)" : ""}`);
        }),
      remove: (path) =>
        Effect.flatMap(insideWorkspace(path), (clean) =>
          Effect.map(through.exists(clean), (there) => {
            if (there) plan.steps.push(`would remove ${clean}`);
          }),
        ),
    })),
  );

/**
 * The port over a map of path → text, for tests. A directory is any prefix
 * of a file's path, or a path in `dirs`; writes land in the map, so a test
 * reads back what a use case wrote; `private` ones land in `privateFiles` too.
 */
export const workspaceInMemory = (
  files: Map<string, string> = new Map(),
  options: { readonly dirs?: Set<string>; readonly privateFiles?: Set<string> } = {},
) => {
  const dirs = options.dirs ?? new Set<string>();
  const privateFiles = options.privateFiles ?? new Set<string>();
  const under = (dir: string) => (path: string) => dir === "." || path.startsWith(`${dir}/`);
  const below = (dir: string, path: string) => (dir === "." ? path : path.slice(dir.length + 1));
  return Layer.succeed(Workspace, {
    exists: (path) =>
      Effect.map(
        insideWorkspace(path),
        (clean) => files.has(clean) || dirs.has(clean) || [...files.keys(), ...dirs].some(under(clean)),
      ),
    list: (dir) =>
      Effect.map(insideWorkspace(dir, true), (clean) =>
        [...new Set([...files.keys(), ...dirs].filter(under(clean)).map((path) => below(clean, path).split("/")[0]))]
          .filter((name): name is string => name !== undefined)
          .sort(),
      ),
    files: (dir) =>
      Effect.map(insideWorkspace(dir, true), (clean) => ({
        files: [...files.entries()]
          .filter(([path]) => under(clean)(path))
          .map(([path, text]) => ({ path: below(clean, path), size: new TextEncoder().encode(text).length }))
          .filter(({ path }) => !path.split("/").some((part) => NEVER_READ.has(part)))
          .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
      })),
    read: (path) => Effect.map(insideWorkspace(path), (clean) => files.get(clean)),
    write: (path, text, writeOptions) =>
      Effect.map(insideWorkspace(path), (clean) => {
        files.set(clean, text);
        if (writeOptions?.private) privateFiles.add(clean);
      }),
    remove: (path) =>
      Effect.map(insideWorkspace(path), (clean) => {
        for (const key of [...files.keys()]) if (key === clean || under(clean)(key)) files.delete(key);
        for (const key of [...dirs]) if (key === clean || under(clean)(key)) dirs.delete(key);
      }),
  });
};
