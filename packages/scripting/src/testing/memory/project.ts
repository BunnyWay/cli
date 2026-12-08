import { posix } from "node:path";
import {
  isPlainFileName,
  PLAIN_FILE_LIMIT,
  PROJECT_CONFIG_FILE,
  PROJECT_CONFIG_READ_LIMIT,
  PROJECT_STATE_DIRECTORY,
  UnsafeProjectPath,
} from "@bunny.net/effect-kit";
import type { MemoryFiles } from "@bunny.net/effect-kit/testing";
import { Effect, Option } from "effect";
import { SCRIPT_LINK_FILE } from "../../project/domain/link.ts";
import {
  directoriesBelow,
  NESTED_BUDGET,
  type NestedFile,
  type NestedWalk,
  nestedRead,
} from "../../project/domain/nested.ts";
import {
  DirectoryExists,
  type FetchedProject,
  fetchedProject,
  ignoring,
  lockfileManagerAmong,
  PACKAGE_MANAGERS,
  type PackageManager,
  spent,
  TemplateFetchFailed,
} from "../../project/domain/scaffold.ts";
import type { PackageManagersService } from "../../project/ports/package-managers.ts";
import type { ProjectFilesService } from "../../project/ports/project-files.ts";
import type { TemplateSourceService } from "../../project/ports/template-source.ts";

/** What a repository holds, by path, for the in-memory `TemplateSource`. */
export type MemoryTemplates = Readonly<
  Record<string, Readonly<Record<string, string>>>
>;

/** What git would say of a repository this source does not hold. */
export const NO_SUCH_REPOSITORY = "fatal: repository not found";

/**
 * `TemplateSource` over a file tree held in memory: a fetch copies the
 * repository's files into the directory, with the `.git` a clone leaves.
 */
export const memoryTemplateSource = (
  files: MemoryFiles,
  templates: MemoryTemplates,
): TemplateSourceService => ({
  fetch: (template, directory) =>
    Effect.gen(function* () {
      if (files.exists(directory)) {
        return yield* Effect.fail(new DirectoryExists({ directory }));
      }
      const held = templates[template.repository];
      if (held === undefined) {
        return yield* Effect.fail(
          new TemplateFetchFailed({ words: NO_SUCH_REPOSITORY }),
        );
      }
      files.write(posix.join(directory, ".git", "HEAD"), "ref: main\n");
      for (const [path, content] of Object.entries(held)) {
        files.write(posix.join(directory, path), content);
      }
      return fetchedProject(directory, template);
    }),
});

export interface MemoryProjectFilesOptions {
  /** Runs inside `strip`, after its names are checked and before anything is removed: to hold it open, or to fail it as the file system would. */
  readonly duringStrip?: Effect.Effect<void, UnsafeProjectPath>;
}

const GITIGNORE = ".gitignore";

/**
 * The text of the file at `path` and its size in bytes, when it is a plain
 * file, not a link, of at most `limit` bytes and `left` remain of the
 * walk's budget; a pass otherwise, and a stop for a file over what remains
 * (`nestedRead`, as on disk).
 */
const plainRead = (
  files: MemoryFiles,
  path: string,
  limit: number,
  left: number,
):
  | { readonly kind: "text"; readonly text: string; readonly bytes: number }
  | { readonly kind: "pass" }
  | { readonly kind: "stop" } => {
  const file = files.read(path);
  if (files.isLink(path) || file === undefined) return { kind: "pass" };
  const bytes = new TextEncoder().encode(file.content).length;
  switch (nestedRead(bytes, limit, left)) {
    case "pass":
      return { kind: "pass" };
    case "stop":
      return { kind: "stop" };
    case "read":
      return { kind: "text", text: file.content, bytes };
  }
};

/** `ProjectFiles` over a file tree held in memory. */
export const memoryProjectFiles = (
  files: MemoryFiles,
  options: MemoryProjectFilesOptions = {},
): ProjectFilesService => ({
  exists: (path) => Effect.sync(() => files.exists(path)),
  strip: (given, names) =>
    Effect.gen(function* () {
      const project = spent(given);
      for (const name of names) {
        if (!isPlainFileName(name)) {
          return yield* Effect.fail(
            new UnsafeProjectPath({
              path: posix.join(project.directory, name),
            }),
          );
        }
      }
      yield* options.duringStrip ?? Effect.void;
      for (const name of names) {
        files.removeTree(posix.join(project.directory, name));
      }
    }),
  discard: (given) =>
    Effect.sync(() => files.removeTree(spent(given).directory)),
  hasPackageJson: (project) =>
    Effect.sync(
      () =>
        files.read(posix.join(project.directory, "package.json")) !== undefined,
    ),
  ignore: (given, entry) =>
    Effect.suspend(() => {
      const project = spent(given);
      const path = posix.join(project.directory, GITIGNORE);
      const inside = files
        .resolve(path)
        .startsWith(`${files.resolve(project.directory)}/`);
      if (!inside) return Effect.fail(new UnsafeProjectPath({ path }));
      const text = ignoring(files.read(path)?.content ?? "", entry);
      if (Option.isSome(text)) {
        files.write(path, text.value, files.read(path)?.mode ?? 0o644);
      }
      return Effect.void;
    }),
  filesBelow: <A>(
    given: FetchedProject,
    judge: (file: NestedFile) => Option.Option<A>,
  ): Effect.Effect<NestedWalk<A>> =>
    Effect.sync(() => {
      const project = spent(given);
      const found: A[] = [];
      let left = NESTED_BUDGET;
      for (const directory of directoriesBelow(
        project.directory,
        posix.join,
        (listed) => files.entries(listed),
      )) {
        const state = posix.join(directory, PROJECT_STATE_DIRECTORY);
        const stateIsDirectory =
          !files.isLink(state) && files.isDirectory(state);
        const names: ReadonlyArray<
          readonly [NestedFile["kind"], string, number]
        > = [
          [
            "config",
            posix.join(directory, PROJECT_CONFIG_FILE),
            PROJECT_CONFIG_READ_LIMIT,
          ],
          ...(stateIsDirectory
            ? [
                [
                  "link",
                  posix.join(state, SCRIPT_LINK_FILE),
                  PLAIN_FILE_LIMIT,
                ] as const,
              ]
            : []),
        ];
        for (const [kind, path, limit] of names) {
          const read = plainRead(files, path, limit, left);
          switch (read.kind) {
            case "stop":
              return { found, cut: true };
            case "pass":
              continue;
            case "text": {
              left -= read.bytes;
              const judged = judge({ kind, path, directory, text: read.text });
              if (Option.isSome(judged)) found.push(judged.value);
              continue;
            }
          }
          // Every case above leaves the loop's turn, so a read with no case would arrive here, and it does not compile.
          read satisfies never;
        }
      }
      return { found, cut: false };
    }),
});

/**
 * `PackageManagers` over a list of what is installed and a file tree held
 * in memory: the lockfile's manager when it is installed, else the first
 * installed, in the order the list of all managers has.
 */
export const memoryPackageManagers = (
  files: MemoryFiles,
  installed: () => ReadonlyArray<PackageManager>,
): PackageManagersService => ({
  choose: (directory) =>
    Effect.sync(() => {
      const present = installed();
      const lockfile = lockfileManagerAmong(
        (name) => files.read(posix.join(directory, name)) !== undefined,
      );
      const manager = Option.orElse(
        Option.filter(lockfile, (named) => present.includes(named)),
        () =>
          Option.fromNullable(
            PACKAGE_MANAGERS.find((candidate) => present.includes(candidate)),
          ),
      );
      return Option.map(manager, (chosen) => ({
        manager: chosen,
        lockfile: Option.filter(lockfile, (named) => named !== chosen),
      }));
    }),
});
