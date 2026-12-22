/** A new project: `scripts init`, through the Git, Workspace and Process ports. */
import { CommandInputError } from "@bunny.net/catalogue";
import { Effect } from "effect";
import type { ScriptsInitInput } from "../../generated/inputs.ts";
import { stoppedAt } from "../../kernel/errors.ts";
import type { ScriptId } from "../../kernel/ids.ts";
import { Git, joinPath, Process, Workspace } from "../../kernel/ports/index.ts";
import * as PullZones from "../../pullzones/index.ts";
import {
  LOCKFILES,
  PACKAGE_MANAGERS,
  type ScriptKind,
  type ScriptProject,
  TEMPLATES,
  type Template,
  templateRepo,
} from "../model/script.ts";
import { createScript } from "./deploy.ts";
import { withPullZone } from "./script.ts";
import { domainRetry, steps } from "./shared.ts";

/** The starters for a type, as choices: what `scripts init` asks for its template. */
export const templateChoices = (type: ScriptKind) =>
  TEMPLATES.filter((template) => template.type === type).map((template) => ({
    title: `${template.name}: ${template.description}`,
    value: template.name,
  }));

/** The starter `--template` names for the type (Empty when none), or `--repo`'s own. */
const templateFor = (input: ScriptsInitInput): Effect.Effect<Template, CommandInputError> => {
  if (input.repo !== undefined) {
    const repo = templateRepo(input.repo);
    return Effect.succeed({ name: repo, description: "Your template", repo, type: input.type });
  }
  const wanted = (input.template ?? "Empty").toLowerCase();
  const offered = TEMPLATES.filter((template) => template.type === input.type);
  const found = offered.find((template) => template.name.toLowerCase() === wanted);
  return found
    ? Effect.succeed(found)
    : Effect.fail(
        new CommandInputError({
          message: `--template: there's no ${input.type} template called "${input.template}". There are: ${offered.map((template) => template.name).join(", ")}`,
        }),
      );
};

/** Whether a program answers on this machine: `bun --version` exits 0. It changes nothing, so a dry run asks too. */
const onPath = (command: string) =>
  Effect.map(
    Process.use((process) => process.run({ command, args: ["--version"], readOnly: true })),
    (result) => result.exitCode === 0,
  ).pipe(Effect.catchTag("ProcessFailed", () => Effect.succeed(false)));

/**
 * The package manager to install with, as the released CLI picks it: the
 * one the template's lockfile names if it's installed, else the first of
 * bun, pnpm, yarn and npm that is. None when none is.
 */
const packageManager = (directory: string) =>
  Effect.gen(function* () {
    const files = new Set(yield* Workspace.use((workspace) => workspace.list(directory)));
    const locked = LOCKFILES.find(([file]) => files.has(file))?.[1];
    for (const manager of [...(locked ? [locked] : []), ...PACKAGE_MANAGERS.filter((each) => each !== locked)]) {
      if (yield* onPath(manager)) return { manager, locked };
    }
    return { manager: undefined, locked };
  });

/** Install the project's dependencies; what went wrong, if anything, is said in `next` rather than failing. */
const install = (directory: string, next: Array<string>) =>
  Effect.gen(function* () {
    if (!(yield* Workspace.use((workspace) => workspace.exists(joinPath(directory, "package.json"))))) {
      return undefined;
    }
    const { manager, locked } = yield* packageManager(directory);
    if (manager === undefined) {
      next.push(`Install bun, npm, pnpm or yarn, then install the dependencies in ${directory}`);
      return undefined;
    }
    if (locked && locked !== manager) {
      next.push(`The template's lockfile is ${locked}'s, which isn't installed: ${manager} installed instead`);
    }
    // A package's install scripts run here: the child never sees the CLI's credentials (Process's rule).
    const ran = yield* Process.use((process) =>
      process.run({ command: manager, args: ["install"], cwd: directory }),
    ).pipe(
      Effect.map((result) => result.exitCode === 0),
      Effect.catchTag("ProcessFailed", () => Effect.succeed(false)),
    );
    if (!ran) {
      next.push(`Installing the dependencies failed: run \`${manager} install\` in ${directory}`);
      return undefined;
    }
    return manager;
  });

/** `scripts init --domain`: the steps `scripts domains add` takes, its failures turned into what's left. */
const initDomain = (id: ScriptId, given: string, next: Array<string>) =>
  Effect.gen(function* () {
    const hostname = PullZones.normalHostname(given);
    const { pullZone } = yield* withPullZone(id);
    const setup = yield* PullZones.connectDomain(pullZone, hostname, {
      certificate: true,
      wait: true,
      forceSsl: true,
      retry: domainRetry(hostname, id),
    });
    next.push(...setup.next);
    return { hostname: setup.hostname, ...steps(setup) };
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        next.push(`Couldn't finish setting up ${given}: ${error.message}`);
        if (error._tag !== "Incomplete") next.push(`Retry: ${domainRetry(PullZones.normalHostname(given), id)}`);
        return undefined;
      }),
    ),
  );

/**
 * Start an Edge Script project, as the released CLI's `scripts init`: clone
 * the template into a new directory (only its latest commit), drop its git
 * history and changesets (and its GitHub Actions workflow unless asked to
 * keep it), install its dependencies, start a git repository with `.env`
 * ignored, and create the script (with a pull zone) when asked. The CLI
 * links the new project's bunny.jsonc to the script (`linkIn`).
 *
 * The directory and every path under it go through the Workspace port, so
 * nothing outside the working directory is touched. Once the project exists,
 * a failure to create the script is `Incomplete`: the project is kept.
 */
export const initScript = (input: ScriptsInitInput) =>
  Effect.gen(function* () {
    const directory = input.name;
    const workspace = yield* Workspace;
    if (yield* workspace.exists(directory)) {
      return yield* new CommandInputError({
        message: `${directory} already exists: name a new directory, or remove it first`,
      });
    }
    const template = yield* templateFor(input);
    const next: Array<string> = [];

    if ("repo" in template) {
      yield* Git.use((git) => git.clone(template.repo, directory));
      // The template's history and release notes aren't the project's; its workflow is, when it deploys from CI.
      for (const dir of [".git", ".changeset", ...(input.githubActions ? [] : [".github"])]) {
        yield* workspace.remove(joinPath(directory, dir));
      }
    } else {
      // A starter of a file or two (a DNS script's) is written, not cloned.
      for (const [file, text] of Object.entries(template.files)) {
        yield* workspace.write(joinPath(directory, file), text.replaceAll("{name}", directory));
      }
    }

    // A template from anywhere installs only when asked: its install scripts run on this machine.
    const installedWith = (input.install ?? input.repo === undefined) ? yield* install(directory, next) : undefined;

    // Deploying from CI needs a repository to push.
    const git = input.git || input.githubActions;
    if (git) {
      yield* Git.use((port) => port.init(directory));
      const ignore = joinPath(directory, ".gitignore");
      const before = (yield* workspace.read(ignore)) ?? "";
      if (!before.split(/\r?\n/).some((line) => line.trim() === ".env")) {
        yield* workspace.write(ignore, `${before}${before === "" || before.endsWith("\n") ? "" : "\n"}.env\n`);
      }
    }

    const project: ScriptProject = {
      directory,
      type: input.type,
      template: template.name,
      githubActions: input.githubActions,
      ...(installedWith ? { installedWith } : {}),
      git,
      next,
    };
    if (!input.create) return project;

    const script = yield* createScript({ name: directory, type: input.type }).pipe(
      Effect.mapError((error) =>
        stoppedAt(
          "Creating the script",
          { project: directory },
          error._tag === "Incomplete" ? error.made : undefined,
        )(error),
      ),
    );
    if (input.githubActions)
      next.push(`Add SCRIPT_ID = ${script.id} to your GitHub repository's secrets before you push`);
    // The script exists either way: a domain that doesn't finish says what's left, it doesn't fail the init.
    const domain = input.domain === undefined ? undefined : yield* initDomain(script.id, input.domain, next);

    return {
      ...project,
      id: script.id,
      name: script.name,
      ...(script.url ? { url: script.url } : {}),
      ...(domain ? { domain } : {}),
    } satisfies ScriptProject;
  });
