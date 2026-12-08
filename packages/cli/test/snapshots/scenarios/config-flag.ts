import type { ProjectFile } from "../harness/sandbox.ts";
import type { Scenario } from "../harness/scenario.ts";
import {
  ALPHA,
  atTerminal,
  GAMMA,
  linkedTo,
  PICK_ALPHA,
  spawned,
} from "./helpers.ts";

/**
 * The runs given `--config <path>` (`-c`), across the commands that take
 * it. Each plants a root `bunny.jsonc` naming another script (1003), so
 * that reading the wrong file shows: the named file is the only file of
 * the project a run reads.
 */

type Files = Record<string, string | ProjectFile>;

const VERSION = '"version": "2026-05-11"';
/** A configuration file whose `scripts` section is `scripts`, as JSON text. */
const config = (scripts: string): string =>
  `{\n  ${VERSION},\n  "scripts": ${scripts}\n}\n`;
const withId = (id: string): string =>
  config(`{\n    "id": ${id},\n    "main": "dist/index.js"\n  }`);
/** A section that names no script. */
const NO_ID = config('{\n    "main": "dist/index.js"\n  }');
/** A section that names a script to create, and no id. */
const NAMED = config(
  '{\n    "name": "my-script",\n    "main": "dist/index.js"\n  }',
);
/** A file with no `scripts` section. */
const APPS_ONLY = `{\n  ${VERSION},\n  "app": {\n    "name": "shop"\n  }\n}\n`;
/** The root's file, naming another script than every named file. */
const ROOT: Files = { "bunny.jsonc": withId(GAMMA) };
/** Something in `apps/api/`, so that the directory is there. */
const API_THERE: Files = { "apps/api/.keep": "" };
const BUILD_IN_API: Files = {
  "apps/api/dist/index.js": "export default { fetch() {} };\n",
};
const LINK_ALPHA = linkedTo(Number(ALPHA), "alpha-standalone")[
  ".bunny/script.json"
];
/** A link file naming 1001, at `path`. */
const linkAt = (path: string): Files =>
  LINK_ALPHA === undefined ? {} : { [path]: LINK_ALPHA };

export const configFlagScenarios: Scenario[] = [
  // show: which file is read
  spawned(
    "show/config-flag",
    "scripts show --config apps/api/bunny.jsonc",
    "The named file's script is shown, not the root's, and stderr says which file was used, as for a file found above.",
    { files: { ...ROOT, "apps/api/bunny.jsonc": withId(ALPHA) } },
  ),
  spawned(
    "show/config-flag-json",
    "scripts show --config apps/api/bunny.jsonc --output json",
    "The document of the named file's script.",
    { files: { ...ROOT, "apps/api/bunny.jsonc": withId(ALPHA) } },
  ),
  spawned(
    "show/config-flag-other-name",
    "scripts show -c apps/api/scripts.staging.jsonc",
    "A file of any name is the project's configuration under `-c`, and the line names it.",
    { files: { ...ROOT, "apps/api/scripts.staging.jsonc": withId(ALPHA) } },
  ),
  spawned(
    "show/config-flag-other-name-json",
    "scripts show -c apps/api/scripts.staging.jsonc --output json",
    "The same under JSON: the named file's script.",
    { files: { ...ROOT, "apps/api/scripts.staging.jsonc": withId(ALPHA) } },
  ),
  spawned(
    "show/config-flag-here",
    "scripts show -c ./bunny.jsonc",
    "The working directory's own file, named: its script, and no line saying which file, as unbound.",
    { files: ROOT },
  ),
  atTerminal(
    "show/config-flag-no-link",
    "scripts show -c apps/api/scripts.jsonc --no-link",
    [PICK_ALPHA],
    "`--no-link` is the readers' own flag under `--config`: the named file names no script, the picker opens, and nothing is offered after.",
    { files: { ...ROOT, "apps/api/scripts.jsonc": APPS_ONLY } },
  ),
  spawned(
    "show/config-flag-no-config-json",
    "scripts show --no-config --output json",
    "`--no-config` is a run without the flag: the root's script.",
    { files: ROOT },
  ),
  spawned(
    "show/config-flag-no-value-json",
    "scripts show --config --output json",
    "`--config` with no path is the parser's refusal.",
    { files: ROOT },
  ),
  spawned(
    "show/config-flag-missing-json",
    "scripts show -c apps/none/x.jsonc --output json",
    "A named file that is not there stops the run, exit 1, and nothing is asked of the API.",
    { files: ROOT },
  ),
  spawned(
    "show/config-flag-missing-id-typed-json",
    `scripts show ${ALPHA} -c apps/none/x.jsonc --output json`,
    "A named file that is not there stops the run with an id typed too.",
    { files: ROOT },
  ),
  spawned(
    "show/config-flag-missing-logged-out",
    "scripts show -c apps/none/x.jsonc",
    "Logged out, `show` says so first: the named file is read after the login, as the nearest one is.",
    { files: ROOT, auth: "none" },
  ),
  spawned(
    "show/config-flag-directory-json",
    "scripts show -c apps/api --output json",
    "A directory named as the file stops the run, with its own sentence.",
    { files: { ...ROOT, ...API_THERE } },
  ),
  spawned(
    "show/config-flag-broken-id-typed-json",
    `scripts show ${ALPHA} -c apps/api/x.jsonc --output json`,
    "A named file that does not parse is passed over with an id typed, as the nearest one is: exit 0.",
    { files: { ...ROOT, "apps/api/x.jsonc": '{\n  "scripts": \n' } },
  ),
  spawned(
    "show/config-flag-trailing-slash-json",
    "scripts show -c apps/api/ --output json",
    "A path that ends in a separator names no file: refused before anything is read.",
    { files: ROOT },
  ),
  spawned(
    "show/config-flag-empty-json",
    ["scripts", "show", "--config=", "--output", "json"],
    "An empty path is refused.",
    { files: ROOT },
  ),
  spawned(
    "show/config-flag-twice-json",
    "scripts show -c a.jsonc --config b.jsonc --output json",
    "The flag given twice is refused, as every text flag of the family is.",
    { files: ROOT },
  ),
  spawned(
    "show/config-flag-trailing-slash-logged-out",
    "scripts show -c apps/api/",
    "Logged out, the refusal of the flag comes first: it is checked before the login.",
    { files: ROOT, auth: "none" },
  ),
  spawned(
    "show/config-flag-symlink",
    "scripts show -c apps/api/link.jsonc",
    "A named file that is a symbolic link is read through it.",
    {
      files: { ...ROOT, "elsewhere/real.jsonc": withId(ALPHA) },
      links: { "apps/api/link.jsonc": "../../elsewhere/real.jsonc" },
    },
  ),
  spawned(
    "show/config-flag-dangling-json",
    "scripts show -c apps/api/x.jsonc --output json",
    "A named link that leads nowhere is a file that cannot be read, with the system's code.",
    { files: ROOT, links: { "apps/api/x.jsonc": "nowhere.jsonc" } },
  ),
  spawned(
    "show/config-flag-no-section-json",
    "scripts show -c apps/api/scripts.jsonc --output json",
    "A named file with no `scripts` section names no script; the link beside it and the one in the working directory are not read.",
    {
      files: {
        ...ROOT,
        "apps/api/scripts.jsonc": APPS_ONLY,
        ...linkAt("apps/api/.bunny/script.json"),
        ...linkAt(".bunny/script.json"),
      },
    },
  ),
  spawned(
    "show/config-flag-no-id-link-beside-json",
    "scripts show -c apps/api/scripts.jsonc --output json",
    "A section with no id and a link beside it naming a script: no link is merged under `--config`, and both files stay as they were.",
    {
      files: {
        ...ROOT,
        "apps/api/scripts.jsonc": NO_ID,
        ...linkAt("apps/api/.bunny/script.json"),
      },
    },
  ),
  spawned(
    "show/config-flag-from-below",
    "scripts show -c ../api/bunny.jsonc",
    "Run from a sibling directory: the path stays relative to the working directory, in the line too.",
    {
      files: { ...ROOT, "apps/api/bunny.jsonc": withId(ALPHA) },
      cwd: "apps/web",
    },
  ),
  spawned(
    "show/config-flag-odd-name-json",
    ["scripts", "show", "-c", "apps/my api/x.jsonc", "--output", "json"],
    "A path a shell would split is quoted in the remedy that runs `link` with it.",
    { files: { ...ROOT, "apps/my api/x.jsonc": APPS_ONLY } },
  ),
  spawned(
    "show/config-flag-unseen-character-not-found-json",
    ["scripts", "show", "-c", "apps/a\u200bb/x.jsonc", "--output", "json"],
    "The file names a script the account does not have: the `Using` line and the hint name the file escaped, as one form.",
    { files: { ...ROOT, "apps/a\u200bb/x.jsonc": withId("999999") } },
  ),

  // env
  atTerminal(
    "env-list/config-flag-picker-link",
    "scripts env list -c apps/api/scripts.jsonc",
    [PICK_ALPHA, true],
    "The offer after a pick writes the named file, and its question names it.",
    { files: { ...ROOT, "apps/api/scripts.jsonc": APPS_ONLY } },
  ),
  spawned(
    "env-pull/config-flag-other-name",
    "scripts env pull -c apps/api/staging.jsonc",
    "The pulled `.env` is written in the named file's directory, whatever its name.",
    { files: { ...ROOT, "apps/api/staging.jsonc": withId(ALPHA) } },
  ),
  spawned(
    "env-pull/config-flag-unseen-character",
    ["scripts", "env", "pull", "-c", "apps/a\u200bb/staging.jsonc"],
    "A directory named with a character that is not seen is escaped in the `Using` line and in the line that names the `.env` written there.",
    { files: { ...ROOT, "apps/a\u200bb/staging.jsonc": withId(ALPHA) } },
  ),
  spawned(
    "env-push/config-flag-skips-conflicts",
    [
      "scripts",
      "env",
      "push",
      "--all",
      "--plain",
      "API_TOKEN",
      "-c",
      "apps/my api/x.jsonc",
    ],
    "A name held by the other kind is skipped, and the remedy that removes it carries `--config`, quoted for a shell, from the command's own render.",
    {
      files: {
        ...ROOT,
        "apps/my api/x.jsonc": withId(ALPHA),
        ".env": "API_TOKEN=1\nFRESH=3\n",
      },
    },
  ),
  spawned(
    "env-push/config-flag-needs-all-json",
    "scripts env push -c apps/api/bunny.jsonc --output json",
    "Nobody can choose what to push and `--all` was not given: the remedy carries `--config`.",
    {
      files: {
        ...ROOT,
        "apps/api/bunny.jsonc": withId(ALPHA),
        ".env": "GREETING=hello\n",
      },
    },
  ),
  spawned(
    "env-remove/config-flag-needs-name-json",
    "scripts env remove -c apps/api/bunny.jsonc --output json",
    "No name under JSON: the remedy carries `--config`, and nothing is asked of the API.",
    { files: { ...ROOT, "apps/api/bunny.jsonc": withId(ALPHA) } },
  ),

  // domains
  spawned(
    "domains-list/config-flag-json",
    "scripts domains list -c apps/api/bunny.jsonc --output json",
    "The zone of the named file's script.",
    { files: { ...ROOT, "apps/api/bunny.jsonc": withId(ALPHA) } },
  ),

  // deploy
  spawned(
    "deploy/config-flag-other-name",
    "scripts deploy -c apps/api/scripts.jsonc",
    "`scripts.main` is relative to the named file's directory: that file is uploaded.",
    {
      files: {
        ...ROOT,
        "apps/api/scripts.jsonc": withId(ALPHA),
        ...BUILD_IN_API,
      },
    },
  ),
  spawned(
    "deploy/config-flag-file-typed",
    "scripts deploy dist/other.js -c apps/api/scripts.jsonc",
    "A file typed is relative to the working directory, as it always is.",
    {
      files: {
        ...ROOT,
        "apps/api/scripts.jsonc": withId(ALPHA),
        "dist/other.js": "export default { fetch() {} };\n",
      },
    },
  ),
  spawned(
    "deploy/config-flag-create-forced",
    "scripts deploy -c apps/api/scripts.jsonc --force",
    "A named file that names a script to create: it is created with `--force` and recorded in that file, and stderr names it.",
    { files: { ...ROOT, "apps/api/scripts.jsonc": NAMED, ...BUILD_IN_API } },
  ),
  spawned(
    "deploy/config-flag-no-merge-json",
    "scripts deploy -c apps/api/scripts.jsonc --output json",
    "A section with no id and a link beside naming a script: nothing is merged, and the creation still needs `--force`.",
    {
      files: {
        ...ROOT,
        "apps/api/scripts.jsonc": NAMED,
        ...BUILD_IN_API,
        ...linkAt("apps/api/.bunny/script.json"),
      },
    },
  ),
  spawned(
    "deploy/config-flag-missing-logged-out",
    "scripts deploy -c apps/none/x.jsonc",
    "Logged out, a named file that is not there is said first: `deploy` reads its file before the login.",
    { files: ROOT, auth: "none" },
  ),
  spawned(
    "deploy/config-flag-no-section-json",
    "scripts deploy -c apps/api/scripts.jsonc --output json",
    "A named file with no section, no id typed: it names no script, and the hint says `pass --id`.",
    { files: { ...ROOT, "apps/api/scripts.jsonc": APPS_ONLY } },
  ),

  // delete
  spawned(
    "delete/config-flag-json",
    "scripts delete -c apps/api/bunny.jsonc --force --output json",
    "The id is taken out of the named file and the link beside it naming the script is removed; the working directory's link is left.",
    {
      files: {
        ...ROOT,
        "apps/api/bunny.jsonc": withId(ALPHA),
        ...linkAt("apps/api/.bunny/script.json"),
        ...linkAt(".bunny/script.json"),
      },
    },
  ),
  spawned(
    "delete/config-flag-missing-logged-out",
    "scripts delete -c apps/none/x.jsonc --force",
    "Logged out, a named file that is not there is said first: `delete` reads its file before the login.",
    { files: ROOT, auth: "none" },
  ),

  // link
  spawned(
    "link/config-flag-by-id",
    `scripts link -c apps/api/scripts.jsonc --id ${ALPHA}`,
    "A section is added to the named file, which has none.",
    { files: { ...ROOT, "apps/api/scripts.jsonc": APPS_ONLY } },
  ),
  spawned(
    "link/config-flag-by-id-json",
    `scripts link -c apps/api/scripts.jsonc --id ${ALPHA} --output json`,
    "The same under JSON.",
    { files: { ...ROOT, "apps/api/scripts.jsonc": APPS_ONLY } },
  ),
  spawned(
    "link/config-flag-other-name-missing",
    `scripts link -c apps/api/staging.jsonc --id ${ALPHA}`,
    "A named file that is not there is made, by its name, in its directory; no `bunny.jsonc` is made.",
    { files: { ...ROOT, ...API_THERE } },
  ),
  spawned(
    "link/config-flag-missing-directory",
    `scripts link -c apps/api/staging.jsonc --id ${ALPHA}`,
    "The named file's directory is not there: no directory is made, and the run stops before the login.",
    { files: ROOT },
  ),
  spawned(
    "link/config-flag-directory",
    `scripts link -c apps/api --id ${ALPHA}`,
    "A directory named as the file: the same sentence as the readers'.",
    { files: { ...ROOT, ...API_THERE } },
  ),
  spawned(
    "link/config-flag-other-id-logged-out",
    `scripts link -c apps/api/bunny.jsonc --id ${ALPHA}`,
    "The named file names another script: refused before the login, naming that file, with a remedy that changes it by hand.",
    {
      files: { ...ROOT, "apps/api/bunny.jsonc": withId(GAMMA) },
      auth: "none",
    },
  ),
  spawned(
    "link/config-flag-below-a-file",
    `scripts link -c ../api/x.jsonc --id ${ALPHA}`,
    "Run below a `bunny.jsonc` with no section, the named file is made with no warning: nothing above the working directory is looked for.",
    { files: { "bunny.jsonc": APPS_ONLY, ...API_THERE }, cwd: "apps/web" },
  ),
  spawned(
    "link/config-flag-links-left",
    `scripts link -c apps/api/x.jsonc --id ${ALPHA}`,
    "The link beside the named file and the one in the working directory are neither read nor removed.",
    {
      files: {
        ...ROOT,
        ...API_THERE,
        ...linkAt("apps/api/.bunny/script.json"),
        ...linkAt(".bunny/script.json"),
      },
    },
  ),

  // create
  spawned(
    "create/config-flag",
    "scripts create -c apps/api/scripts.jsonc --type standalone --no-pull-zone",
    "The script is named after the named file's directory, and recorded in that file, which is made.",
    { files: { ...ROOT, ...API_THERE } },
  ),
  spawned(
    "create/config-flag-json",
    "scripts create -c apps/api/scripts.jsonc --type standalone --no-pull-zone --output json",
    "The same under JSON.",
    { files: { ...ROOT, ...API_THERE } },
  ),
  spawned(
    "create/config-flag-names-a-script-json",
    "scripts create -c apps/api/scripts.jsonc --type standalone --no-pull-zone --output json",
    "The named file names a script: refused naming it, and the hint offers another file, not `--no-link`.",
    { files: { ...ROOT, "apps/api/scripts.jsonc": withId(GAMMA) } },
  ),
  spawned(
    "create/config-flag-no-link-json",
    "scripts create my-script -c apps/api/scripts.jsonc --no-link --output json",
    "`--config` and `--no-link` together are refused, first.",
    { files: { ...ROOT, ...API_THERE } },
  ),
  spawned(
    "create/config-flag-domain",
    "scripts create my-script -c apps/api/scripts.jsonc --type standalone --domain shop.example.net",
    "The domain is set up on the new pull zone, and the closing `Deploy:` line carries `--config`. With no Bunny DNS zone found, nothing of `.bunny/dns.json` is reached.",
    { files: { ...ROOT, ...API_THERE } },
  ),
  spawned(
    "create/config-flag-directory",
    "scripts create my-script -c apps/api --type standalone",
    "A directory named as the file stops the run before the login, with the readers' sentence.",
    { files: { ...ROOT, ...API_THERE } },
  ),
  spawned(
    "create/config-flag-missing-directory-logged-out",
    "scripts create my-script -c apps/api/scripts.jsonc --type standalone",
    "Logged out, a named file whose directory is not there is said first.",
    { files: ROOT, auth: "none" },
  ),

  // list takes no flag
  spawned(
    "list/config-flag-refused",
    "scripts list -c x.jsonc",
    "`list` reads no configuration: `-c` is an unknown argument.",
    { files: ROOT },
  ),
];
