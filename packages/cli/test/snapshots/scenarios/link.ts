import { CANCEL } from "../harness/scenario.ts";
import {
  ALPHA,
  atTerminal,
  LINKED_GAMMA,
  MISSING,
  PICK_ALPHA,
  spawned,
} from "./helpers.ts";

export const linkScenarios = [
  spawned(
    "link/by-id",
    `scripts link --id ${ALPHA}`,
    "The manifest is written with mode 600 and holds the id, the name and the numeric type.",
  ),
  spawned(
    "link/by-id-json",
    `scripts link --id ${ALPHA} --output json`,
    "The document is printed on several lines (D3). Before the move it was compact; the parsed document is unchanged.",
  ),
  spawned(
    "link/replaces-existing",
    `scripts link --id ${ALPHA}`,
    "An existing link is replaced without a question.",
    { files: LINKED_GAMMA },
  ),
  spawned(
    "link/from-subdirectory",
    `scripts link --id ${ALPHA}`,
    "From a subdirectory of a linked project the existing manifest is rewritten, not a new one created.",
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
    "The picker: the chosen script is linked.",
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
    "`.bunny` as a link out of the project is refused, and nothing is written through it (D13). Before the move the link was written outside the project.",
    {
      links: { ".bunny": "{SANDBOX}/outside" },
      outside: true,
      declared: ["D13"],
    },
  ),
  spawned(
    "link/through-inside-symlink",
    `scripts link --id ${ALPHA}`,
    "A `.bunny` link that stays inside the project keeps working.",
    {
      links: { ".bunny": "state" },
      files: { "state/.keep": "" },
    },
  ),
  spawned(
    "link/existing-loose-mode",
    `scripts link --id ${ALPHA}`,
    "A manifest that exists with mode 644 is set to 600 when rewritten (D13). Before the move it kept its mode.",
    {
      files: {
        ".bunny/script.json": { content: "{}\n", mode: 0o644 },
      },
      declared: ["D13"],
    },
  ),
];
