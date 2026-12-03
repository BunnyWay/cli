import { CANCEL } from "../harness/scenario.ts";
import {
  atTerminal,
  CATALOGUE,
  fault,
  spawned,
  TEMPLATE,
  TEMPLATE_WITHOUT_PACKAGE,
} from "./helpers.ts";

const CUSTOM = { "custom-template": TEMPLATE };
const base = { templates: CATALOGUE, clones: true } as const;
const custom = { templates: CUSTOM, clones: true } as const;

/**
 * Every scenario that starts a package manager declares D12: today the
 * process inherits the CLI's API key, and the process log says so.
 *
 * Not covered, and why: a failed clone (git's wording differs by version);
 * the `./tpl` shorthand, which becomes a GitHub URL today (left to the `init`
 * pull request); a custom domain given at a terminal after `--deploy` (it
 * queries real resolvers).
 */
export const initScenarios = [
  spawned(
    "init/defaults",
    "scripts init --name my-script --type standalone",
    "With a name the run is scripted: the Empty template, `.github` and `.changeset` removed, a catalogue install without asking, git initialised, `.bunny/` ignored, no API call. A caller's variable reaches the install, and so does the API key.",
    {
      ...base,
      env: { SNAPSHOT_CALLER_VAR: "set-by-caller" },
      declared: ["D12"],
    },
  ),
  spawned(
    "init/defaults-json",
    "scripts init --name my-script --type standalone --output json",
    "Today's document: `scriptType` as a number, no `dependenciesInstalled`; the narration still goes to stderr.",
    { ...base, declared: ["D1", "D4", "D12"] },
  ),
  spawned(
    "init/logged-out",
    "scripts init --name my-script --type standalone",
    "`init` needs no login when it does not deploy.",
    { ...base, auth: "none", declared: ["D12"] },
  ),
  spawned(
    "init/middleware-template",
    [
      "scripts",
      "init",
      "--name",
      "mw",
      "--type",
      "middleware",
      "--template",
      "simple middleware",
      "--output",
      "json",
    ],
    "A template by name, case-insensitive, for the middleware type.",
    { ...base, declared: ["D1", "D4", "D12"] },
  ),
  spawned(
    "init/template-not-found",
    "scripts init --name my-script --type standalone --template Nope",
    "An unknown template: an error listing the templates of that type; nothing cloned.",
    base,
  ),
  spawned(
    "init/template-and-repo",
    "scripts init --name my-script --template Empty --template-repo example-org/custom-template",
    "--template and --template-repo exclude each other; nothing cloned.",
    custom,
  ),
  spawned(
    "init/directory-exists",
    "scripts init --name taken --type standalone",
    "An existing directory is refused before anything else.",
    { ...base, files: { "taken/.keep": "" } },
  ),
  spawned(
    "init/no-name-no-terminal",
    "scripts init",
    "No name and no terminal: the prompt is refused, the name is required.",
    base,
  ),
  spawned(
    "init/no-name-no-terminal-json",
    "scripts init --output json",
    "The same under JSON (D4: a hint naming --name).",
    { ...base, declared: ["D4"] },
  ),
  spawned(
    "init/no-type-no-terminal",
    "scripts init --name my-script",
    "A name without a type, no terminal: the type is required.",
    base,
  ),
  spawned(
    "init/github-actions-kept",
    "scripts init --name my-script --type standalone --github-actions --skip-install",
    "--github-actions keeps the workflow; --skip-install starts no package manager.",
    base,
  ),
  spawned(
    "init/skip-git",
    "scripts init --name my-script --type standalone --skip-git --skip-install",
    "--skip-git: no repository, and `.gitignore` is left as the template shipped it.",
    base,
  ),
  spawned(
    "init/no-package-json",
    "scripts init --name my-script --type standalone",
    "A template without a package.json: no package manager is started.",
    {
      templates: { "es-empty-script": TEMPLATE_WITHOUT_PACKAGE },
      clones: true,
    },
  ),
  spawned(
    "init/install-fails",
    "scripts init --name my-script --type standalone",
    "A failing install is a warning; the command goes on and exits 0.",
    { ...base, installExitCode: 1, declared: ["D12"] },
  ),
  spawned(
    "init/no-package-manager",
    "scripts init --name my-script --type standalone",
    "No package manager on PATH: a warning, exit 0.",
    { ...base, packageManagers: [] },
  ),
  spawned(
    "init/only-npm",
    "scripts init --name my-script --type standalone",
    "The first package manager found on PATH is used.",
    { ...base, packageManagers: ["npm"], declared: ["D12"] },
  ),
  spawned(
    "init/lockfile-chooses",
    "scripts init --name my-script --type standalone",
    "A lockfile in the template chooses the package manager.",
    {
      templates: {
        "es-empty-script": {
          files: {
            ...TEMPLATE.files,
            "pnpm-lock.yaml": "lockfileVersion: 9\n",
          },
        },
      },
      clones: true,
      declared: ["D12"],
    },
  ),
  // Install consent (D11), as it stands today.
  spawned(
    "init/custom-repo-no-terminal",
    "scripts init --name my-script --template-repo example-org/custom-template",
    "A custom repository without a terminal: the question cannot be asked, nothing is installed, exit 0. The type defaults to standalone.",
    custom,
  ),
  spawned(
    "init/custom-repo-no-terminal-json",
    "scripts init --name my-script --repo example-org/custom-template --output json",
    "The same under JSON, with the `--repo` alias: nothing installed (D4 adds `dependenciesInstalled: false`).",
    { ...custom, declared: ["D1", "D4"] },
  ),
  spawned(
    "init/custom-repo-skip-install",
    "scripts init --name my-script --template-repo example-org/custom-template --skip-install",
    "--skip-install with a custom repository: no question, no install.",
    custom,
  ),
  spawned(
    "init/custom-repo-full-url",
    "scripts init --name my-script --template-repo https://github.com/example-org/custom-template --skip-install",
    "A full URL is used as given.",
    custom,
  ),
  spawned(
    "init/install-flag",
    "scripts init --name my-script --template-repo example-org/custom-template --install",
    "`--install` does not exist today (D11 adds it: the install runs without a question).",
    { ...custom, declared: ["D11"] },
  ),
  spawned(
    "init/no-install-flag",
    "scripts init --name my-script --type standalone --no-install",
    "`--no-install` is refused today (D11: the same as --skip-install).",
    { ...base, declared: ["D11"] },
  ),
  atTerminal(
    "init/custom-repo-accepted",
    "scripts init --name my-script --template-repo example-org/custom-template",
    [true],
    "A custom repository at a terminal: the install is asked and accepted.",
    { ...custom, declared: ["D12"] },
  ),
  atTerminal(
    "init/custom-repo-declined",
    "scripts init --name my-script --template-repo example-org/custom-template",
    [false],
    "The install declined: no package manager is started.",
    custom,
  ),
  atTerminal(
    "init/custom-repo-asked-under-json",
    "scripts init --name my-script --template-repo example-org/custom-template --output json",
    [true],
    "Today the install question opens under JSON at a terminal (D4: it does not ask and does not install).",
    { ...custom, declared: ["D1", "D4", "D12"] },
  ),
  atTerminal(
    "init/catalogue-at-terminal-with-name",
    "scripts init --name my-script --type standalone",
    [],
    "A catalogue template with a name installs without asking, at a terminal too.",
    { ...base, declared: ["D12"] },
  ),
  // Deploying
  spawned(
    "init/deploy",
    "scripts init --name my-script --type standalone --deploy --skip-install",
    "--deploy creates the script and its pull zone, and the manifest gains the id and name.",
    base,
  ),
  spawned(
    "init/deploy-json",
    "scripts init --name my-script --type standalone --deploy --skip-install --output json",
    "The document carries the created script.",
    { ...base, declared: ["D1", "D4", "D20"] },
  ),
  spawned(
    "init/deploy-github-actions",
    "scripts init --name my-script --type standalone --deploy --github-actions --skip-install",
    "With CI kept, the secret to add is printed.",
    base,
  ),
  spawned(
    "init/deploy-logged-out",
    "scripts init --name my-script --type standalone --deploy --skip-install",
    "A failed creation is a warning: the project is still created, exit 0.",
    { ...base, auth: "none" },
  ),
  spawned(
    "init/deploy-fails-json",
    "scripts init --name my-script --type standalone --deploy --skip-install --output json",
    "The same with a 500 under JSON: exit 0, no `script` in the document.",
    {
      ...base,
      api: fault({ method: "POST", path: "/compute/script", status: 500 }),
      declared: ["D1", "D4"],
    },
  ),
  // The file system
  spawned(
    "init/template-links-bunny-outside",
    "scripts init --name my-script --type standalone --skip-install --skip-git",
    "Today a template shipping `.bunny` as a link out of the project gets the manifest written outside it (D13 refuses).",
    {
      templates: {
        "es-empty-script": {
          files: TEMPLATE_WITHOUT_PACKAGE.files,
          links: { ".bunny": "{SANDBOX}/outside" },
        },
      },
      clones: true,
      outside: true,
      declared: ["D13"],
    },
  ),
  spawned(
    "init/template-links-gitignore-outside",
    "scripts init --name my-script --type standalone --skip-install",
    "Today a template shipping `.gitignore` as a link out of the project gets it written outside (D13 refuses).",
    {
      templates: {
        "es-empty-script": {
          files: TEMPLATE_WITHOUT_PACKAGE.files,
          links: { ".gitignore": "{SANDBOX}/outside/ignored" },
        },
      },
      clones: true,
      outside: true,
      declared: ["D13"],
    },
  ),
  // The wizard
  atTerminal(
    "init/wizard",
    "scripts init",
    [
      "wizard-script",
      1,
      {
        name: "Return JSON",
        description: "A script that returns JSON responses",
        repo: "https://github.com/BunnyWay/es-return-json",
        scriptType: 1,
      },
      false,
      true,
      true,
      false,
    ],
    "The whole wizard: name, type, template, no CI, install, git, no deploy.",
    { ...base, declared: ["D12"] },
  ),
  atTerminal(
    "init/wizard-all-declined",
    "scripts init",
    [
      "wizard-script",
      2,
      {
        name: "Empty",
        description: "An empty Edge Script project",
        repo: "https://github.com/BunnyWay/es-empty-script",
        scriptType: 2,
      },
      false,
      false,
      false,
      false,
    ],
    "Everything optional declined: no install, no repository, no deploy.",
    base,
  ),
  atTerminal(
    "init/wizard-ci-and-deploy",
    "scripts init",
    [
      "wizard-script",
      1,
      {
        name: "Empty",
        description: "An empty Edge Script project",
        repo: "https://github.com/BunnyWay/es-empty-script",
        scriptType: 1,
      },
      true,
      false,
      true,
      "",
      false,
    ],
    "CI accepted implies git without asking; deploy accepted, the custom domain left blank, the browser declined.",
    base,
  ),
  atTerminal(
    "init/wizard-name-cancelled",
    "scripts init",
    [CANCEL],
    "A cancelled name: an error, exit 1, nothing created.",
    base,
  ),
  atTerminal(
    "init/wizard-under-json",
    "scripts init --output json",
    [
      "wizard-script",
      1,
      {
        name: "Empty",
        description: "An empty Edge Script project",
        repo: "https://github.com/BunnyWay/es-empty-script",
        scriptType: 1,
      },
      false,
      false,
      false,
      false,
    ],
    "Today the wizard opens under JSON at a terminal (D4: it fails with a hint naming --name).",
    { ...base, declared: ["D4"] },
  ),
  spawned(
    "init/no-type-no-terminal-json",
    "scripts init --name my-script --output json",
    "A name without a type under JSON (D4: a hint naming --type).",
    { ...base, declared: ["D4"] },
  ),
];
