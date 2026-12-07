import { basename, resolve } from "node:path";
import {
  type ProcessNotStarted,
  Progress,
  type ProjectFileUnavailable,
  type UnsafeProjectPath,
} from "@bunny.net/effect-kit";
import {
  CREATABLE_KINDS,
  type CreatableKind,
  CUSTOM_TEMPLATE_KIND,
  catalogueConsent,
  chooseManager,
  customTemplate,
  defaultTemplate,
  type FetchedProject,
  fetchTemplate,
  givenConsent,
  initialiseGit,
  install,
  linkDirectoryAt,
  linkedZoneOf,
  ProjectFiles,
  pullZoneNamed,
  rememberKindAt,
  type ScriptCreationUnread,
  ScriptRepository,
  type Template,
  TemplateConflict,
  type TemplateFetchFailed,
  type TemplateNotFound,
  templateNamed,
  templatesFor,
} from "@bunny.net/scripting";
import {
  type DomainName,
  domainNameFrom,
  PullZoneId,
} from "@bunny.net/scripting/pullzone";
import { Data, Effect, Either, Option } from "effect";
import type { SharedFailure } from "@/core/effect/api-failures.ts";
import { requireLogin } from "@/core/effect/credential.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import type { LegacyFailure } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import type { GlobalArgs } from "@/core/types.ts";
import { offerToOpen } from "./browser-offer.ts";
import { initDocument } from "./documents.ts";
import { setupFailureMessage, setupHostname } from "./domains/flow.ts";
import { failureMessage, scripts } from "./family.ts";
import { askKind, kindNamed } from "./kind-question.ts";
import {
  type FlagGivenTwice,
  flagGivenTwiceError,
  type TextFlag,
  textFlag,
} from "./text-flag.ts";

const COMMAND = "init";
const DESCRIPTION = "Create a new Edge Script project.";

const ARG_NAME = "name";
const ARG_NAME_DESCRIPTION = "Project directory name";
const ARG_TYPE = "type";
const ARG_TYPE_DESCRIPTION = "Script type";
const ARG_TEMPLATE = "template";
const ARG_TEMPLATE_DESCRIPTION = "Template name";
const ARG_TEMPLATE_REPO = "template-repo";
const ARG_TEMPLATE_REPO_ALIAS = "repo";
const ARG_TEMPLATE_REPO_DESCRIPTION =
  "Git repository URL or GitHub owner/repo shorthand to use as template";
const ARG_DEPLOY = "deploy";
const ARG_DEPLOY_DESCRIPTION = "Deploy after creation";
const ARG_GITHUB_ACTIONS = "github-actions";
const ARG_GITHUB_ACTIONS_DESCRIPTION =
  "Keep the template's GitHub Actions workflow for CI deploys (use --no-github-actions to remove it)";
const ARG_SKIP_GIT = "skip-git";
const ARG_SKIP_GIT_DESCRIPTION = "Skip git initialization";
const ARG_SKIP_INSTALL = "skip-install";
const ARG_SKIP_INSTALL_DESCRIPTION = "Skip dependency installation";
const ARG_INSTALL = "install";
const ARG_INSTALL_DESCRIPTION =
  "Install the template's dependencies without asking, which runs its install scripts (use --no-install to skip, as --skip-install)";

export interface InitArgs {
  [ARG_NAME]?: TextFlag;
  [ARG_TYPE]?: TextFlag;
  [ARG_TEMPLATE]?: TextFlag;
  [ARG_TEMPLATE_REPO]?: TextFlag;
  [ARG_DEPLOY]?: boolean;
  [ARG_GITHUB_ACTIONS]?: boolean;
  [ARG_SKIP_GIT]?: boolean;
  [ARG_SKIP_INSTALL]?: boolean;
  [ARG_INSTALL]?: boolean;
}

/** `--install` was given with `--skip-install`. Nothing was fetched. */
export class InstallFlagsConflict extends Data.TaggedError(
  "InstallFlagsConflict",
) {}

/** The project has no directory name. `json` says the run was under `--output json`, where nothing is asked, so the hint names the flag. */
export class DirectoryNameRequired extends Data.TaggedError(
  "DirectoryNameRequired",
)<{
  readonly json: boolean;
}> {}

/** The directory the project was to be made in is already there. `name` is as the person gave it. */
export class ProjectDirectoryTaken extends Data.TaggedError(
  "ProjectDirectoryTaken",
)<{
  readonly name: string;
}> {}

/** Nothing says which kind of script the project is for. `json` says the run was under `--output json`, where nothing is asked, so the hint names the flag. */
export class InitTypeRequired extends Data.TaggedError("InitTypeRequired")<{
  readonly json: boolean;
}> {}

/** The template question was cancelled, or nobody could answer it. */
export class TemplateSelectionRequired extends Data.TaggedError(
  "TemplateSelectionRequired",
) {}

/** Whether to install a fetched project's dependencies: at once, after asking, or not at all. */
export type InstallQuestion = "install" | "ask" | "skip";

/**
 * What `init` does about a fetched project's dependencies, before anyone
 * is asked. `--install` is consent and asks nothing. A custom repository
 * is installed only when a person says yes, and under JSON nobody is
 * asked, so it is not installed. A catalogue template is asked about in
 * the wizard only: a scripted run installs it without asking.
 */
export const installQuestion = (run: {
  readonly installFlag: boolean;
  readonly custom: boolean;
  readonly wizard: boolean;
  readonly json: boolean;
}): InstallQuestion => {
  if (run.installFlag) return "install";
  if (run.json) return run.custom ? "skip" : "install";
  return run.custom || run.wizard ? "ask" : "install";
};

/** What `init` leaves: the document `--output json` prints. */
export interface InitResult {
  readonly document: ReturnType<typeof initDocument>;
}

type Created = {
  readonly id: number;
  readonly name: string;
  readonly hostname: Option.Option<string>;
};

/** What can fail the creation step, each of which is a warning there: the project exists and is kept. */
type CreationFailure =
  | Exclude<SharedFailure, LegacyFailure>
  | ScriptCreationUnread
  | UnsafeProjectPath
  | ProjectFileUnavailable;

/** A failure of the creation step in one sentence: the family's wording, except for `ScriptCreationUnread`, which this command words. */
const creationFailureMessage = (failure: CreationFailure): string =>
  failure._tag === "ScriptCreationUnread"
    ? `bunny.net answered the creation of "${failure.name}" with success, in a form this version of the CLI cannot read: the script may exist.`
    : failureMessage(failure);

/** The custom domain a person types; a blank answer, a cancelled question and nobody to answer are all none. */
const askDomain = Effect.flatMap(Prompt, (prompt) =>
  prompt.text({ message: "Custom domain (leave blank to skip):" }),
).pipe(
  Effect.map(domainNameFrom),
  Effect.catchTag("PromptUnanswered", () =>
    Effect.succeed(Option.none<DomainName>()),
  ),
);

const offer = (message: string) =>
  Effect.flatMap(Prompt, (prompt) => prompt.offer({ message }));

/**
 * The creation step: the script, the project's link to it, and, with
 * someone reading, a custom domain and the browser. The caller is still
 * outside the project, so every hint names the script by `--id`.
 */
const createFor = (
  project: FetchedProject,
  kind: CreatableKind,
  options: {
    readonly interactive: boolean;
    readonly verbose: boolean;
    readonly githubActions: boolean;
  },
) =>
  Effect.gen(function* () {
    const output = yield* Output;
    const name = basename(project.directory);
    // A missing login is said before anything is shown to be under way.
    yield* requireLogin;
    const created = yield* Progress.step(`Creating script "${name}"...`)(
      Effect.flatMap(ScriptRepository, (repository) =>
        repository.create({
          name,
          kind,
          pullZone: Option.some(pullZoneNamed(undefined)),
        }),
      ),
    );
    yield* output.success(
      `Created script "${created.name}" (ID: ${created.id}).`,
    );
    // The zone of a script just created, by the model's one rule for it, as in `create`.
    const zone = linkedZoneOf(created);
    // The address as sent, for the document; and, for a person, as an address only when it is not empty. As in `create`.
    const hostnameSent = Option.map(zone, (linked) => linked.hostname);
    const hostname = Option.filter(hostnameSent, (address) => address !== "");
    const made: Created = {
      id: created.id,
      name: created.name,
      hostname: hostnameSent,
    };

    // From here on the script exists: what fails is said with the script's id, never with a hint to create it again.
    const linked = yield* Effect.either(
      linkDirectoryAt(project, {
        id: created.id,
        name: created.name,
        kind,
      }),
    );
    if (Either.isLeft(linked)) {
      yield* output.warn(
        `Created script "${created.name}" (ID: ${created.id}), but could not link the project to it: ${creationFailureMessage(linked.left)}`,
      );
      yield* output.dim(
        `  The script exists: do not create it again. Run \`bunny scripts link --id ${created.id}\` from the project directory once it can be linked.`,
      );
      return made;
    }

    // What the browser is offered: the script's own address, or the custom domain once its certificate is issued.
    let openTarget = hostname;
    if (Option.isSome(zone) && options.interactive) {
      const domain = yield* askDomain;
      if (Option.isSome(domain)) {
        const idSuffix = ` --id ${created.id}`;
        const setUp = yield* Effect.either(
          setupHostname({
            zone: PullZoneId.make(zone.value.id),
            name: domain.value,
            sslHint: `bunny scripts domains ssl ${domain.value}${idSuffix}`,
            retryHint: `bunny scripts domains add ${domain.value}${idSuffix}`,
            interactive: true,
            verbose: options.verbose,
            // The working directory is not the project: its DNS zone is not linked from here.
            linkDirectory: false,
          }),
        );
        if (Either.isRight(setUp)) {
          if (setUp.right) openTarget = Option.some(domain.value);
        } else {
          yield* output.warn(
            `Couldn't finish setting up ${domain.value}: ${setupFailureMessage(setUp.left)}`,
          );
          yield* output.dim(
            `  Retry later: bunny scripts domains add ${domain.value}${idSuffix} --wait`,
          );
        }
        yield* output.log();
      }
    }

    if (Option.isSome(openTarget) && options.interactive) {
      yield* offerToOpen(openTarget.value);
    } else if (Option.isSome(hostname)) {
      yield* output.dim(`  URL: ${hostname.value}`);
    }

    if (options.githubActions) {
      yield* output.log();
      yield* output.info(
        "Before pushing to GitHub, add this secret to your repo:",
      );
      yield* output.dim(`  SCRIPT_ID = ${created.id}`);
    }
    return made;
  });

/**
 * `scripts init`, as a function a test can run on in-memory ports and
 * scripted services. `cwd` is the directory the project is made in.
 *
 * Without `--name` it is a wizard: each choice a flag does not make is
 * asked. With `--name` it is scripted: nothing is asked but what cannot
 * be defaulted (the kind, and consent to install a custom repository).
 * Under `--output json` nothing is asked at all.
 *
 * It needs no login unless it creates the script, and that step never
 * fails the command: the project is made by then, so whatever goes wrong
 * there is a warning.
 */
export const runInit = (
  args: InitArgs & Pick<GlobalArgs, "output" | "verbose">,
  cwd: string,
) =>
  Effect.gen(function* () {
    const output = yield* Output;
    const files = yield* ProjectFiles;
    const json = args.output === "json";

    const installFlag = args[ARG_INSTALL] === true;
    // `--no-install` is `--skip-install`.
    const skipInstall =
      args[ARG_SKIP_INSTALL] === true || args[ARG_INSTALL] === false;
    if (installFlag && args[ARG_SKIP_INSTALL] === true) {
      return yield* Effect.fail(new InstallFlagsConflict());
    }

    // Step 1: the directory. With no name given it is asked, and so is everything after it.
    const nameGiven = yield* textFlag(ARG_NAME, args[ARG_NAME]);
    const wizard = Option.isNone(nameGiven) || nameGiven.value === "";
    if (wizard && json) {
      return yield* Effect.fail(new DirectoryNameRequired({ json: true }));
    }
    const directoryName = wizard
      ? yield* Effect.flatMap(Prompt, (prompt) =>
          prompt.text({
            message: "Project directory name:",
            initial: "my-edge-script",
          }),
        ).pipe(Effect.catchTag("PromptUnanswered", () => Effect.succeed("")))
      : nameGiven.value;
    if (directoryName === "") {
      return yield* Effect.fail(new DirectoryNameRequired({ json: false }));
    }
    const directory = resolve(cwd, directoryName);
    if (yield* files.exists(directory)) {
      return yield* Effect.fail(
        new ProjectDirectoryTaken({ name: directoryName }),
      );
    }

    // Step 2: the kind. Whoever names a repository knows what is in it.
    const repository = yield* textFlag(
      ARG_TEMPLATE_REPO,
      args[ARG_TEMPLATE_REPO],
    ).pipe(Effect.map(Option.filter((given) => given !== "")));
    const templateName = yield* textFlag(ARG_TEMPLATE, args[ARG_TEMPLATE]).pipe(
      Effect.map(Option.filter((given) => given !== "")),
    );
    // Given twice it arrives as a list, which names no kind. It is refused here, so a repository's default kind is not taken in silence.
    const flagged = Option.flatMap(
      yield* textFlag(ARG_TYPE, args[ARG_TYPE]),
      kindNamed,
    );
    const kind = yield* Option.match(
      Option.isSome(flagged)
        ? flagged
        : Option.isSome(repository)
          ? Option.some(CUSTOM_TEMPLATE_KIND)
          : json
            ? Option.none<CreatableKind>()
            : yield* askKind,
      {
        onNone: () => Effect.fail(new InitTypeRequired({ json })),
        onSome: (chosen) => Effect.succeed(chosen),
      },
    );

    // Step 3: the template.
    const template: Template = yield* Effect.gen(function* () {
      if (Option.isSome(repository)) {
        if (Option.isSome(templateName)) {
          return yield* Effect.fail(new TemplateConflict());
        }
        return customTemplate(repository.value, kind);
      }
      if (Option.isSome(templateName)) {
        return yield* templateNamed(kind, templateName.value);
      }
      if (!wizard) return defaultTemplate(kind);
      // The question's values are the templates' names, which are what `--template` takes.
      const picked = yield* Effect.flatMap(Prompt, (prompt) =>
        prompt.select<string>({
          message: "Select a template:",
          choices: templatesFor(kind).map((offered) => ({
            title: `${offered.name} — ${offered.description}`,
            value: offered.name,
          })),
        }),
      ).pipe(
        Effect.catchTag("PromptUnanswered", () =>
          Effect.fail(new TemplateSelectionRequired()),
        ),
      );
      return yield* templateNamed(kind, picked);
    });

    // Step 4: whether the template's CI workflow stays. Deploying from the CLI works either way.
    const githubActions =
      args[ARG_GITHUB_ACTIONS] !== undefined
        ? args[ARG_GITHUB_ACTIONS]
        : wizard
          ? yield* offer("Enable continuous integration with GitHub Actions?")
          : false;

    // Step 5: the project's files.
    const project = yield* Progress.step(
      `Cloning template "${template.name}"...`,
    )(fetchTemplate(template, directory, githubActions)).pipe(
      Effect.catchTag("DirectoryExists", () =>
        Effect.fail(new ProjectDirectoryTaken({ name: directoryName })),
      ),
    );
    yield* output.success(`Created project from "${template.name}" template.`);

    // Step 6: its dependencies. Installing runs the template's scripts, so a custom repository needs a yes.
    let dependenciesInstalled = false;
    if (!skipInstall && (yield* files.hasPackageJson(project))) {
      const question = installQuestion({
        installFlag,
        custom: template.origin === "custom",
        wizard,
        json,
      });
      const consent =
        question === "skip"
          ? Option.none()
          : question === "ask"
            ? (yield* offer("Install dependencies?"))
              ? Option.some(givenConsent(project))
              : Option.none()
            : installFlag
              ? Option.some(givenConsent(project))
              : catalogueConsent(project);
      if (Option.isSome(consent)) {
        const choice = yield* chooseManager(consent.value);
        if (Option.isNone(choice)) {
          yield* output.warn(
            "No package manager found on PATH. Install bun, npm, pnpm, or yarn, then install dependencies in the new project.",
          );
        } else {
          const { manager, lockfile } = choice.value;
          if (Option.isSome(lockfile)) {
            yield* output.warn(
              `Template ships a ${lockfile.value} lockfile but ${lockfile.value} isn't installed — using ${manager}. Lockfile will be regenerated.`,
            );
          }
          const outcome = yield* Progress.step(
            `Installing dependencies (${manager})...`,
          )(install(choice.value));
          dependenciesInstalled = outcome === "installed";
          if (dependenciesInstalled) {
            yield* output.success("Dependencies installed.");
          } else {
            yield* output.warn(
              `Failed to install dependencies. Run \`${manager} install\` manually.`,
            );
          }
        }
      }
    }

    // Step 7: the kind, remembered for `create`.
    yield* rememberKindAt(project, kind);

    // Step 8: git. CI implies it; `--skip-git` still wins.
    if (args[ARG_SKIP_GIT] !== true) {
      const wantsGit =
        githubActions ||
        (wizard ? yield* offer("Initialize git repository?") : true);
      if (wantsGit) {
        yield* initialiseGit(project);
        yield* output.success("Initialized git repository.");
      }
    }

    // Step 9: the script on bunny.net. Whatever fails here is a warning: the project is made.
    const deploy =
      args[ARG_DEPLOY] !== undefined
        ? args[ARG_DEPLOY]
        : wizard
          ? yield* offer("Create script on bunny.net?")
          : false;
    let script = Option.none<Created>();
    if (deploy) {
      const interactive = yield* Effect.flatMap(
        Interactivity,
        (interactivity) => interactivity.stdoutIsTerminal(args.output),
      );
      const created = yield* Effect.either(
        createFor(project, kind, {
          interactive,
          verbose: args.verbose,
          githubActions,
        }),
      );
      if (Either.isRight(created)) {
        script = Option.some(created.right);
      } else {
        // An answer that cannot be read is no refusal: the script may have been created.
        const lead =
          created.left._tag === "ScriptCreationUnread"
            ? "Could not confirm the script on bunny.net"
            : "Could not create script on bunny.net";
        yield* output.warn(`${lead}: ${creationFailureMessage(created.left)}`);
        yield* output.dim(
          created.left._tag === "ScriptCreationUnread"
            ? // Creating again may make a second script: look first.
              "  Run `bunny scripts list` before creating it again: a second script of that name may be made."
            : "  Run `bunny scripts create` from the project directory to retry.",
        );
      }
    }

    yield* output.log();
    yield* output.success(`Project created in ${directoryName}`);
    yield* output.dim(`  cd ${directoryName}`);

    return {
      document: initDocument({
        directory: directoryName,
        kind,
        template: template.name,
        githubActions,
        dependenciesInstalled,
        script,
      }),
    } satisfies InitResult;
  });

/** How the failures of `init` read, beside the family's. */
export const initErrors = {
  FlagGivenTwice: (failure: FlagGivenTwice) => flagGivenTwiceError(failure),
  InstallFlagsConflict: {
    message: "Cannot use both --install and --skip-install.",
  },
  DirectoryNameRequired: (failure: DirectoryNameRequired) => ({
    message: "Directory name is required.",
    ...(failure.json ? { hint: "Pass --name <directory>." } : {}),
  }),
  ProjectDirectoryTaken: (failure: ProjectDirectoryTaken) => ({
    message: `Directory "${failure.name}" already exists.`,
  }),
  InitTypeRequired: (failure: InitTypeRequired) => ({
    message: "Script type is required.",
    ...(failure.json
      ? { hint: "Pass --type standalone or --type middleware." }
      : {}),
  }),
  TemplateConflict: (_: TemplateConflict) => ({
    message: "Cannot use both --template and --template-repo.",
  }),
  TemplateNotFound: (failure: TemplateNotFound) => ({
    message: `Template "${failure.name}" not found.`,
    hint: `Available templates: ${failure.available.join(", ")}`,
  }),
  TemplateSelectionRequired: { message: "Template selection is required." },
  TemplateFetchFailed: (failure: TemplateFetchFailed) => ({
    message: "Could not clone template.",
    // Git's own words, redacted by the adapter.
    hint: failure.words || "Make sure git is installed.",
  }),
  ProcessNotStarted: (_: ProcessNotStarted) => ({
    message: "Could not clone template.",
    hint: "Make sure git is installed.",
  }),
};

/**
 * Create a new Edge Script project from a template.
 *
 * Walks through an interactive wizard to select a script type
 * (standalone or middleware), clone a starter template, install
 * dependencies, and optionally deploy the script to bunny.net.
 *
 * @example
 * ```bash
 * # Interactive wizard
 * bunny scripts init
 *
 * # Non-interactive, no GitHub Actions
 * bunny scripts init --name my-script --type standalone --template Empty --no-github-actions --deploy
 *
 * # Non-interactive, keep the GitHub Actions workflow
 * bunny scripts init --name my-script --type standalone --template Empty --github-actions --deploy
 *
 * # Skip dependency installation
 * bunny scripts init --name my-script --skip-install
 *
 * # Use a custom template repo (full URL), installing its dependencies without the question
 * bunny scripts init --name my-script --type standalone --template-repo https://github.com/user/my-template --install
 *
 * # Use a custom template repo (GitHub owner/repo shorthand)
 * bunny scripts init --repo user/my-template
 * ```
 */
export const scriptsInitCommand = scripts.flow<InitArgs>()({
  command: COMMAND,
  describe: DESCRIPTION,
  examples: [
    ["$0 scripts init", "Interactive wizard"],
    [
      "$0 scripts init --name my-script --type standalone --template Empty --no-github-actions",
      "Non-interactive",
    ],
  ],

  builder: (yargs) =>
    yargs
      .option(ARG_NAME, {
        type: "string",
        describe: ARG_NAME_DESCRIPTION,
      })
      .option(ARG_TYPE, {
        type: "string",
        choices: CREATABLE_KINDS,
        describe: ARG_TYPE_DESCRIPTION,
      })
      .option(ARG_TEMPLATE, {
        type: "string",
        describe: ARG_TEMPLATE_DESCRIPTION,
      })
      .option(ARG_TEMPLATE_REPO, {
        type: "string",
        alias: ARG_TEMPLATE_REPO_ALIAS,
        describe: ARG_TEMPLATE_REPO_DESCRIPTION,
      })
      .option(ARG_DEPLOY, {
        type: "boolean",
        describe: ARG_DEPLOY_DESCRIPTION,
      })
      .option(ARG_GITHUB_ACTIONS, {
        type: "boolean",
        describe: ARG_GITHUB_ACTIONS_DESCRIPTION,
      })
      .option(ARG_SKIP_GIT, {
        type: "boolean",
        describe: ARG_SKIP_GIT_DESCRIPTION,
      })
      .option(ARG_SKIP_INSTALL, {
        type: "boolean",
        describe: ARG_SKIP_INSTALL_DESCRIPTION,
      })
      .option(ARG_INSTALL, {
        type: "boolean",
        describe: ARG_INSTALL_DESCRIPTION,
      }),

  run: (args) => runInit(args, process.cwd()),

  json: (result) => result.document,

  errors: initErrors,
});
