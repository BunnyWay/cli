/**
 * Building a site here (the framework detected from the working directory,
 * or named) and writing the CI workflow that builds and deploys it.
 */
import { CommandInputError } from "@bunny.net/catalogue";
import { Effect } from "effect";
import type { SitesBuildInput, SitesCiInitInput } from "../../generated/inputs.ts";
import type { StorageZoneId } from "../../kernel/ids.ts";
import { commandLine, Process, Workspace } from "../../kernel/ports/index.ts";
import {
  type BuildCommand,
  detectFrameworkFrom,
  detectPackageManagerFrom,
  type FrameworkPreset,
  findPreset,
  frameworkBuild,
  type ProjectSnapshot,
  type SiteBuild,
  shellBuild,
} from "../model/builds.ts";
import { renderSitesWorkflow, SITES_WORKFLOW_PATH, type SiteWorkflow } from "../model/ci.ts";
import { readParts, ref } from "./state.ts";

/** What detection reads from the working directory: its entries, package.json, the Gemfile and any .csproj. */
const snapshot = Effect.gen(function* () {
  const workspace = yield* Workspace;
  const entries = yield* workspace.list(".");
  const packageText = entries.includes("package.json") ? yield* workspace.read("package.json") : undefined;
  const packageJson = yield* Effect.try({
    try: () => (packageText === undefined ? undefined : (JSON.parse(packageText) as ProjectSnapshot["packageJson"])),
    catch: () => new CommandInputError({ message: "package.json here isn't JSON" }),
  });
  const gemfile = entries.includes("Gemfile") ? yield* workspace.read("Gemfile") : undefined;
  const csprojs = yield* Effect.forEach(
    entries.filter((entry) => entry.endsWith(".csproj")),
    (name) => Effect.map(workspace.read(name), (text) => ({ name, text: text ?? "" })),
  );
  const project: ProjectSnapshot = {
    entries,
    ...(packageJson ? { packageJson } : {}),
    ...(gemfile !== undefined ? { gemfile } : {}),
    csprojs,
  };
  return project;
});

const frameworkNamed = (id: string | undefined) => (id === undefined ? undefined : findPreset(id));

/**
 * The build to run here: the command given (by sh), else the framework's
 * (named, or detected), else package.json's `build` script.
 */
const resolveBuild = (command: string | undefined, named?: string) =>
  Effect.gen(function* () {
    const project = yield* snapshot;
    const framework = frameworkNamed(named) ?? detectFrameworkFrom(project);
    const manager = detectPackageManagerFrom(project.entries);
    if (command !== undefined) return { framework, build: shellBuild(command) };
    const preset = framework ? frameworkBuild(framework, manager) : undefined;
    if (preset) return { framework, build: preset };
    const scripts = project.packageJson?.scripts as Record<string, unknown> | undefined;
    if (typeof scripts?.build === "string") {
      return { framework, build: { command: manager, args: ["run", "build"] } satisfies BuildCommand };
    }
    return yield* new CommandInputError({
      message:
        framework?.toolchain === "none"
          ? "Nothing to build: these are static files. Deploy the directory as it is"
          : "Nothing to build: no framework detected here, and package.json has no build script",
      hint: "Name the command with --command (or --build-command on deploy), or the framework with --framework.",
    });
  });

/** Run the build, showing its output. It never sees the account key (the Process port's rule). */
export const runBuild = (command: string | undefined, named?: string) =>
  Effect.gen(function* () {
    const { framework, build } = yield* resolveBuild(command, named);
    const line = command ?? commandLine(build);
    const ran = yield* Process.use((process) => process.run({ ...build, io: "stream" }));
    if (ran.exitCode !== 0) {
      return yield* new CommandInputError({
        message: `The build failed: \`${line}\` exited with ${ran.exitCode}`,
        hint: "Fix the build, then run it again.",
      });
    }
    const built: SiteBuild = {
      framework: framework ? { id: framework.id, label: framework.label } : null,
      command: line,
      dir: framework && framework.toolchain !== "none" ? framework.dir : null,
    };
    return built;
  });

/** `sites build`: build the project here, as `sites deploy --build` does first. */
export const buildSite = (input: SitesBuildInput) => runBuild(input.command, input.framework);

// CI ---------------------------------------------------------------------------

/**
 * Write the GitHub Actions workflow that deploys the site on every push: the
 * framework's toolchain set up and its build run, then the deploy-site
 * action. A workflow already there stays unless `overwrite`.
 */
export const initCi = (id: StorageZoneId, input: SitesCiInitInput) =>
  Effect.gen(function* () {
    const parts = yield* readParts(id);
    const workspace = yield* Workspace;
    const project = yield* snapshot;
    const framework: FrameworkPreset =
      frameworkNamed(input.framework) ?? detectFrameworkFrom(project) ?? (frameworkNamed("static") as FrameworkPreset);
    const manager = detectPackageManagerFrom(project.entries);
    if (!input.overwrite && (yield* workspace.exists(SITES_WORKFLOW_PATH))) {
      return yield* new CommandInputError({
        message: `${SITES_WORKFLOW_PATH} is there already`,
        hint: "Pass --overwrite to replace it.",
      });
    }
    const directory = input.dir ?? framework.dir;
    yield* workspace.write(
      SITES_WORKFLOW_PATH,
      renderSitesWorkflow({
        site: parts.state.name,
        preset: framework,
        packageManager: manager,
        branch: input.branch,
        dir: directory,
      }),
    );
    const written: SiteWorkflow = {
      site: ref(parts),
      path: SITES_WORKFLOW_PATH,
      framework: framework.id,
      packageManager: manager,
      directory,
      next: [
        "Add an API key to the repository's secrets as BUNNYNET_API_KEY (gh secret set BUNNYNET_API_KEY)",
        `Push to ${input.branch} and the site deploys`,
      ],
    };
    return written;
  });
