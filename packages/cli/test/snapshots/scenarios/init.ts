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
 * Every scenario that starts a package manager declares D12: before the
 * move the process inherited the CLI's API key, and the process log said so.
 *
 * Each scenario was recorded on the old command first, unless its
 * description says it was recorded after the move only.
 *
 * Not covered, and why: a failed clone (git's wording differs by version;
 * `init.test.ts` holds it on a scripted runner); the `./tpl` shorthand,
 * which becomes a GitHub URL (the same test, and the template's own); a
 * wait for DNS that is accepted (it queries real resolvers).
 */
export const initScenarios = [
  spawned(
    "init/defaults",
    "scripts init --name my-script --type standalone",
    "With a name the run is scripted: the Empty template, `.github` and `.changeset` removed, a catalogue install without asking, git initialised, `.bunny/` ignored, no API call. A caller's variable reaches the install; the CLI's API key and URL do not (D12).",
    {
      ...base,
      env: { SNAPSHOT_CALLER_VAR: "set-by-caller" },
      declared: ["D12"],
    },
  ),
  spawned(
    "init/defaults-json",
    "scripts init --name my-script --type standalone --output json",
    "The document: `type` as a word and `dependenciesInstalled` (D1); the narration still goes to stderr. Before the move, `scriptType` as a number.",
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
  // Install consent (D11).
  spawned(
    "init/custom-repo-no-terminal",
    "scripts init --name my-script --template-repo example-org/custom-template",
    "A custom repository without a terminal: the question cannot be asked, nothing is installed, exit 0. The type defaults to standalone.",
    custom,
  ),
  spawned(
    "init/custom-repo-no-terminal-json",
    "scripts init --name my-script --repo example-org/custom-template --output json",
    "The same under JSON, with the `--repo` alias: nothing is asked, nothing installed, `dependenciesInstalled: false` (D4).",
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
    "`--install` with a custom repository and nobody to ask: the install runs without a question (D11). Before the move the flag was unknown.",
    { ...custom, declared: ["D11"] },
  ),
  spawned(
    "init/no-install-flag",
    "scripts init --name my-script --type standalone --no-install",
    "`--no-install` is `--skip-install` (D11): no package manager is started. Before the move the parser refused it.",
    { ...base, declared: ["D11"] },
  ),
  // The rest of D11's table. Each was recorded on the old command first, where `--install` was an unknown flag and every row ended at the parser.
  spawned(
    "init/install-flag-json",
    "scripts init --name my-script --template-repo example-org/custom-template --install --output json",
    "`--install` with a custom repository under JSON: the install runs, `dependenciesInstalled: true` (D11).",
    { ...custom, declared: ["D11"] },
  ),
  atTerminal(
    "init/install-flag-at-terminal",
    "scripts init --name my-script --template-repo example-org/custom-template --install",
    [],
    "`--install` with a custom repository at a terminal: the install runs and nothing is asked (D11).",
    { ...custom, declared: ["D11"] },
  ),
  spawned(
    "init/install-and-skip-install",
    "scripts init --name my-script --type standalone --install --skip-install",
    "`--install` with `--skip-install`: refused by the command before anything is cloned (D11).",
    { ...base, declared: ["D11"] },
  ),
  spawned(
    "init/install-flag-no-package-json",
    "scripts init --name my-script --template-repo example-org/custom-template --install --output json",
    "`--install` on a template with no package.json: nothing to install, no package manager started, `dependenciesInstalled: false` (D11).",
    {
      templates: { "custom-template": TEMPLATE_WITHOUT_PACKAGE },
      clones: true,
      declared: ["D11"],
    },
  ),
  spawned(
    "init/install-flag-install-fails",
    "scripts init --name my-script --template-repo example-org/custom-template --install --output json",
    "`--install` with an install that fails: a warning, exit 0, `dependenciesInstalled: false` (D11).",
    { ...custom, installExitCode: 1, declared: ["D11"] },
  ),
  spawned(
    "init/install-flag-no-package-manager",
    "scripts init --name my-script --template-repo example-org/custom-template --install --output json",
    "`--install` with no package manager on PATH: a warning, exit 0, `dependenciesInstalled: false` (D11).",
    { ...custom, packageManagers: [], declared: ["D11"] },
  ),
  spawned(
    "init/install-fails-json",
    "scripts init --name my-script --type standalone --output json",
    "A catalogue install that fails, under JSON: a warning, exit 0, `dependenciesInstalled: false` (D1).",
    { ...base, installExitCode: 1, declared: ["D1", "D4", "D12"] },
  ),
  spawned(
    "init/no-git",
    "scripts init --name my-script --type standalone",
    "No `git` on PATH: the clone cannot start, and the error says to install git, exit 1. Before the move it was an unexpected error, exit 2.",
    { withoutGit: true },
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
    [],
    "A custom repository under JSON, at a terminal: nothing is asked and nothing is installed, `dependenciesInstalled: false` (D4). Before the move the question opened.",
    { ...custom, declared: ["D1", "D4"] },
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
  atTerminal(
    "init/deploy-domain-wait-declined",
    "scripts init --name my-script --type standalone --deploy --skip-install",
    ["shop.example.net", false, false],
    "--deploy at a terminal: the custom domain is asked and added, the CNAME to set is printed, the wait and the browser are declined. The hints carry `--id`, since the caller is outside the project.",
    base,
  ),
  spawned(
    "init/deploy-answer-unread",
    "scripts init --name my-script --type standalone --deploy --skip-install",
    "The creation answers 201 with a body that has no id: the script may exist and cannot be read. A warning saying so, with the hint to look before creating again, the project made, exit 0 (D16). Recorded after the move only.",
    {
      ...base,
      api: fault({
        method: "POST",
        path: "/compute/script",
        status: 201,
        body: { Name: "my-script" },
      }),
      declared: ["D16"],
    },
  ),
  spawned(
    "init/type-twice",
    "scripts init --name my-script --template-repo example-org/custom-template --type middleware --type middleware --output json",
    "`--type` given twice is refused by name before anything is cloned. Before the move the list named no type, and with a repository a standalone project was made in silence. Recorded after the move only.",
    custom,
  ),
  spawned(
    "init/name-twice",
    "scripts init --name one --name two --type standalone",
    "`--name` given twice is refused by name before anything is cloned. Recorded after the move only.",
    base,
  ),
  // The file system
  spawned(
    "init/template-links-bunny-outside",
    "scripts init --name my-script --type standalone --skip-install --skip-git",
    "A template shipping `.bunny` as a link out of the project: the link file is refused, the command fails, nothing is written outside (D13). Before the move it was written through the link.",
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
    "A template shipping `.gitignore` as a link out of the project: it is refused after `git init`, the command fails, nothing is written outside (D13). Before the move it was written through the link.",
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
    ["wizard-script", "standalone", "Return JSON", false, true, true, false],
    "The whole wizard: name, type, template, no CI, install, git, no deploy. The scripted answers to the type and template questions are their new values, a kind's word and a template's name (D28).",
    { ...base, declared: ["D12", "D28"] },
  ),
  atTerminal(
    "init/wizard-all-declined",
    "scripts init",
    ["wizard-script", "middleware", "Empty", false, false, false, false],
    "Everything optional declined: no install, no repository, no deploy.",
    { ...base, declared: ["D28"] },
  ),
  atTerminal(
    "init/wizard-ci-and-deploy",
    "scripts init",
    ["wizard-script", "standalone", "Empty", true, false, true, "", false],
    "CI accepted implies git without asking; deploy accepted, the custom domain left blank, the browser declined.",
    { ...base, declared: ["D28"] },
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
    [],
    "No name under JSON, at a terminal: nothing is asked, and the error names --name (D4). Before the move the wizard opened.",
    { ...base, declared: ["D4"] },
  ),
  spawned(
    "init/no-type-no-terminal-json",
    "scripts init --name my-script --output json",
    "A name without a type under JSON: the error names --type (D4).",
    { ...base, declared: ["D4"] },
  ),
];
