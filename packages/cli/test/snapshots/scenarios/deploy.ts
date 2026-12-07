import { IDS } from "@bunny.net/scripting/testing";
import {
  ALPHA,
  creation,
  fault,
  GAMMA,
  INIT_DEFAULTS_CONFIG,
  LINKED_ALPHA,
  linkedTo,
  MISSING,
  spawned,
} from "./helpers.ts";

const BUILD = { "dist/index.js": "export default { fetch() {} };\n" };

/** A `bunny.jsonc` whose `scripts` section is `scripts`, as JSON text. */
const config = (scripts: string, version = '"version": "2026-05-11",') =>
  `{\n  ${version}\n  "scripts": ${scripts}\n}\n`;
const CONFIGURED = {
  "bunny.jsonc": config(`{ "id": ${IDS.alpha}, "main": "dist/index.js" }`),
};
/** A configuration with assets and no pull zone listed: the directory is `public`, and the storage zone's name is derived. */
const WITH_ASSETS = {
  "bunny.jsonc": config(
    `{\n    "id": ${IDS.alpha},\n    "main": "dist/index.js",\n    "assets": { "directory": "./public" }\n  }`,
  ),
};
/** The same, with the storage zone named. */
const WITH_BOUND_ASSETS = {
  "bunny.jsonc": config(
    `{\n    "id": ${IDS.alpha},\n    "main": "dist/index.js",\n    "assets": { "directory": "./public", "binding": "site-assets" }\n  }`,
  ),
};
/** An assets directory of ten files, in three directories: more than a sync sends at one time. */
const SITE = Object.fromEntries(
  [
    "index.html",
    "about.html",
    "404.html",
    "css/site.css",
    "css/print.css",
    "js/app.js",
    "js/vendor.js",
    "img/logo.svg",
    "img/icons/a.svg",
    "img/icons/b.svg",
  ].map((path) => [`public/${path}`, `<!-- ${path} -->\n`]),
);
/** A configuration that names a script to create: a name, no id. `extra` is more keys of the section, each on its line. */
const named = (extra = "") => ({
  "bunny.jsonc": config(
    `{\n    "name": "my-script",${extra}\n    "main": "dist/index.js"\n  }`,
  ),
});
const NAMED = named();
// A link to another script than the configuration's: beside a configuration that names a script it is not read.
const LINKED_GAMMA_TOO = linkedTo(IDS.gamma, "gamma-bare");

/** Recorded on the command as it was before it read `bunny.jsonc`, and moved by that change (D30). */
const MOVED_BY_CONFIGURATION: ReadonlySet<string> = new Set([
  "deploy/no-file-unlinked",
  "deploy/no-file-linked",
  "deploy/id-flag-no-file",
  "deploy/file-flag-alone",
  "deploy/empty-file-linked",
  "deploy/empty-file-with-id",
  "deploy/config-truncated",
  "deploy/config-root-not-an-object",
  "deploy/config-is-a-directory",
]);

const scenarios = [
  spawned(
    "deploy/publish",
    `scripts deploy dist/index.js ${ALPHA}`,
    "Upload, publish, then read the script and its pull zone to print where it is live.",
    { files: BUILD },
  ),
  spawned(
    "deploy/publish-json",
    `scripts deploy dist/index.js ${ALPHA} --output json`,
    "Under JSON nothing is read after the publish.",
    { files: BUILD },
  ),
  spawned(
    "deploy/skip-publish",
    `scripts deploy dist/index.js ${ALPHA} --skip-publish`,
    "Upload only.",
    { files: BUILD },
  ),
  spawned(
    "deploy/skip-publish-json",
    `scripts deploy dist/index.js ${ALPHA} --skip-publish --output json`,
    "Upload only, `Published: false`.",
    { files: BUILD },
  ),
  spawned(
    "deploy/linked",
    "scripts deploy dist/index.js --output json",
    "With no id the linked script is deployed.",
    { files: { ...BUILD, ...LINKED_ALPHA } },
  ),
  spawned(
    "deploy/no-pull-zone",
    `scripts deploy dist/index.js ${GAMMA}`,
    "A script without a pull zone: no `Live at` line.",
    { files: BUILD },
  ),
  spawned(
    "deploy/no-id-logged-out",
    "scripts deploy dist/index.js",
    "Order of checks, first: the script id.",
    { files: BUILD, auth: "none" },
  ),
  spawned(
    "deploy/missing-file-logged-out",
    `scripts deploy dist/absent.js ${ALPHA}`,
    "Order of checks, second: the file, before the login.",
    { auth: "none" },
  ),
  spawned(
    "deploy/logged-out",
    `scripts deploy dist/index.js ${ALPHA}`,
    "Order of checks, third: the login; no request is sent.",
    { files: BUILD, auth: "none" },
  ),
  spawned(
    "deploy/nothing-to-publish",
    `scripts deploy dist/index.js ${ALPHA}`,
    "A publish the API refuses: its 400 message is shown; the upload was already sent. The refusal is a fault: the recorded API publishes unchanged code and was not seen to refuse.",
    {
      files: BUILD,
      api: fault({
        method: "POST",
        path: /\/publish$/,
        status: 400,
        body: {
          ErrorKey: "script.nothing_to_publish",
          Field: "Code",
          Message: "Nothing to publish",
        },
      }),
    },
  ),
  spawned(
    "deploy/nothing-to-publish-json",
    `scripts deploy dist/index.js ${ALPHA} --output json`,
    "The same under JSON: `status: 400` and `field` from the API's error body.",
    {
      files: BUILD,
      api: fault({
        method: "POST",
        path: /\/publish$/,
        status: 400,
        body: {
          ErrorKey: "script.nothing_to_publish",
          Field: "Code",
          Message: "Nothing to publish",
        },
      }),
    },
  ),
  spawned(
    "deploy/not-found-json",
    `scripts deploy dist/index.js ${MISSING} --output json`,
    "A missing script fails on the upload with `status: 404` and the `field` of the API's error body.",
    { files: BUILD, declared: ["D20"] },
  ),
  spawned(
    "deploy/unreadable-zone",
    `scripts deploy dist/index.js ${ALPHA}`,
    "A pull zone that cannot be read after publishing: the zone's default hostname stands in, and a warning says which zone was left out (D7). Before the move nothing was said.",
    {
      files: BUILD,
      api: fault({
        method: "GET",
        path: `/pullzone/${IDS.alphaZone}`,
        status: 500,
      }),
    },
  ),
  // Recorded on the command as it was before `bunny.jsonc` was read, so that what moved is seen against it.
  spawned(
    "deploy/no-file-unlinked",
    "scripts deploy",
    "No file, no configuration, no link.",
  ),
  spawned(
    "deploy/no-file-linked",
    "scripts deploy --output json",
    "No file and no configuration, in a linked directory.",
    { files: LINKED_ALPHA },
  ),
  spawned(
    "deploy/number-as-file",
    `scripts deploy ${ALPHA}`,
    "One positional is the file, whatever it looks like.",
  ),
  spawned(
    "deploy/id-flag-no-file",
    `scripts deploy --id ${ALPHA}`,
    "`--id` is the positional `id` to the parser: an id and no file.",
    { files: BUILD },
  ),
  spawned(
    "deploy/id-flag-with-file",
    `scripts deploy dist/index.js --id ${ALPHA} --output json`,
    "`--id` beside a file names the script.",
    { files: BUILD },
  ),
  spawned(
    "deploy/id-positional-and-flag",
    `scripts deploy dist/index.js ${ALPHA} --id ${GAMMA} --output json`,
    "A positional id and `--id`: what the parser keeps.",
    { files: BUILD },
  ),
  spawned(
    "deploy/id-flag-twice",
    `scripts deploy dist/index.js --id ${ALPHA} --id ${GAMMA} --output json`,
    "`--id` twice.",
    { files: BUILD },
  ),
  spawned(
    "deploy/file-flag",
    `scripts deploy --file dist/index.js ${ALPHA} --output json`,
    "`--file` in place of the positional; the positional that follows is read as the file.",
    { files: BUILD },
  ),
  spawned(
    "deploy/file-flag-alone",
    "scripts deploy --file dist/index.js --output json",
    "`--file` and nothing else, in a linked directory.",
    { files: { ...BUILD, ...LINKED_ALPHA } },
  ),
  spawned(
    "deploy/file-positional-and-flag",
    `scripts deploy dist/index.js --file dist/other.js --id ${ALPHA} --output json`,
    "A positional file and `--file`: the positional is kept.",
    { files: BUILD },
  ),
  spawned(
    "deploy/file-flag-negated",
    `scripts deploy dist/index.js --no-file --id ${ALPHA} --output json`,
    "`--no-file` beside a positional file.",
    { files: BUILD },
  ),
  spawned(
    "deploy/file-flag-bare",
    `scripts deploy dist/index.js --id ${ALPHA} --output json --file`,
    "A bare `--file` beside a positional file.",
    { files: BUILD },
  ),
  spawned(
    "deploy/empty-file-linked",
    ["scripts", "deploy", "", "--output", "json"],
    "An empty file argument in a linked directory.",
    { files: LINKED_ALPHA },
  ),
  spawned(
    "deploy/empty-file-with-id",
    ["scripts", "deploy", "", ALPHA, "--output", "json"],
    "An empty file argument beside an id.",
  ),
  // A `bunny.jsonc` without a `scripts` section beside a file argument: the link decides.
  spawned(
    "deploy/config-sites-only",
    "scripts deploy dist/index.js --output json",
    "A `bunny.jsonc` with `sites` only and no `version`: not a scripts configuration; the linked script is deployed.",
    {
      files: {
        ...BUILD,
        ...LINKED_ALPHA,
        "bunny.jsonc": '{\n  // a site\n  "sites": {}\n}\n',
      },
    },
  ),
  spawned(
    "deploy/config-trailing-comma",
    "scripts deploy dist/index.js --output json",
    "A trailing comma in `bunny.jsonc` is not a broken file.",
    {
      files: {
        ...BUILD,
        ...LINKED_ALPHA,
        "bunny.jsonc": '{\n  "sites": {},\n}\n',
      },
    },
  ),
  spawned(
    "deploy/config-byte-order-mark",
    "scripts deploy dist/index.js --output json",
    "A byte-order mark at the head of `bunny.jsonc` is not a broken file.",
    {
      files: {
        ...BUILD,
        ...LINKED_ALPHA,
        "bunny.jsonc": '\uFEFF{ "sites": {} }\n',
      },
    },
  ),
  spawned(
    "deploy/config-empty",
    "scripts deploy dist/index.js --output json",
    "An empty `bunny.jsonc` has no `scripts` section.",
    { files: { ...BUILD, ...LINKED_ALPHA, "bunny.jsonc": "" } },
  ),
  spawned(
    "deploy/config-truncated",
    "scripts deploy dist/index.js --output json",
    "A `bunny.jsonc` cut short beside a file argument.",
    {
      files: {
        ...BUILD,
        ...LINKED_ALPHA,
        "bunny.jsonc": '{\n  "scripts": {\n    "main": "dist/index.js"',
      },
    },
  ),
  spawned(
    "deploy/config-root-not-an-object",
    "scripts deploy dist/index.js --output json",
    "A `bunny.jsonc` whose root is a list beside a file argument.",
    { files: { ...BUILD, ...LINKED_ALPHA, "bunny.jsonc": "[1, 2]\n" } },
  ),
  spawned(
    "deploy/config-is-a-directory",
    "scripts deploy dist/index.js --output json",
    "`bunny.jsonc` is a directory beside a file argument: it is there and cannot be read.",
    {
      files: { ...BUILD, ...LINKED_ALPHA, "bunny.jsonc/inside": "" },
    },
  ),
  // A `bunny.jsonc` with a `scripts` section: the configuration decides. A link beside the file is read only when the section names no script (`scenarios/project-config.ts`).
  spawned(
    "deploy/configured",
    "scripts deploy",
    "The script and the file both come from `bunny.jsonc`.",
    { files: { ...BUILD, ...CONFIGURED } },
  ),
  spawned(
    "deploy/configured-json",
    "scripts deploy --output json",
    "The same under JSON: `File` is the path as it would have been typed.",
    { files: { ...BUILD, ...CONFIGURED } },
  ),
  spawned(
    "deploy/configured-ignores-link",
    "scripts deploy --output json",
    "A link file naming another script is not read: the configuration's script is deployed.",
    { files: { ...BUILD, ...CONFIGURED, ...LINKED_GAMMA_TOO } },
  ),
  spawned(
    "deploy/configured-link-unreadable",
    "scripts deploy --output json",
    "A link file that would fail any read does not fail the deploy: it is not read. Its control is `show/link-file-is-a-directory`.",
    {
      files: { ...BUILD, ...CONFIGURED, ".bunny/script.json/inside": "" },
    },
  ),
  spawned(
    "deploy/configured-file-argument",
    "scripts deploy dist/other.js --output json",
    "The file argument wins over `scripts.main`.",
    {
      files: {
        ...BUILD,
        ...CONFIGURED,
        "dist/other.js": "export default {};\n",
      },
    },
  ),
  spawned(
    "deploy/configured-id-argument",
    `scripts deploy dist/index.js ${GAMMA} --output json`,
    "The id argument wins over `scripts.id`.",
    { files: { ...BUILD, ...CONFIGURED } },
  ),
  spawned(
    "deploy/configured-id-flag",
    `scripts deploy --id ${GAMMA} --output json`,
    "`--id` with the file from `scripts.main`.",
    { files: { ...BUILD, ...CONFIGURED } },
  ),
  spawned(
    "deploy/configured-empty-file",
    ["scripts", "deploy", "", "--output", "json"],
    "An empty file argument is no file: `scripts.main` is deployed.",
    { files: { ...BUILD, ...CONFIGURED } },
  ),
  spawned(
    "deploy/configured-no-id",
    "scripts deploy",
    "No `scripts.id`, no link beside the file and no id given: an error naming both.",
    {
      files: {
        ...BUILD,
        "bunny.jsonc": config('{ "main": "dist/index.js" }'),
      },
    },
  ),
  spawned(
    "deploy/configured-no-main",
    "scripts deploy --output json",
    "No `scripts.main` and no file given.",
    { files: { ...BUILD, "bunny.jsonc": config(`{ "id": ${IDS.alpha} }`) } },
  ),
  spawned(
    "deploy/configured-main-missing-file",
    "scripts deploy",
    "`scripts.main` names a file that is not there.",
    { files: CONFIGURED },
  ),
  spawned(
    "deploy/configured-in-parent",
    "scripts deploy",
    "The configuration is found in a directory above: one line on stderr names it and the script it selects, and `main` is relative to it.",
    {
      files: { ...BUILD, ...CONFIGURED, "src/deep/keep": "" },
      cwd: "src/deep",
    },
  ),
  spawned(
    "deploy/configured-in-parent-verbose",
    "scripts deploy --verbose --output json",
    "The same under JSON and `--verbose`: the line and the path are on stderr.",
    {
      files: { ...BUILD, ...CONFIGURED, "src/deep/keep": "" },
      cwd: "src/deep",
    },
  ),
  spawned(
    "deploy/configured-in-parent-both-arguments",
    `scripts deploy ../../dist/index.js ${GAMMA}`,
    "With both arguments the configuration decides nothing, and is still named: the line follows the mode.",
    {
      files: { ...BUILD, ...CONFIGURED, "src/deep/keep": "" },
      cwd: "src/deep",
    },
  ),
  spawned(
    "deploy/configured-nearest-without-section",
    "scripts deploy dist/index.js --output json",
    "The nearest `bunny.jsonc` has no `scripts` section: the one above, which has, is not looked for; the linked script is deployed.",
    {
      files: {
        ...CONFIGURED,
        "app/bunny.jsonc": '{ "sites": {} }\n',
        "app/dist/index.js": "export default {};\n",
        "app/.bunny/script.json": JSON.stringify({ id: IDS.gamma }),
      },
      cwd: "app",
    },
  ),
  spawned(
    "deploy/configured-invalid",
    "scripts deploy dist/index.js",
    "An invalid section fails the deploy even with a file argument: one error, the issues as lines of the hint.",
    {
      files: {
        ...BUILD,
        "bunny.jsonc": config(
          '{ "id": "1001", "main": 7, "engine": { "kind": "node" } }',
        ),
      },
    },
  ),
  spawned(
    "deploy/configured-invalid-json",
    `scripts deploy dist/index.js ${ALPHA} --output json`,
    "The same under JSON, with both arguments: `error` and `hint`, no `status`, no `validationErrors`.",
    {
      files: {
        ...BUILD,
        "bunny.jsonc": config(
          '{ "id": "1001", "main": 7, "engine": { "kind": "node" } }',
        ),
      },
    },
  ),
  spawned(
    "deploy/configured-unknown-key",
    "scripts deploy",
    "A key the section does not have, its name printed with its control characters escaped.",
    {
      files: {
        ...BUILD,
        "bunny.jsonc": config(
          `{ "id": ${IDS.alpha}, "ma\\u001b[2Kin\\nError: forged": "dist/index.js" }`,
        ),
      },
    },
  ),
  spawned(
    "deploy/configured-assets",
    "scripts deploy",
    "Assets configured, nobody to ask and no `--force`: what the deploy would create is listed on stderr, the deploy is refused, and neither the API nor the storage host received a write.",
    {
      files: { ...BUILD, ...SITE, ...WITH_ASSETS },
      storage: true,
    },
  ),
  spawned(
    "deploy/assets-first-forced",
    "scripts deploy --force --output json",
    "A first deploy with assets, `--force` answering its question: the storage zone the file names and the pull zone are created, the zone's id is written to `bunny.jsonc`, the files are synced (more than eight, so uploads overlap) before the pull zone gets its two rules, then the code is published. The document gains `PullZones`, `StorageZone` and `Assets`.",
    {
      files: { ...BUILD, ...SITE, ...WITH_BOUND_ASSETS },
      storage: true,
    },
  ),
  spawned(
    "deploy/configured-main-leaves-project",
    "scripts deploy dist/index.js",
    "A `main` that leaves the project is an invalid configuration, also when the file argument wins.",
    {
      files: {
        ...BUILD,
        "bunny.jsonc": config(
          `{ "id": ${IDS.alpha}, "main": "../outside.js" }`,
        ),
      },
    },
  ),
  spawned(
    "deploy/configured-main-backslash",
    "scripts deploy",
    "A backslash in `main`: refused, and told to write a slash.",
    {
      files: {
        ...BUILD,
        "bunny.jsonc": config(
          `{ "id": ${IDS.alpha}, "main": "dist\\\\index.js" }`,
        ),
      },
    },
  ),
  spawned(
    "deploy/configured-no-version",
    "scripts deploy",
    "A `scripts` section in a file with no `version`.",
    {
      files: { ...BUILD, "bunny.jsonc": config(`{ "id": ${IDS.alpha} }`, "") },
    },
  ),
  spawned(
    "deploy/configured-unknown-version",
    "scripts deploy",
    "A `version` this CLI does not know; the file's own value is not printed.",
    {
      files: {
        ...BUILD,
        "bunny.jsonc": config(
          `{ "id": ${IDS.alpha} }`,
          '"version": "2031-01-01",',
        ),
      },
    },
  ),
  spawned(
    "deploy/configured-section-twice",
    "scripts deploy",
    "The section written twice: refused, where the parser would keep the last and say nothing.",
    {
      files: {
        ...BUILD,
        "bunny.jsonc": `{ "version": "2026-05-11", "scripts": { "id": ${IDS.gamma} }, "scripts": { "id": ${IDS.alpha}, "main": "dist/index.js" } }\n`,
      },
    },
  ),
  spawned(
    "deploy/configured-section-null",
    "scripts deploy dist/index.js",
    "A `scripts` that is `null` is a section, and an invalid one.",
    { files: { ...BUILD, ...LINKED_ALPHA, "bunny.jsonc": config("null") } },
  ),
  spawned(
    "deploy/configured-invalid-id-first",
    "scripts deploy dist/index.js 0",
    "Order of checks, first: the id argument, before the configuration is looked for.",
    { files: { ...BUILD, "bunny.jsonc": config("null") }, auth: "none" },
  ),
  spawned(
    "deploy/configured-file-flag-twice-first",
    "scripts deploy --file a.js --file b.js",
    "`--file` twice is refused before the configuration is looked for.",
    { files: { ...BUILD, "bunny.jsonc": config("null") }, auth: "none" },
  ),
  spawned(
    "deploy/configured-invalid-logged-out",
    "scripts deploy",
    "Order of checks, second: the configuration, before the script and the login.",
    { files: { "bunny.jsonc": config("null") }, auth: "none" },
  ),
  spawned(
    "deploy/configured-no-id-logged-out",
    "scripts deploy",
    "Order of checks, third: the script, before the file.",
    {
      files: { "bunny.jsonc": config('{ "main": "dist/absent.js" }') },
      auth: "none",
    },
  ),
  spawned(
    "deploy/configured-missing-file-logged-out",
    "scripts deploy",
    "Order of checks, fourth: the file, before the login.",
    { files: CONFIGURED, auth: "none" },
  ),
  spawned(
    "deploy/configured-logged-out",
    "scripts deploy",
    "Order of checks, last: the login; no request is sent. The configuration in a parent directory is named before it.",
    {
      files: { ...BUILD, ...CONFIGURED, "src/keep": "" },
      cwd: "src",
      auth: "none",
    },
  ),
  spawned(
    "deploy/configured-main-is-a-directory",
    "scripts deploy",
    "`scripts.main` names a directory: an error that names the key, exit 1. A directory typed as the argument is still refused when it is read.",
    {
      files: {
        ...BUILD,
        "bunny.jsonc": config(`{ "id": ${IDS.alpha}, "main": "dist" }`),
      },
    },
  ),
  spawned(
    "deploy/configured-main-is-a-directory-json",
    "scripts deploy --output json",
    "The same under JSON.",
    {
      files: {
        ...BUILD,
        "bunny.jsonc": config(`{ "id": ${IDS.alpha}, "main": "dist" }`),
      },
    },
  ),
  spawned(
    "deploy/configured-numeric-main",
    "scripts deploy",
    "A `scripts.main` that is a whole number and is not there: no hint naming `--id`, which is for a number that was typed; the hint says where the name came from.",
    {
      files: {
        "bunny.jsonc": config(`{ "id": ${IDS.alpha}, "main": "1001" }`),
      },
    },
  ),
  spawned(
    "deploy/configured-unknown-key-twice",
    "scripts deploy",
    "An unknown key written twice is named; it is not the section written twice.",
    {
      files: {
        ...BUILD,
        "bunny.jsonc": config(`{ "id": ${IDS.alpha}, "x": 1, "x": 2 }`),
      },
    },
  ),
  spawned(
    "deploy/configured-many-issues",
    "scripts deploy",
    "More issues than are listed: the first twenty, and how many more.",
    {
      files: {
        ...BUILD,
        "bunny.jsonc": config(
          `{ ${Array.from({ length: 25 }, (_, n) => `"k${n}": 0`).join(", ")} }`,
        ),
      },
    },
  ),
  spawned(
    "deploy/config-single-quotes",
    "scripts deploy dist/index.js --output json",
    "A `bunny.jsonc` with no `scripts` section that does not parse: the file cannot be used, and is not called a scripts configuration.",
    {
      files: { ...BUILD, ...LINKED_ALPHA, "bunny.jsonc": "{ 'sites': {} }\n" },
    },
  ),
  spawned(
    "deploy/config-above-unreadable",
    "scripts deploy dist/index.js",
    "An unreadable `bunny.jsonc` in a directory above: the path printed leads up to it.",
    {
      files: {
        "bunny.jsonc/inside": "",
        "app/dist/index.js": "export default {};\n",
      },
      cwd: "app",
    },
  ),
  spawned(
    "deploy/configured-typed-file-missing",
    "scripts deploy dist/absent.js",
    "A typed file that is not there, beside a configuration: the file was not named by `scripts.main`, and the error does not say it was.",
    { files: { ...BUILD, ...CONFIGURED } },
  ),
  spawned(
    "deploy/configured-typed-directory",
    "scripts deploy dist --output json",
    "A typed directory beside a configuration is refused when it is read, as without one: exit 2.",
    { files: { ...BUILD, ...CONFIGURED } },
  ),
  spawned(
    "deploy/number-as-file-with-id",
    `scripts deploy ${ALPHA} --id ${ALPHA}`,
    "A file argument that is a whole number beside an id: no hint, an id was given.",
  ),
  spawned(
    "deploy/configured-number-as-file",
    `scripts deploy ${GAMMA}`,
    "One positional is the file, also beside a configuration: it is not there, and the hint names `--id`.",
    { files: { ...BUILD, ...CONFIGURED } },
  ),
  spawned(
    "deploy/create-needs-force",
    "scripts deploy",
    "A `name` and no `id` is a script to create, and creating takes `--force`: without it nothing is created and nothing written.",
    { files: { ...BUILD, ...NAMED } },
  ),
  spawned(
    "deploy/create-needs-force-json",
    "scripts deploy --output json",
    "The same under JSON.",
    { files: { ...BUILD, ...NAMED } },
  ),
  spawned(
    "deploy/create-no-force-flag",
    "scripts deploy --no-force",
    "`--no-force` is the flag not given.",
    { files: { ...BUILD, ...NAMED } },
  ),
  spawned(
    "deploy/create-forced",
    "scripts deploy --force",
    "With `--force` the script is created with a pull zone, its id is written first in the section of `bunny.jsonc` (the file after the run shows it), and the code is deployed to it.",
    { files: { ...BUILD, ...NAMED } },
  ),
  spawned(
    "deploy/after-init",
    "scripts deploy dist/index.js --force",
    "In a project `init` made (seeded with the `bunny.jsonc` `init/defaults` records) and a file to deploy: `--force` creates the script from the section, named after the directory `init` was given, writes its id and zone, and deploys the file.",
    { files: { ...BUILD, "bunny.jsonc": INIT_DEFAULTS_CONFIG } },
  ),
  spawned(
    "deploy/create-forced-json",
    "scripts deploy --force --output json",
    "The document gains `Created`: the id, the name the API answered, the kind, the address and the file the id was written to. The lines about the creation are on stderr.",
    { files: { ...BUILD, ...NAMED } },
  ),
  spawned(
    "deploy/create-forced-short-flag",
    "scripts deploy -f dist/other.js",
    "`-f` is `--force`, and what follows it is still the file: a file that is not `scripts.main` is the one deployed.",
    {
      files: {
        ...BUILD,
        ...NAMED,
        "dist/other.js": "export default { fetch() { return 1; } };\n",
      },
    },
  ),
  spawned(
    "deploy/create-forced-middleware",
    "scripts deploy --force --output json",
    "`scripts.type` is the kind created.",
    { files: { ...BUILD, ...named('\n    "type": "middleware",') } },
  ),
  spawned(
    "deploy/create-forced-above",
    "scripts deploy --force",
    "From a directory below, the file above is the one the id is written to, named as it reads from there.",
    { files: { ...BUILD, ...NAMED, "src/deep/keep": "" }, cwd: "src/deep" },
  ),
  spawned(
    "deploy/create-forced-above-json",
    "scripts deploy --force --output json",
    "The same under JSON: `ConfigFile` is the path as it is printed.",
    { files: { ...BUILD, ...NAMED, "src/deep/keep": "" }, cwd: "src/deep" },
  ),
  spawned(
    "deploy/create-forced-skip-publish",
    "scripts deploy --force --skip-publish",
    "Created, recorded and uploaded, not published: no address is printed, as for any unpublished deploy.",
    { files: { ...BUILD, ...NAMED } },
  ),
  spawned(
    "deploy/create-forced-verbose",
    "scripts deploy --force --verbose --output json",
    "Under `--verbose` the requests of the creation are traced, and nothing of the key is.",
    { files: { ...BUILD, ...NAMED } },
  ),
  spawned(
    "deploy/create-forced-main-missing",
    "scripts deploy --force",
    "Order of checks: the file to deploy is asked for before anything is created.",
    { files: { ...NAMED } },
  ),
  spawned(
    "deploy/create-forced-logged-out",
    "scripts deploy --force",
    "Order of checks: the login, after the flag and before the creation.",
    { files: { ...BUILD, ...NAMED }, auth: "none" },
  ),
  spawned(
    "deploy/create-needs-force-logged-out",
    "scripts deploy",
    "Order of checks: the flag is asked for before the login.",
    { files: { ...BUILD, ...NAMED }, auth: "none" },
  ),
  spawned(
    "deploy/create-forced-comment-in-the-way",
    "scripts deploy --force",
    "A comment that opens on the section's line and closes below it leaves no place the id can be put: refused before anything is created.",
    {
      files: {
        ...BUILD,
        "bunny.jsonc":
          '{\n  "version": "2026-05-11",\n  "scripts": { /* opens\n  closes */\n    "name": "my-script",\n    "main": "dist/index.js"\n  }\n}\n',
      },
    },
  ),
  spawned(
    "deploy/create-forced-answered-500",
    "scripts deploy --force",
    "The API answers the creation with a 500: whether a script exists is not known, and a warning says so before the failure. Nothing is written.",
    {
      files: { ...BUILD, ...NAMED },
      api: creation({ status: 500, body: { Message: "Internal error" } }),
    },
  ),
  spawned(
    "deploy/create-forced-answered-500-json",
    "scripts deploy --force --output json",
    "The same under JSON: the warning is on stderr, the error document is the API's failure.",
    {
      files: { ...BUILD, ...NAMED },
      api: creation({ status: 500, body: { Message: "Internal error" } }),
    },
  ),
  spawned(
    "deploy/create-forced-answered-400",
    "scripts deploy --force",
    "The API refuses the creation: nothing was created, and no warning says otherwise.",
    {
      files: { ...BUILD, ...NAMED },
      api: creation({
        status: 400,
        body: { ErrorKey: "script.invalid", Field: "Name", Message: "No" },
      }),
    },
  ),
  spawned(
    "deploy/create-forced-unread",
    "scripts deploy --force",
    "The API answers the creation with success in a form that cannot be read: the script may exist, and the words are `deploy`'s own.",
    {
      files: { ...BUILD, ...NAMED },
      api: creation({ status: 201, body: {} }),
    },
  ),
  spawned(
    "deploy/create-forced-unread-json",
    "scripts deploy --force --output json",
    "The same under JSON: the document says the script may exist and where its id goes.",
    {
      files: { ...BUILD, ...NAMED },
      api: creation({ status: 201, body: {} }),
    },
  ),
  spawned(
    "deploy/create-forced-unread-verbose",
    "scripts deploy --force --verbose",
    "The same under `--verbose`.",
    {
      files: { ...BUILD, ...NAMED },
      api: creation({ status: 201, body: {} }),
    },
  ),
  spawned(
    "deploy/create-forced-upload-refused",
    "scripts deploy --force",
    "The upload fails after the creation: the id is in the file by then (the file after the run shows it), so the next deploy goes to the same script.",
    {
      files: { ...BUILD, ...NAMED },
      api: fault({
        method: "POST",
        path: /\/code$/,
        status: 500,
        body: { Message: "Internal error" },
      }),
    },
  ),
  spawned(
    "deploy/create-forced-comment-after-last-key",
    "scripts deploy --force",
    "A comment follows the section's last key, with no comma after the key: the file can take `scripts.id` and cannot take `pullZones`. The script is created all the same, its id is written (the file after the run shows it, with no `pullZones` key), a warning gives the linked zone's id to add by hand, and the code is deployed: exit 0.",
    {
      files: {
        ...BUILD,
        "bunny.jsonc": config(
          '{\n    "name": "my-script",\n    "main": "dist/index.js" // the built file\n  }',
        ),
      },
    },
  ),
  spawned(
    "deploy/name-and-id-forced",
    "scripts deploy --force --output json",
    "A `name` beside an `id`: the id is the script, nothing is created, and `--force` changes nothing.",
    {
      files: {
        ...BUILD,
        "bunny.jsonc": config(
          `{ "id": ${IDS.alpha}, "name": "my-script", "type": "middleware", "main": "dist/index.js" }`,
        ),
      },
    },
  ),
  spawned(
    "deploy/name-with-id-flag",
    `scripts deploy --id ${GAMMA} --force --output json`,
    "An id typed beside a `name`: the argument is the script, nothing is created and nothing written.",
    { files: { ...BUILD, ...NAMED } },
  ),
  spawned(
    "deploy/force-in-link-mode",
    "scripts deploy dist/index.js --force --output json",
    "`--force` in a project with no configuration changes nothing.",
    { files: { ...BUILD, ...LINKED_ALPHA } },
  ),
  spawned(
    "deploy/type-invalid",
    "scripts deploy --force",
    "A `type` that is neither kind is an issue of the configuration.",
    { files: { ...BUILD, ...named('\n    "type": "dns",') } },
  ),
  spawned(
    "deploy/name-empty",
    "scripts deploy --force",
    "An empty `name` is an issue of the configuration.",
    {
      files: {
        ...BUILD,
        "bunny.jsonc": config('{ "name": "", "main": "dist/index.js" }'),
      },
    },
  ),
  spawned(
    "deploy/name-and-type-invalid-beside-id",
    "scripts deploy --force",
    "`name` and `type` are checked beside an `id` too, though they are not used there: two issues, and nothing is deployed.",
    {
      files: {
        ...BUILD,
        "bunny.jsonc": config(
          `{ "id": ${IDS.alpha}, "name": "", "type": "dns", "main": "dist/index.js" }`,
        ),
      },
    },
  ),
  spawned(
    "deploy/name-invisible",
    "scripts deploy --force --output json",
    "A `name` with a character that is not shown is an issue, the character written as its code point.",
    {
      files: {
        ...BUILD,
        "bunny.jsonc": config(
          '{ "name": "my\\u202escript", "main": "dist/index.js" }',
        ),
      },
    },
  ),
];

export const deployScenarios = scenarios.map((scenario) =>
  MOVED_BY_CONFIGURATION.has(scenario.id)
    ? { ...scenario, declared: [...(scenario.declared ?? []), "D30"] }
    : scenario,
);
