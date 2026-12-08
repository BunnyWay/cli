import { type FakeApi, IDS } from "@bunny.net/scripting/testing";
import { CANCEL } from "../harness/scenario.ts";
import {
  ALPHA,
  atTerminal,
  DELTA,
  LINKED_GAMMA,
  MISSING,
  PICK_ALPHA,
  spawned,
} from "./helpers.ts";

const VERSION = '"version": "2026-05-11"';
/** A `bunny.jsonc` whose `scripts` section is `scripts`, as JSON text. */
const config = (scripts: string): string =>
  `{\n  ${VERSION},\n  "scripts": ${scripts}\n}\n`;
/** The link file of a script in `.bunny`, as a `link` before this one wrote it, at `path`. */
const linkFileAt = (path: string, id: number, name: string) => ({
  [path]: {
    content: `${JSON.stringify({ id, name, scriptType: 1 }, null, 2)}\n`,
    mode: 0o600,
  },
});

/** The account holding the DNS script alone: every other script is taken out of the fake. */
const onlyDnsScripts = (fake: FakeApi) => {
  for (const id of [...fake.state.scripts.keys()]) {
    if (id !== IDS.delta) fake.state.scripts.delete(id);
  }
};

export const linkScenarios = [
  spawned(
    "link/by-id",
    `scripts link --id ${ALPHA}`,
    "No `bunny.jsonc` here: one is made with `$schema`, `version` and the script's id, name and type, and no link file is written. Until 2026-12-07 `.bunny/script.json` was written, with mode 600.",
  ),
  spawned(
    "link/by-id-json",
    `scripts link --id ${ALPHA} --output json`,
    "The document is printed on several lines (D3), and the line naming the file written is on stderr. Before the move it was compact; the parsed document is unchanged.",
  ),
  spawned(
    "link/replaces-existing",
    `scripts link --id ${ALPHA}`,
    "A link file here naming another script: `bunny.jsonc` is made, and the link file is removed, with no question.",
    { files: LINKED_GAMMA },
  ),
  spawned(
    "link/from-subdirectory",
    `scripts link --id ${ALPHA}`,
    "From a subdirectory of a linked project a `bunny.jsonc` is made in the subdirectory, and the link file above is left as it was. Until 2026-12-07 the link above was rewritten.",
    { files: LINKED_GAMMA, cwd: "src" },
  ),
  spawned(
    "link/not-found-json",
    `scripts link --id ${MISSING} --output json`,
    "A missing script: `status: 404` and the `field` of the API's error body, nothing written.",
    { declared: ["D20"] },
  ),
  spawned(
    "link/logged-out",
    `scripts link --id ${ALPHA}`,
    "Login is checked first: no request, nothing written.",
    { auth: "none" },
  ),
  spawned(
    "link/no-id-no-terminal",
    "scripts link",
    "No id and no terminal: the list is read, the picker is refused, exit 1.",
  ),
  spawned(
    "link/no-id-no-terminal-json",
    "scripts link --output json",
    "The same under JSON: a blank line on stdout precedes the error document.",
    { declared: ["D4"] },
  ),
  spawned(
    "link/no-scripts",
    "scripts link",
    "An account without scripts: an error, exit 1.",
    { api: (fake) => fake.state.scripts.clear() },
  ),
  atTerminal(
    "link/picker",
    "scripts link",
    [PICK_ALPHA],
    "The picker: the chosen script is recorded in a new `bunny.jsonc`.",
  ),
  atTerminal(
    "link/picker-cancelled",
    "scripts link",
    [CANCEL],
    "A cancelled pick is an error, exit 1, nothing written.",
  ),
  atTerminal(
    "link/picker-under-json",
    "scripts link --output json",
    [],
    "Under JSON nobody picks, even at a terminal: an error with a hint naming --id, before any request (D4). Before the move the picker opened.",
    { declared: ["D4"] },
  ),
  spawned(
    "link/through-symlink",
    `scripts link --id ${ALPHA}`,
    "`.bunny` as a link out of the project, a script.json behind it: bunny.jsonc is written here, and nothing under `.bunny` is read or removed (D13). Recorded on the old command first, which refused the link file, exit 1.",
    {
      links: { ".bunny": "{SANDBOX}/outside" },
      outside: true,
      files: linkFileAt("../outside/script.json", IDS.gamma, "gamma-bare"),
      declared: ["D13"],
    },
  ),
  spawned(
    "link/through-inside-symlink",
    `scripts link --id ${ALPHA}`,
    "A `.bunny` link that stays inside the project, a script.json behind it naming another script: `bunny.jsonc` is written here, and nothing under `.bunny` is read or removed. Recorded on the old command first, which wrote the link file through it.",
    {
      links: { ".bunny": "state" },
      files: linkFileAt("state/script.json", IDS.gamma, "gamma-bare"),
    },
  ),
  spawned(
    "link/existing-loose-mode",
    `scripts link --id ${ALPHA}`,
    "A link file that names no script, mode 644: removed once bunny.jsonc is written.",
    {
      files: {
        ".bunny/script.json": { content: "{}\n", mode: 0o644 },
      },
    },
  ),
  // Each scenario below was recorded first on the command that wrote the link file, on `259a4f5a`, and its description says what it showed then.
  spawned(
    "link/dns-script-json",
    `scripts link --id ${DELTA} --output json`,
    "A DNS script given by id, under JSON: the error document, and nothing written. Recorded on the old command first, which linked it with its numeric type.",
  ),
  spawned(
    "link/dns-script-link-here",
    `scripts link --id ${DELTA}`,
    "A DNS script given by id beside a link file naming another script: refused after it is read, the link file is as it was, and no `bunny.jsonc` is made. Recorded on the old command first, which replaced the link file.",
    { files: LINKED_GAMMA },
  ),
  atTerminal(
    "link/only-dns-scripts",
    "scripts link",
    [],
    "An account that holds only a DNS script: the listing reads none, and the command fails as for an empty account, exit 1, nothing written. Recorded on the old command first, which said the same: the listing never asked for DNS scripts.",
    { api: onlyDnsScripts },
  ),
  spawned(
    "link/link-here-type-only",
    `scripts link --id ${ALPHA}`,
    "A link file here that names only a type: `bunny.jsonc` is made, and the link file is removed. Recorded on the old command first, which replaced it.",
    {
      files: {
        ".bunny/script.json": { content: '{"scriptType":1}\n', mode: 0o600 },
      },
    },
  ),
  spawned(
    "link/link-here-is-a-directory",
    `scripts link --id ${ALPHA}`,
    "`.bunny/script.json` is a directory: `bunny.jsonc` is made, and a warning says the link could not be removed, exit 0. Recorded on the old command first, which failed to write the link, exit 1.",
    { files: { ".bunny/script.json/keep": "" } },
  ),
  spawned(
    "link/refused-version-missing-logged-out",
    `scripts link --id ${ALPHA}`,
    "A `bunny.jsonc` with no section and no `version`, logged out: refused before the login, no request, the file as it was; the hint gives the version to set. Recorded on the old command first, which reported the login.",
    {
      files: { "bunny.jsonc": '{\n  // a site\n  "sites": {}\n}\n' },
      auth: "none",
    },
  ),
  spawned(
    "link/refused-version-newer-logged-out",
    `scripts link --id ${ALPHA}`,
    "A `bunny.jsonc` with no section and a date this CLI does not know, likewise: the hint says to update the CLI. Recorded on the old command first, which reported the login.",
    {
      files: { "bunny.jsonc": '{\n  "version": "2999-01-01"\n}\n' },
      auth: "none",
    },
  ),
  spawned(
    "link/refused-blank-logged-out",
    `scripts link --id ${ALPHA}`,
    "A `bunny.jsonc` holding a comment and nothing else, likewise. Recorded on the old command first, which reported the login.",
    { files: { "bunny.jsonc": "// nothing yet\n" }, auth: "none" },
  ),
  spawned(
    "link/refused-comment-logged-out",
    `scripts link --id ${ALPHA}`,
    "A `bunny.jsonc` with no section in which a comment follows the last key: the section cannot be placed, likewise. Recorded on the old command first, which reported the login.",
    {
      files: { "bunny.jsonc": `{\n  ${VERSION} // pinned\n}\n` },
      auth: "none",
    },
  ),
  spawned(
    "link/refused-other-script-logged-out",
    `scripts link --id ${ALPHA}`,
    "A section that names another script, likewise: the hint says to change `scripts.id` by hand. Recorded on the old command first, which refused it as a configured project, before the login too.",
    {
      files: {
        "bunny.jsonc": config(
          `{\n    "id": ${IDS.gamma},\n    "main": "dist/index.js"\n  }`,
        ),
      },
      auth: "none",
    },
  ),
  spawned(
    "link/refused-broken-logged-out",
    `scripts link --id ${ALPHA}`,
    "A `bunny.jsonc` cut short, likewise, with `--id`. Recorded on the old command first, which passed over the file and reported the login.",
    { files: { "bunny.jsonc": '{\n  "scripts": \n' }, auth: "none" },
  ),
  spawned(
    "link/refused-dangling-config-logged-out",
    `scripts link --id ${ALPHA}`,
    "A `bunny.jsonc` that is a symbolic link leading nowhere, likewise: it cannot be read, and nothing is made where it leads. Recorded on the old command first, which passed over the file and reported the login.",
    { links: { "bunny.jsonc": "nowhere" }, auth: "none" },
  ),
];
