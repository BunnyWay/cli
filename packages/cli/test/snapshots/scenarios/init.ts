import type { TemplateSpec } from "../harness/sandbox.ts";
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

/** A `bunny.jsonc` with this CLI's version and the given `scripts` section, as text. */
const sectionFile = (scripts: string): string =>
  `{\n  "version": "2026-05-11",\n  "scripts": ${scripts}\n}\n`;

/** A template with no `package.json` (so nothing is installed) and the given files beside its source. */
const templateWith = (
  files: Record<string, string>,
  links?: Record<string, string>,
): TemplateSpec => ({
  files: { ...TEMPLATE_WITHOUT_PACKAGE.files, ...files },
  ...(links === undefined ? {} : { links }),
});

/** The Empty catalogue template, shipping `files` and `links`. */
const catalogueWith = (
  files: Record<string, string>,
  links?: Record<string, string>,
) =>
  ({
    templates: { "es-empty-script": templateWith(files, links) },
    clones: true,
  }) as const;

/** A custom repository shipping `files`. */
const customWith = (files: Record<string, string>) =>
  ({
    templates: { "custom-template": templateWith(files) },
    clones: true,
  }) as const;

/** A template's section holding the three keys of the account (an id, a pull zone, a storage zone's binding) and a name that is not the project's. */
const TEMPLATE_RECORDS =
  '{\n    "id": 4101,\n    "name": "template-script",\n    "type": "standalone",\n    "pullZones": [{ "id": 4102 }],\n    "assets": { "directory": "public", "binding": "template-assets" }\n  }';

/** The same, with a comment beside the id: the id cannot be taken out. */
const RECORDS_COMMENT_BESIDE_ID =
  '{\n    "id": 4101, // the template\'s script\n    "name": "template-script",\n    "type": "standalone",\n    "pullZones": [{ "id": 4102 }],\n    "assets": { "directory": "public", "binding": "template-assets" }\n  }';

/** A file with an `app` block, no `scripts` section and no `version`. */
const APP_ONLY_NO_VERSION =
  '{\n  "app": {\n    "name": "shop",\n    "containers": {}\n  }\n}\n';

/** The run every refusal scenario makes unless it says otherwise: git runs, so the line saying it did not is printed. */
const RUN = "scripts init --name my-script --type standalone";

/** Said by every scenario below: they were recorded first on the command that neither read nor wrote `bunny.jsonc`. */
const FIRST =
  "Recorded on the old command first, which left `bunny.jsonc` as cloned and wrote `.bunny/script.json`, exit 0.";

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
 *
 * A template's `bunny.jsonc` that is read-only, a project directory in
 * which the file cannot be created, and a file that cannot be read
 * (`EACCES`) cannot be staged from a template: a template spec carries no
 * mode, git keeps only 644 and 755, and the stub install writes nothing.
 * Those rows are held in process, in `init.test.ts`.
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
    "The document: `Type` as a word and `DependenciesInstalled` (D1); the narration still goes to stderr. Before the move, `scriptType` as a number.",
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
    "The same under JSON, with the `--repo` alias: nothing is asked, nothing installed, `DependenciesInstalled: false` (D4).",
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
    "`--install` with a custom repository under JSON: the install runs, `DependenciesInstalled: true` (D11).",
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
    "`--install` on a template with no package.json: nothing to install, no package manager started, `DependenciesInstalled: false` (D11).",
    {
      templates: { "custom-template": TEMPLATE_WITHOUT_PACKAGE },
      clones: true,
      declared: ["D11"],
    },
  ),
  spawned(
    "init/install-flag-install-fails",
    "scripts init --name my-script --template-repo example-org/custom-template --install --output json",
    "`--install` with an install that fails: a warning, exit 0, `DependenciesInstalled: false` (D11).",
    { ...custom, installExitCode: 1, declared: ["D11"] },
  ),
  spawned(
    "init/install-flag-no-package-manager",
    "scripts init --name my-script --template-repo example-org/custom-template --install --output json",
    "`--install` with no package manager on PATH: a warning, exit 0, `DependenciesInstalled: false` (D11).",
    { ...custom, packageManagers: [], declared: ["D11"] },
  ),
  spawned(
    "init/install-fails-json",
    "scripts init --name my-script --type standalone --output json",
    "A catalogue install that fails, under JSON: a warning, exit 0, `DependenciesInstalled: false` (D1).",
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
    "A custom repository under JSON, at a terminal: nothing is asked and nothing is installed, `DependenciesInstalled: false` (D4). Before the move the question opened.",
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
    "The same with a 500 under JSON: exit 0, no `Script` in the document.",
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
    "A template shipping `.bunny` as a link out of the project: the link is removed as a link with the template's history, and what it pointed at is untouched.",
    {
      templates: {
        "es-empty-script": {
          files: TEMPLATE_WITHOUT_PACKAGE.files,
          links: { ".bunny": "{SANDBOX}/outside" },
        },
      },
      clones: true,
      outside: true,
      files: {
        "../outside/script.json":
          '{\n  "id": 4107,\n  "name": "outside-script",\n  "scriptType": 1\n}\n',
      },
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
  // A template's `bunny.jsonc`: what is recorded, removed and kept.
  spawned(
    "init/template-records",
    RUN,
    `A template whose section names its own script, pull zone and storage zone, under a name of its own: the three are removed from \`bunny.jsonc\` and the name replaced by the directory's, each with one line; \`type\` is kept. No link file. ${FIRST}`,
    catalogueWith({ "bunny.jsonc": sectionFile(TEMPLATE_RECORDS) }),
  ),
  spawned(
    "init/template-records-json",
    `${RUN} --output json`,
    `The same under JSON: \`init\`'s document, keys unchanged; the lines on stderr. ${FIRST}`,
    catalogueWith({ "bunny.jsonc": sectionFile(TEMPLATE_RECORDS) }),
  ),
  spawned(
    "init/template-records-deploy",
    `${RUN} --deploy`,
    `The same with \`--deploy\`: the template's records are removed at the record, then the new script's id and its pull zone are written into the section. Recorded on the old command first, where the template's id stayed in \`bunny.jsonc\` beside the link file's new id.`,
    catalogueWith({ "bunny.jsonc": sectionFile(TEMPLATE_RECORDS) }),
  ),
  spawned(
    "init/template-section-middleware",
    "scripts init --name my-script --template-repo example-org/custom-template",
    `A custom repository without \`--type\` whose section says \`"type": "middleware"\`: the project is a middleware one, and the section gains the directory's name. Recorded on the old command first, where a custom repository was always standalone.`,
    customWith({
      "bunny.jsonc": sectionFile('{\n    "type": "middleware"\n  }'),
    }),
  ),
  spawned(
    "init/template-section-middleware-json",
    "scripts init --name my-script --template-repo example-org/custom-template --output json",
    `The same under JSON: the document's \`Type\` is the section's. Recorded on the old command first, where it was \`standalone\`.`,
    customWith({
      "bunny.jsonc": sectionFile('{\n    "type": "middleware"\n  }'),
    }),
  ),
  spawned(
    "init/template-section-middleware-type-standalone",
    "scripts init --name my-script --template-repo example-org/custom-template --type standalone",
    `The same with \`--type standalone\`: the file keeps the template's \`"type": "middleware"\`, and one warning, once, says what later creations make. ${FIRST}`,
    customWith({
      "bunny.jsonc": sectionFile('{\n    "type": "middleware"\n  }'),
    }),
  ),
  spawned(
    "init/template-section-middleware-deploy",
    "scripts init --name my-script --template-repo example-org/custom-template --type standalone --deploy",
    `The same with \`--deploy\`: a standalone script is created and recorded, and the warning takes its form for a script that was created. ${FIRST}`,
    customWith({
      "bunny.jsonc": sectionFile('{\n    "type": "middleware"\n  }'),
    }),
  ),
  spawned(
    "init/template-app-only",
    RUN,
    `A template's \`bunny.jsonc\` with an \`app\` block and no section: the section is added, and the \`app\` block is kept byte for byte. ${FIRST}`,
    catalogueWith({
      "bunny.jsonc":
        '{\n  // the app this template deploys\n  "version": "2026-05-11",\n  "app": {\n    "name": "shop",\n    "containers": {}\n  }\n}\n',
    }),
  ),
  spawned(
    "init/template-main-assets",
    RUN,
    `A template's section with \`main\` and \`assets.directory\`: both kept, the name and the type added. ${FIRST}`,
    catalogueWith({
      "bunny.jsonc": sectionFile(
        '{\n    "main": "dist/index.js",\n    "assets": { "directory": "public" }\n  }',
      ),
    }),
  ),
  spawned(
    "init/template-ships-link",
    RUN,
    `A template shipping \`.bunny/script.json\` that names a script: \`.bunny\` is removed with the template's history, and \`bunny.jsonc\` is made. Recorded on the old command first, where the link file was replaced whole by one holding the kind alone.`,
    catalogueWith({
      ".bunny/script.json":
        '{\n  "id": 4103,\n  "name": "template-script",\n  "scriptType": 1\n}\n',
    }),
  ),
  spawned(
    "init/template-nested-records",
    RUN,
    "A template whose `bunny.jsonc` names its own script, pull zone and storage zone, and whose `worker/bunny.jsonc` and `worker/.bunny/script.json` name the script too: the project's own file loses the three, and each file below is named in one line and left as the template wrote it, exit 0. Recorded after the move only.",
    catalogueWith({
      "bunny.jsonc": sectionFile(TEMPLATE_RECORDS),
      "worker/bunny.jsonc": sectionFile(
        '{\n    "id": 4101,\n    "pullZones": [{ "id": 4102 }]\n  }',
      ),
      "worker/.bunny/script.json":
        '{\n  "id": 4101,\n  "name": "template-script",\n  "scriptType": 1\n}\n',
    }),
  ),
  spawned(
    "init/nested-name",
    "scripts init --name a/b --type standalone",
    `\`--name a/b\` under a directory \`a\` that has a \`bunny.jsonc\`: the project gets its own file, named \`b\`, and one line says the one above is not used in it. ${FIRST}`,
    {
      ...catalogueWith({}),
      files: {
        "a/bunny.jsonc": sectionFile('{\n    "name": "outer"\n  }'),
      },
    },
  ),
  spawned(
    "init/name-not-configurable",
    ["scripts", "init", "--name", "my​script", "--type", "standalone"],
    `A directory whose name holds a character that is not seen, which \`bunny.jsonc\` cannot hold as \`scripts.name\`: the template's name is removed and none written, with one line. ${FIRST}`,
    catalogueWith({
      "bunny.jsonc": sectionFile(
        '{\n    "name": "template-script",\n    "type": "standalone"\n  }',
      ),
    }),
  ),
  spawned(
    "init/template-section-without-type",
    "scripts init --name my-script --type middleware",
    `A template's section with the directory's name and no \`type\`, run with \`--type middleware\`: \`"type": "middleware"\` is inserted, and nothing else of the file moves. ${FIRST}`,
    catalogueWith({
      "bunny.jsonc": sectionFile('{\n    "name": "my-script"\n  }'),
    }),
  ),
  // A template's `bunny.jsonc` that cannot take the record: exit 1, the project kept, git not run.
  spawned(
    "init/refused-no-version",
    RUN,
    `A template's \`bunny.jsonc\` with no section and no \`version\`: refused, nothing written, git not run, exit 1; the hint gives the version to set. ${FIRST}`,
    catalogueWith({ "bunny.jsonc": APP_ONLY_NO_VERSION }),
  ),
  spawned(
    "init/refused-newer-version",
    RUN,
    `No section and a \`version\` from a newer CLI: refused, the hint says to update the CLI. ${FIRST}`,
    catalogueWith({ "bunny.jsonc": '{\n  "version": "2099-01-01"\n}\n' }),
  ),
  spawned(
    "init/refused-not-object",
    RUN,
    `A \`bunny.jsonc\` that is a list: refused as invalid, the file as cloned. ${FIRST}`,
    catalogueWith({ "bunny.jsonc": "[]\n" }),
  ),
  spawned(
    "init/refused-directory",
    RUN,
    `\`bunny.jsonc\` is a directory: refused as unreadable (\`EISDIR\`), the hint says to remove it. ${FIRST}`,
    catalogueWith({ "bunny.jsonc/keep": "" }),
  ),
  spawned(
    "init/refused-blank",
    RUN,
    `A \`bunny.jsonc\` holding a comment only: refused, it holds no configuration. ${FIRST}`,
    catalogueWith({ "bunny.jsonc": "// nothing yet\n" }),
  ),
  spawned(
    "init/refused-undecodable",
    RUN,
    `A section with the three account keys and a \`type\` that is not a kind: the three are removed, each with its line, then the section is refused as invalid. ${FIRST}`,
    catalogueWith({
      "bunny.jsonc": sectionFile(
        TEMPLATE_RECORDS.replace('"type": "standalone"', '"type": "bogus"'),
      ),
    }),
  ),
  spawned(
    "init/refused-comment-beside-id",
    RUN,
    `A comment beside the template's id: nothing can be taken out, so nothing is written; the refusal names the held records, with no suffix, and the hint ends with the name to set. ${FIRST}`,
    catalogueWith({ "bunny.jsonc": sectionFile(RECORDS_COMMENT_BESIDE_ID) }),
  ),
  spawned(
    "init/refused-comment-beside-name",
    RUN,
    `A comment beside the template's \`scripts.name\`: the three account keys are removed, then the name cannot be replaced and the record is refused. ${FIRST}`,
    catalogueWith({
      "bunny.jsonc": sectionFile(
        TEMPLATE_RECORDS.replace(
          '"name": "template-script",',
          '"name": "template-script", // the template\'s name',
        ),
      ),
    }),
  ),
  spawned(
    "init/refused-comment-at-insertion",
    RUN,
    `The three account keys and no \`name\`, with a comment that opens on the section's brace line and closes on the next, where the name would go: the three are removed, then the insertion is refused. ${FIRST}`,
    catalogueWith({
      "bunny.jsonc": sectionFile(
        '{ /* the template\'s\n    records */\n    "id": 4101,\n    "pullZones": [{ "id": 4102 }],\n    "assets": { "directory": "public", "binding": "template-assets" }\n  }',
      ),
    }),
  ),
  spawned(
    "init/refused-link-in",
    RUN,
    `\`bunny.jsonc\` is a link to \`config/base.jsonc\` in the project, which holds the three account keys: refused before anything is read, both files untouched. ${FIRST}`,
    catalogueWith(
      { "config/base.jsonc": sectionFile(TEMPLATE_RECORDS) },
      { "bunny.jsonc": "config/base.jsonc" },
    ),
  ),
  spawned(
    "init/template-config-links-out",
    RUN,
    `A template shipping \`bunny.jsonc\` as a link to a file outside the project that holds the three account keys: refused before anything is read, and the file outside is untouched (D13). ${FIRST}`,
    {
      ...catalogueWith({}, { "bunny.jsonc": "{SANDBOX}/outside/bunny.jsonc" }),
      outside: true,
      files: { "../outside/bunny.jsonc": sectionFile(TEMPLATE_RECORDS) },
      declared: ["D13"],
    },
  ),
  spawned(
    "init/refused-dangling-link",
    RUN,
    `\`bunny.jsonc\` is a link to nothing: refused as a link. ${FIRST}`,
    catalogueWith({}, { "bunny.jsonc": "missing.jsonc" }),
  ),
  spawned(
    "init/refused-link-to-directory",
    RUN,
    `\`bunny.jsonc\` is a link to the project's \`src\` directory: refused as a link. ${FIRST}`,
    catalogueWith({}, { "bunny.jsonc": "src" }),
  ),
  spawned(
    "init/refused-id-twice",
    RUN,
    `\`scripts.id\` written twice: nothing is taken out and nothing written; the refusal names the id and the decoder's duplicate. ${FIRST}`,
    catalogueWith({
      "bunny.jsonc": sectionFile(
        '{\n    "id": 4101,\n    "name": "my-script",\n    "id": 4101\n  }',
      ),
    }),
  ),
  spawned(
    "init/refused-zones-twice",
    RUN,
    `\`scripts.pullZones\` written twice: refused likewise, the zones counted across both. ${FIRST}`,
    catalogueWith({
      "bunny.jsonc": sectionFile(
        '{\n    "name": "my-script",\n    "pullZones": [{ "id": 4102 }],\n    "pullZones": [{ "id": 4105 }]\n  }',
      ),
    }),
  ),
  spawned(
    "init/refused-scripts-twice",
    RUN,
    `Two \`scripts\` sections, the id in the last: refused likewise. ${FIRST}`,
    catalogueWith({
      "bunny.jsonc":
        '{\n  "version": "2026-05-11",\n  "scripts": { "name": "my-script" },\n  "scripts": { "id": 4101, "name": "my-script" }\n}\n',
    }),
  ),
  spawned(
    "init/refused-assets-twice",
    RUN,
    `\`scripts.assets\` written twice, the binding in the last: refused likewise. ${FIRST}`,
    catalogueWith({
      "bunny.jsonc": sectionFile(
        '{\n    "name": "my-script",\n    "assets": { "directory": "public" },\n    "assets": { "directory": "public", "binding": "template-assets" }\n  }',
      ),
    }),
  ),
  spawned(
    "init/refused-assets-directory-twice",
    RUN,
    `\`scripts.assets.directory\` written twice beside an id: refused likewise, the hint saying to write it once. ${FIRST}`,
    catalogueWith({
      "bunny.jsonc": sectionFile(
        '{\n    "id": 4101,\n    "name": "my-script",\n    "assets": { "directory": "public", "directory": "static" }\n  }',
      ),
    }),
  ),
  spawned(
    "init/refused-main-twice-with-id",
    RUN,
    `\`scripts.main\` written twice beside an id: refused likewise, the hint saying to write it once. ${FIRST}`,
    catalogueWith({
      "bunny.jsonc": sectionFile(
        '{\n    "id": 4101,\n    "name": "my-script",\n    "main": "a.js",\n    "main": "b.js"\n  }',
      ),
    }),
  ),
  spawned(
    "init/refused-main-twice",
    RUN,
    `\`scripts.main\` written twice beside a \`scripts.name\` and no account key: the file is invalid, worded as \`create\` and \`deploy\` word it; the name is not a held record. ${FIRST}`,
    catalogueWith({
      "bunny.jsonc": sectionFile(
        '{\n    "name": "template-script",\n    "main": "a.js",\n    "main": "b.js"\n  }',
      ),
    }),
  ),
  spawned(
    "init/refused-escaped-id",
    RUN,
    `An \`id\` written with escapes beside a plain one: the same key twice, refused likewise. ${FIRST}`,
    catalogueWith({
      "bunny.jsonc": sectionFile(
        '{\n    "\\u0069\\u0064": 4101,\n    "name": "my-script",\n    "id": 4106\n  }',
      ),
    }),
  ),
  spawned(
    "init/refused-unknown-key-twice",
    RUN,
    `An id, and a key the section does not know, holding ESC and U+202E, written twice: refused likewise, the key printed escaped. ${FIRST}`,
    catalogueWith({
      "bunny.jsonc": sectionFile(
        '{\n    "id": 4101,\n    "name": "my-script",\n    "x\\u001b\\u202ey": 1,\n    "x\\u001b\\u202ey": 2\n  }',
      ),
    }),
  ),
  spawned(
    "init/refused-kind-differs",
    RUN,
    `A section saying \`"type": "middleware"\` with a comment beside its id, run with \`--type standalone\`: refused, and the hint names \`--type standalone\`. ${FIRST}`,
    catalogueWith({
      "bunny.jsonc": sectionFile(
        '{\n    "id": 4101, // the template\'s script\n    "name": "my-script",\n    "type": "middleware"\n  }',
      ),
    }),
  ),
  spawned(
    "init/refused-kind-absent",
    "scripts init --name my-script --type middleware",
    `A section with no \`type\` and a comment beside its id, run with \`--type middleware\`: refused, and the hint names \`--type middleware\`. ${FIRST}`,
    catalogueWith({
      "bunny.jsonc": sectionFile(
        '{\n    "id": 4101, // the template\'s script\n    "name": "my-script"\n  }',
      ),
    }),
  ),
  spawned(
    "init/refused-kind-equal",
    RUN,
    `A section saying \`"type": "standalone"\` with a comment beside its id, run with \`--type standalone\`: refused, and the hint names no \`--type\`. ${FIRST}`,
    catalogueWith({
      "bunny.jsonc": sectionFile(
        '{\n    "id": 4101, // the template\'s script\n    "name": "my-script",\n    "type": "standalone"\n  }',
      ),
    }),
  ),
  spawned(
    "init/refused-no-version-kind",
    "scripts init --name my-script --type middleware",
    `No section and no \`version\`, run with \`--type middleware\`: refused, and the hint names \`--type middleware\`, since there is no section to say the kind. ${FIRST}`,
    catalogueWith({ "bunny.jsonc": APP_ONLY_NO_VERSION }),
  ),
  spawned(
    "init/refused-comment-beside-id-json",
    `${RUN} --output json`,
    `As \`init/refused-comment-beside-id\`, under JSON: the error document on stdout, the lines on stderr. ${FIRST}`,
    catalogueWith({ "bunny.jsonc": sectionFile(RECORDS_COMMENT_BESIDE_ID) }),
  ),
];
