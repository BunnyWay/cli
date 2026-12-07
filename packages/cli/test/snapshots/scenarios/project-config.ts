import { IDS } from "@bunny.net/scripting/testing";
import type { ProjectFile } from "../harness/sandbox.ts";
import type { Scenario } from "../harness/scenario.ts";
import {
  ALPHA,
  atTerminal,
  BETA,
  GAMMA,
  linkedTo,
  MISSING,
  PICK_ALPHA,
  spawned,
} from "./helpers.ts";

/**
 * The family's commands in a project whose `bunny.jsonc` has a `scripts`
 * section: which script each means, what is written, and what is left
 * alone. One table per group of commands, built from the same rows, so
 * that a row missing for a group is seen.
 */

type Files = Record<string, string | ProjectFile>;

const VERSION = '"version": "2026-05-11"';
/** A `bunny.jsonc` whose `scripts` section is `scripts`, as JSON text. */
const config = (scripts: string): string =>
  `{\n  ${VERSION},\n  "scripts": ${scripts}\n}\n`;
const withId = (id: number | string): Files => ({
  "bunny.jsonc": config(
    `{\n    "id": ${id},\n    "main": "dist/index.js"\n  }`,
  ),
});
/** A section that names no script. */
const NO_ID: Files = {
  "bunny.jsonc": config('{\n    "main": "dist/index.js"\n  }'),
};
/** A section the id cannot be put in: a comment opens on its line and closes below. */
const NO_PLACE: Files = {
  "bunny.jsonc": `{\n  ${VERSION},\n  "scripts": { /* opens\n  closes */\n    "main": "dist/index.js"\n  }\n}\n`,
};
/** A section whose id cannot be taken out: a comment sits between the value and its comma. */
const idHeld = (id: number | string): Files => ({
  "bunny.jsonc": config(
    `{\n    "id": ${id} /* kept */,\n    "main": "dist/index.js"\n  }`,
  ),
});
/** A file with no `scripts` section: not a configured project. */
const NO_SECTION: Files = { "bunny.jsonc": `{\n  ${VERSION}\n}\n` };
const BROKEN: Files = { "bunny.jsonc": '{\n  "scripts": \n' };
const NAMED: Files = {
  "bunny.jsonc": config(
    '{\n    "name": "my-script",\n    "main": "dist/index.js"\n  }',
  ),
};
const BUILD: Files = { "dist/index.js": "export default { fetch() {} };\n" };

const NAMES: Record<string, string> = {
  [ALPHA]: "alpha-standalone",
  [BETA]: "beta-middleware",
  [GAMMA]: "gamma-bare",
  [String(IDS.delta)]: "delta-dns",
};
const link = (id: string): Files =>
  linkedTo(Number(id), NAMES[id] ?? "a-script");
/** The same files, under a directory. */
const under = (directory: string, files: Files): Files =>
  Object.fromEntries(
    Object.entries(files).map(([path, file]) => [`${directory}/${path}`, file]),
  );
const BELOW = "packages/b";

interface Group {
  /** The scenario ids' prefix. */
  readonly prefix: string;
  /** The command with no id. */
  readonly bare: string;
  /** The command with an id. */
  readonly typed: (id: string) => string;
  /** The script the configuration names, the one the link names, and one typed, all different. */
  readonly configured: string;
  readonly linked: string;
  readonly other: string;
}

const DELTA = String(IDS.delta);
const GROUPS: ReadonlyArray<Group> = [
  {
    prefix: "show",
    bare: "scripts show",
    typed: (id) => `scripts show ${id}`,
    configured: ALPHA,
    linked: GAMMA,
    other: BETA,
  },
  {
    prefix: "env-set",
    bare: "scripts env set new_name hello",
    typed: (id) => `scripts env set new_name hello --id ${id}`,
    configured: ALPHA,
    linked: GAMMA,
    other: BETA,
  },
  {
    prefix: "deployments-list",
    bare: "scripts deployments list",
    typed: (id) => `scripts deployments list ${id}`,
    configured: ALPHA,
    linked: GAMMA,
    other: BETA,
  },
  {
    prefix: "domains-list",
    bare: "scripts domains list",
    typed: (id) => `scripts domains list ${id}`,
    configured: ALPHA,
    linked: GAMMA,
    other: BETA,
  },
  {
    prefix: "delete",
    bare: "scripts delete --force",
    typed: (id) => `scripts delete ${id} --force`,
    configured: GAMMA,
    linked: DELTA,
    other: ALPHA,
  },
];

/** The rows every group has. */
const shared = (group: Group): Scenario[] => {
  const { prefix, bare, typed, configured, linked, other } = group;
  return [
    spawned(
      `${prefix}/config-no-section-linked`,
      bare,
      "A `bunny.jsonc` with no `scripts` section is not a configured project: the link is used and the file is untouched.",
      { files: { ...NO_SECTION, ...link(linked) } },
    ),
    spawned(
      `${prefix}/config-id-typed`,
      typed(other),
      "An id typed wins over the section and the link: nothing is written, and the link is left.",
      { files: { ...withId(configured), ...link(linked) } },
    ),
    spawned(
      `${prefix}/config`,
      bare,
      "With no id typed the script is the section's `id`. The link beside the file names another script and is not looked at.",
      { files: { ...withId(configured), ...link(linked) } },
    ),
    spawned(
      `${prefix}/config-json`,
      `${bare} --output json`,
      "The same under JSON.",
      { files: { ...withId(configured), ...link(linked) } },
    ),
    spawned(
      `${prefix}/config-merged`,
      bare,
      "A section with no id and a link beside the file: the link's script is used, its id is written into the section, the link file is removed, and one line says both. `delete` alone writes nothing and removes the link once the script is gone.",
      { files: { ...NO_ID, ...link(linked) } },
    ),
    spawned(
      `${prefix}/config-not-placed`,
      bare,
      "The same where the id cannot be put in the section: the link's script is used, both files are left, and a warning says what to add by hand.",
      { files: { ...NO_PLACE, ...link(linked) } },
    ),
    spawned(
      `${prefix}/config-link-is-a-directory`,
      bare,
      "A directory where the link file should be, beside a section with no id: the command stops, since whether a link names a script is not known.",
      { files: { ...NO_ID, ".bunny/script.json/keep": "" } },
    ),
    spawned(
      `${prefix}/config-link-is-a-symlink`,
      bare,
      "A symbolic link where the link file should be, leading to a file that names a script: refused as a link; what it leads to is neither read nor removed.",
      {
        files: {
          ...NO_ID,
          "elsewhere.json": `${JSON.stringify({ id: Number(linked) })}\n`,
        },
        links: { ".bunny/script.json": "../elsewhere.json" },
      },
    ),
    spawned(
      `${prefix}/config-link-names-no-script`,
      `${bare} --output json`,
      "A link file with the kind alone names no script: it is no link, and it is left.",
      {
        files: {
          ...NO_ID,
          ".bunny/script.json": '{\n  "scriptType": 1\n}\n',
        },
      },
    ),
    spawned(
      `${prefix}/config-no-id-json`,
      `${bare} --output json`,
      "A section with no id, no link, no id typed, under JSON: the file names no script, and the hint says how this command takes an id.",
      { files: NO_ID },
    ),
    spawned(
      `${prefix}/config-named-no-id`,
      bare,
      "A section with a `name` and no id, no link, no id typed: where the command does not open the picker, the file names no script and the sentence says it has a `scripts.name`, with this command's hint. Recorded after the change only.",
      { files: NAMED },
    ),
    spawned(
      `${prefix}/config-named-no-id-json`,
      `${bare} --output json`,
      "The same under JSON, where nothing is picked. Recorded after the change only.",
      { files: NAMED },
    ),
    spawned(
      `${prefix}/config-broken`,
      bare,
      "A `bunny.jsonc` that cannot be read as one, with no id typed: the command fails on the file, since whether it names a script cannot be known.",
      { files: BROKEN },
    ),
    spawned(
      `${prefix}/config-broken-id-typed`,
      typed(other),
      "A `bunny.jsonc` that cannot be read as one, with an id typed: the file is passed over and the command acts on that script, as it did before the family read the file.",
      { files: BROKEN },
    ),
    spawned(
      `${prefix}/config-broken-logged-out`,
      typed(other),
      "The same, logged out: the login is what fails.",
      { files: BROKEN, auth: "none" },
    ),
    spawned(
      `${prefix}/config-not-found`,
      bare,
      "The section names a script that does not exist: the failure says which file names it.",
      { files: withId(MISSING) },
    ),
    spawned(
      `${prefix}/config-not-found-json`,
      `${bare} --output json`,
      "The same under JSON, with the `field` of the API's error body.",
      { files: withId(MISSING) },
    ),
    spawned(
      `${prefix}/config-above`,
      bare,
      "Run from a directory below the configured file, which has a link of its own: the file above chooses the script.",
      {
        files: {
          ...withId(configured),
          ...under(BELOW, link(linked)),
        },
        cwd: BELOW,
      },
    ),
    spawned(
      `${prefix}/config-above-id-typed`,
      typed(other),
      "The same with an id typed.",
      {
        files: {
          ...withId(configured),
          ...under(BELOW, link(linked)),
        },
        cwd: BELOW,
      },
    ),
    spawned(
      `${prefix}/config-above-no-id-json`,
      `${bare} --output json`,
      "The file above names no script and the nearer link does: the nearer link is not the one beside the file, so no script is named, nothing is sent, and neither file is touched.",
      {
        files: { ...NO_ID, ...under(BELOW, link(linked)) },
        cwd: BELOW,
      },
    ),
    spawned(
      `${prefix}/config-merged-from-below`,
      bare,
      "Run from below a file with no id and a link beside it: `Using` names the file with no script, then the merge; both paths read from the working directory.",
      { files: { ...NO_ID, ...link(linked) }, cwd: BELOW },
    ),
    spawned(
      `${prefix}/config-merged-logged-out`,
      bare,
      "A section with no id and a link beside it, logged out: the login fails, and neither file is written. (`deploy` alone merges before its login.)",
      { files: { ...NO_ID, ...link(linked) }, auth: "none" },
    ),
  ];
};

const PICKED = "scripts show";
const pickerScenarios: Scenario[] = [
  spawned(
    "show/config-is-a-directory",
    "scripts show",
    "A directory named `bunny.jsonc`, with no id typed: it is there and cannot be read, which fails the command with the system's code.",
    { files: { "bunny.jsonc/inside": "" } },
  ),
  spawned(
    "show/config-is-a-directory-id-typed",
    `scripts show ${ALPHA}`,
    "The same with an id typed: the file is passed over.",
    { files: { "bunny.jsonc/inside": "" } },
  ),
  spawned(
    "show/config-no-id-no-terminal",
    "scripts show",
    "A section with no id and no link, in text mode with no terminal: the picker cannot be answered, as in a project with no section.",
    { files: NO_ID },
  ),
  spawned(
    "show/config-empty-section-json",
    "scripts show --output json",
    "An empty `scripts` section is still a configured project.",
    { files: { "bunny.jsonc": config("{}") } },
  ),
  atTerminal(
    "show/config-picker-write-accepted",
    PICKED,
    [PICK_ALPHA, true],
    "A section with no id and no link at a terminal: the picker, the output, then the offer to write `scripts.id`, accepted: the id is in the file and no link is written.",
    { files: NO_ID },
  ),
  atTerminal(
    "show/config-picker-write-declined",
    PICKED,
    [PICK_ALPHA, false],
    "The offer declined: nothing is written.",
    { files: NO_ID },
  ),
  atTerminal(
    "show/config-picker-link-flag",
    `${PICKED} --link`,
    [PICK_ALPHA],
    "`--link` answers the offer in advance.",
    { files: NO_ID },
  ),
  atTerminal(
    "show/config-picker-no-link-flag",
    `${PICKED} --no-link`,
    [PICK_ALPHA],
    "`--no-link` skips the offer.",
    { files: NO_ID },
  ),
  atTerminal(
    "show/config-picker-not-placed",
    `${PICKED} --link`,
    [PICK_ALPHA],
    "The offer accepted where the id cannot be put in the section: a warning, exit 0.",
    { files: NO_PLACE },
  ),
];

const deleteScenarios: Scenario[] = [
  spawned(
    "delete/config-id-held",
    "scripts delete --force",
    "The script is deleted and its id cannot be taken out of the section: a warning, exit 0.",
    { files: idHeld(GAMMA) },
  ),
  spawned(
    "delete/config-id-held-json",
    "scripts delete --force --output json",
    "The same under JSON.",
    { files: idHeld(GAMMA) },
  ),
  spawned(
    "delete/config-typed-id-is-the-section-s",
    `scripts delete ${GAMMA} --force`,
    "The id typed is the one the section names: it is taken out of the file all the same.",
    { files: withId(GAMMA) },
  ),
  spawned(
    "delete/config-typed-id-is-the-link-s",
    `scripts delete ${GAMMA} --force`,
    "A section with no id, a link beside it, and the link's id typed: the link is removed, so that no later command merges a script that is gone.",
    { files: { ...NO_ID, ...link(GAMMA) } },
  ),
  spawned(
    "delete/config-both-name-it",
    "scripts delete --force",
    "The section and the link beside it both name the script deleted: both forget it.",
    { files: { ...withId(GAMMA), ...link(GAMMA) } },
  ),
  spawned(
    "delete/config-only-key",
    "scripts delete --force --output json",
    "The id is the section's only key: the section stays, empty.",
    { files: { "bunny.jsonc": config(`{ "id": ${GAMMA} }`) } },
  ),
  spawned(
    "delete/config-above-json",
    "scripts delete --force --output json",
    "Run from below a file that names the script, under JSON: the `Using` line on stderr is the one notice of which file chose what is deleted.",
    { files: withId(GAMMA), cwd: BELOW },
  ),
  spawned(
    "delete/config-merged-json",
    "scripts delete --force --output json",
    "A section with no id and a link beside it, under JSON: nothing is said on stderr about the files, and the document says the link is gone. The file did not name the script, so the document says nothing of it.",
    { files: { ...NO_ID, ...link(GAMMA) } },
  ),
  spawned(
    "delete/config-both-name-it-json",
    "scripts delete --force --output json",
    "The section and the link both name the script, under JSON: the document has both pairs of keys.",
    { files: { ...withId(GAMMA), ...link(GAMMA) } },
  ),
  spawned(
    "delete/config-link-is-a-directory-id-typed-json",
    `scripts delete ${GAMMA} --force --output json`,
    "An id typed, and a directory where the link file should be: the script is deleted, and the document says there is a link file that was not removed.",
    { files: { ...NO_ID, ".bunny/script.json/keep": "" } },
  ),
];

const LINK = `scripts link --id ${ALPHA}`;
/** A `bunny.jsonc` that holds an app and no `scripts` section, with a comment of its own. */
const APPS_ONLY: Files = {
  "bunny.jsonc":
    '{\n  // the app this directory deploys\n  "version": "2026-05-11",\n  "app": {\n    "name": "shop",\n    "containers": {}\n  }\n}\n',
};
const linkScenarios: Scenario[] = [
  spawned(
    "link/config",
    LINK,
    "`link` beside a section that names another script: refused before the login, nothing fetched or written, the hint says to change `scripts.id` by hand.",
    { files: withId(GAMMA) },
  ),
  spawned("link/config-json", `${LINK} --output json`, "The same under JSON.", {
    files: withId(GAMMA),
  }),
  spawned(
    "link/config-section-without-id",
    LINK,
    "A section that names no script: the script's id, name and type are written into it. Until 2026-12-07 `link` refused there.",
    { files: NO_ID },
  ),
  spawned(
    "link/config-no-id",
    "scripts link --output json",
    "The same with no id typed, under JSON: nobody picks, so the id is required.",
    { files: NO_ID },
  ),
  spawned(
    "link/config-logged-out",
    LINK,
    "A section that names another script, logged out: the refusal comes before the login.",
    {
      files: withId(GAMMA),
      auth: "none",
    },
  ),
  spawned(
    "link/config-broken-no-id",
    "scripts link --output json",
    "`link` with no id beside a `bunny.jsonc` that cannot be read as one: refused before the login, with the issues and a hint.",
    { files: BROKEN },
  ),
  spawned(
    "link/config-broken",
    LINK,
    "`link --id` beside a `bunny.jsonc` that cannot be read as one: refused before the login, with or without an id. Until 2026-12-07 the file was passed over and the directory linked.",
    { files: BROKEN },
  ),
  spawned(
    "link/config-no-section",
    LINK,
    "A `bunny.jsonc` with no `scripts` section: the section is added, and the rest of the file is as it was.",
    { files: NO_SECTION },
  ),
  // Each scenario below was recorded first on the command that wrote the link file, on `259a4f5a`, and its description says what it showed then.
  spawned(
    "link/config-same-id",
    LINK,
    "A section that names the script typed: nothing is written, and one line says the file names it already. Recorded on the old command first, which refused it as a configured project.",
    { files: withId(ALPHA) },
  ),
  spawned(
    "link/config-same-id-json",
    `${LINK} --output json`,
    "The same under JSON: the document, and the line on stderr. Recorded on the old command first, which refused it.",
    { files: withId(ALPHA) },
  ),
  spawned(
    "link/config-same-id-link-here",
    LINK,
    "The same with a link file here: the file is as it was, the link file is removed, and the line says so. Recorded on the old command first, which refused it.",
    { files: { ...withId(ALPHA), ...link(ALPHA) } },
  ),
  spawned(
    "link/config-id-no-id-typed",
    "scripts link",
    "A section that names a script and no id typed: refused before the login and before the listing, no request.",
    { files: withId(GAMMA) },
  ),
  spawned(
    "link/config-named",
    LINK,
    "A section with a name and no id: the id and the type are written, the name is kept, and a warning says it is not the script's. Recorded on the old command first, which refused it as a configured project.",
    { files: NAMED },
  ),
  spawned(
    "link/config-named-json",
    `${LINK} --output json`,
    "The same under JSON: the document, and the lines on stderr. Recorded on the old command first, which refused it.",
    { files: NAMED },
  ),
  spawned(
    "link/config-apps-only",
    LINK,
    "A `bunny.jsonc` with an `app` block, a comment and no `scripts` section: the section is appended, and every byte that was there is as it was. Recorded on the old command first, which wrote the link file beside it.",
    { files: APPS_ONLY },
  ),
  spawned(
    "link/config-no-id-link-here-other",
    LINK,
    "A section with no id and a link file here naming another script: the section is filled with the script typed, and the link file is removed. Recorded on the old command first, which refused it as a configured project.",
    { files: { ...NO_ID, ...link(GAMMA) } },
  ),
  spawned(
    "link/config-above",
    LINK,
    "A `bunny.jsonc` above with a section naming another script, none here: a `bunny.jsonc` is made here, the file above is as it was, and a warning says it is not used here. Recorded on the old command first, which refused it as a configured project.",
    { files: withId(GAMMA), cwd: "app" },
  ),
  spawned(
    "link/config-above-no-section",
    LINK,
    "A `bunny.jsonc` above with no section, none here: the same. Recorded on the old command first, which wrote the link file here.",
    { files: NO_SECTION, cwd: "app" },
  ),
  spawned(
    "link/config-above-same-id",
    LINK,
    "A `bunny.jsonc` above whose section names the script typed, none here: a file is made here all the same, with the warning. Recorded on the old command first, which refused it as a configured project.",
    { files: withId(ALPHA), cwd: "app" },
  ),
  spawned(
    "link/config-above-broken",
    LINK,
    "A `bunny.jsonc` above that does not parse, none here: a file is made here, and the warning names `../bunny.jsonc`. Recorded on the old command first, which passed over the file with `--id` and wrote the link file here.",
    { files: BROKEN, cwd: "app" },
  ),
  spawned(
    "link/config-above-unreadable",
    LINK,
    "A `bunny.jsonc` above that is a directory, none here: the same, and the directory above is as it was. Recorded on the old command first, which passed over it with `--id`.",
    { files: { "bunny.jsonc/inside": "" }, cwd: "app" },
  ),
  spawned(
    "link/config-above-dangling",
    LINK,
    "A `bunny.jsonc` above that is a symbolic link leading nowhere, none here: the same. Recorded on the old command first, which passed over it with `--id`.",
    { links: { "bunny.jsonc": "nowhere" }, cwd: "app" },
  ),
  spawned(
    "link/config-symlink-out",
    LINK,
    "A `bunny.jsonc` that is a symbolic link to a file outside the project: the file it points at gains the section, and the name here is still a link. Recorded on the old command first, which wrote the link file beside it.",
    {
      files: {
        "../outside/bunny.jsonc":
          '{\n  "version": "2026-05-11",\n  "app": {\n    "name": "shop",\n    "containers": {}\n  }\n}\n',
      },
      links: { "bunny.jsonc": "{SANDBOX}/outside/bunny.jsonc" },
      outside: true,
    },
  ),
];

const DEPLOY = "scripts deploy";
const deployScenarios: Scenario[] = [
  spawned(
    "deploy/configured-link-merged",
    DEPLOY,
    "A section with no id and a link beside the file: the id is written, the link removed, and the code goes to that script.",
    { files: { ...BUILD, ...NO_ID, ...link(ALPHA) } },
  ),
  spawned(
    "deploy/config-named-no-id",
    DEPLOY,
    "A section with a `name`, no id and no link, without `--force`: `deploy` keeps its own sentence, which says to pass `--force` to have the script created. Recorded after the change only.",
    { files: { ...BUILD, ...NAMED } },
  ),
  spawned(
    "deploy/configured-link-merged-json",
    `${DEPLOY} --output json`,
    "The same under JSON.",
    { files: { ...BUILD, ...NO_ID, ...link(ALPHA) } },
  ),
  spawned(
    "deploy/named-link-merged",
    DEPLOY,
    "A section with a `name`, no id, and a link beside the file, without `--force`: the linked script is deployed to and nothing is created.",
    { files: { ...BUILD, ...NAMED, ...link(ALPHA) } },
  ),
  spawned(
    "deploy/configured-link-merged-from-below",
    DEPLOY,
    "The same run from a directory below the file.",
    { files: { ...BUILD, ...NO_ID, ...link(ALPHA) }, cwd: BELOW },
  ),
  spawned(
    "deploy/configured-link-merged-file-missing",
    DEPLOY,
    "A section with no id, a link beside it, and a `main` that is not there: the deploy fails on the file after the merge was written.",
    { files: { ...NO_ID, ...link(ALPHA) } },
  ),
  spawned(
    "deploy/configured-link-merged-logged-out",
    DEPLOY,
    "The same deploy with its file, logged out: the merge is written, then the login fails.",
    { files: { ...BUILD, ...NO_ID, ...link(ALPHA) }, auth: "none" },
  ),
  spawned(
    "deploy/configured-link-not-placed",
    DEPLOY,
    "A link beside a section the id cannot be put in: deployed to the link's script, with the warning.",
    { files: { ...BUILD, ...NO_PLACE, ...link(ALPHA) } },
  ),
  spawned(
    "deploy/named-link-is-a-directory-forced",
    `${DEPLOY} --force`,
    "A `name`, no id, `--force`, and a directory where the link file should be: nothing is created past a link that could not be read.",
    { files: { ...BUILD, ...NAMED, ".bunny/script.json/keep": "" } },
  ),
  spawned(
    "deploy/named-link-kind-alone-forced",
    `${DEPLOY} --force`,
    "A `name`, no id, `--force`, and a link file with the kind alone: it names no script, so the script is created, and the link file is left.",
    {
      files: {
        ...BUILD,
        ...NAMED,
        ".bunny/script.json": '{\n  "scriptType": 1\n}\n',
      },
    },
  ),
  spawned(
    "deploy/named-link-not-json-forced",
    `${DEPLOY} --force`,
    "The same with a link file that is not JSON.",
    { files: { ...BUILD, ...NAMED, ".bunny/script.json": "not json\n" } },
  ),
  spawned(
    "deploy/named-link-below-forced",
    `${DEPLOY} dist/index.js --force`,
    "A `name`, no id, `--force` and a file typed, run from a directory below that has a link of its own: that link is not beside the file.",
    {
      files: {
        ...under(BELOW, BUILD),
        "bunny.jsonc": config('{\n    "name": "my-script"\n  }'),
        ...under(BELOW, link(ALPHA)),
      },
      cwd: BELOW,
    },
  ),
  spawned(
    "deploy/configured-not-found",
    DEPLOY,
    "The section names a script that does not exist: the failure says which file names it.",
    { files: { ...BUILD, ...withId(MISSING) } },
  ),
  spawned(
    "deploy/configured-not-found-json",
    `${DEPLOY} --output json`,
    "The same under JSON.",
    { files: { ...BUILD, ...withId(MISSING) } },
  ),
  spawned(
    "deploy/configured-no-id-from-below",
    DEPLOY,
    "A section with no id, no name and no link, run from a directory below: the failure names the file, and no `Using` line comes before it.",
    { files: { ...BUILD, ...NO_ID }, cwd: BELOW },
  ),
];

/** The two other commands that take the id as `--id`: the hint of a project that names no script says so. */
const flagScenarios: Scenario[] = [
  spawned(
    "env-push/config-no-id-json",
    "scripts env push --all --output json",
    "A section with no id, no link and no `--id`, under JSON: the hint says `--id`.",
    { files: { ...NO_ID, ".env": "A=b\n" } },
  ),
  spawned(
    "env-remove/config-no-id-json",
    "scripts env remove GREETING --force --output json",
    "The same for `env remove`.",
    { files: NO_ID },
  ),
  spawned(
    "env-push/config-named-no-id-json",
    "scripts env push --all --output json",
    "A section with a `name` and no id, no link and no `--id`, under JSON: the sentence says it has a `scripts.name`, and the hint offers `bunny scripts create`, then `--id`. Recorded after the change only.",
    { files: { ...NAMED, ".env": "A=b\n" } },
  ),
  spawned(
    "env-remove/config-named-no-id-json",
    "scripts env remove GREETING --force --output json",
    "The same for `env remove`. Recorded after the change only.",
    { files: NAMED },
  ),
];

export const projectConfigScenarios: Scenario[] = [
  ...GROUPS.flatMap(shared),
  ...pickerScenarios,
  ...deleteScenarios,
  ...linkScenarios,
  ...deployScenarios,
  ...flagScenarios,
];
