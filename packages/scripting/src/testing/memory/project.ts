import { posix } from "node:path";
import { isPlainFileName, UnsafeProjectPath } from "@bunny.net/effect-kit";
import type { MemoryFiles } from "@bunny.net/effect-kit/testing";
import { Effect, Option } from "effect";
import {
  DirectoryExists,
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
