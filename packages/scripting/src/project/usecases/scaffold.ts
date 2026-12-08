import {
  type ProcessNotStarted,
  ProcessRunner,
  type UnsafeProjectPath,
} from "@bunny.net/effect-kit";
import { Effect, Option } from "effect";
import {
  type DirectoryExists,
  type FetchedProject,
  type InstallConsent,
  type ManagerChoice,
  managerChoice,
  spent,
  type TemplateFetchFailed,
} from "../domain/scaffold.ts";
import type { Template } from "../domain/template.ts";
import { PackageManagers } from "../ports/package-managers.ts";
import { ProjectFiles } from "../ports/project-files.ts";
import { TemplateSource } from "../ports/template-source.ts";

/** What a template carries that a new project never keeps: the template's own history and release notes, and the CLI's state directory, which holds the template's own link file, if any (as a directory or as a link, it is removed as it is). */
const ALWAYS_STRIPPED = [".git", ".changeset", ".bunny"] as const;
/** The template's CI workflows, kept only when asked for. */
const CI_DIRECTORY = ".github";

/**
 * Make a project from a template: fetch it, then strip what a project does
 * not keep. Until the strip ends the directory is this use case's: a strip
 * that fails, dies or is interrupted removes it, so no half-made project
 * with the template's history is left behind. Once this succeeds the
 * directory is the caller's, and nothing later removes it.
 */
export const fetchTemplate = (
  template: Template,
  directory: string,
  keepCi: boolean,
): Effect.Effect<
  FetchedProject,
  DirectoryExists | TemplateFetchFailed | ProcessNotStarted | UnsafeProjectPath,
  TemplateSource | ProjectFiles
> =>
  Effect.gen(function* () {
    const source = yield* TemplateSource;
    const files = yield* ProjectFiles;
    const project = yield* source.fetch(template, directory);
    yield* files
      .strip(project, [...ALWAYS_STRIPPED, ...(keepCi ? [] : [CI_DIRECTORY])])
      .pipe(
        Effect.onExit((exit) =>
          exit._tag === "Success" ? Effect.void : files.discard(project),
        ),
      );
    return project;
  });

/**
 * The package manager to install a project with, for a project there is
 * consent for: without a consent this cannot be called, so no package
 * manager is looked for and none is run. None when the machine has none.
 */
export const chooseManager = (
  consent: InstallConsent,
): Effect.Effect<Option.Option<ManagerChoice>, never, PackageManagers> =>
  Effect.map(
    Effect.flatMap(PackageManagers, (managers) =>
      managers.choose(spent(consent).project.directory),
    ),
    Option.map((chosen) =>
      managerChoice(consent, chosen.manager, chosen.lockfile),
    ),
  );

/**
 * Install the project's dependencies, which runs the template's install
 * scripts. `installed` only when the install ran and exited 0; a manager
 * that can no longer be started, or exits otherwise, is `failed`.
 */
export const install = (
  choice: ManagerChoice,
): Effect.Effect<"installed" | "failed", never, ProcessRunner> =>
  Effect.flatMap(ProcessRunner, (runner) =>
    runner.run([spent(choice).manager, "install"], {
      cwd: choice.project.directory,
    }),
  ).pipe(
    Effect.map((result) =>
      result.exitCode === 0 ? ("installed" as const) : ("failed" as const),
    ),
    Effect.catchTag("ProcessNotStarted", () =>
      Effect.succeed("failed" as const),
    ),
  );

/** What a project's `.gitignore` gains: the CLI's state directory, which other commands write into (a pulled `.env`; a link file an older CLI wrote). `init` writes nothing there. */
const IGNORED_STATE = ".bunny/";

/**
 * Make the project a git repository and keep the CLI's state directory out
 * of it. What `git init` exits with is not looked at, as the command this
 * replaces did not. A `git init` that cannot be started is a defect: the
 * fetch ran `git` a moment before, so either `git` or the project's
 * directory has gone since, and neither is a state to word for a person.
 */
export const initialiseGit = (
  project: FetchedProject,
): Effect.Effect<void, UnsafeProjectPath, ProcessRunner | ProjectFiles> =>
  Effect.gen(function* () {
    spent(project);
    const runner = yield* ProcessRunner;
    yield* Effect.orDie(
      runner.run(["git", "init"], { cwd: project.directory }),
    );
    const files = yield* ProjectFiles;
    yield* files.ignore(project, IGNORED_STATE);
  });
