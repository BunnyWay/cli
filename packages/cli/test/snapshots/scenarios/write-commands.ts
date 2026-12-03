import { CANCEL } from "../harness/scenario.ts";
import {
  ALPHA,
  atTerminal,
  DELTA,
  fault,
  GAMMA,
  LINKED_ALPHA,
  PICK_ALPHA,
  PICK_GAMMA,
  spawned,
} from "./helpers.ts";

/**
 * Scenarios added before the write commands moved to Effect and first
 * recorded on the commands as they were: the failures of a write itself, and
 * for each command an answer that does not decode, one that does not parse
 * and an id of zero. Each says what the old command did where that differs.
 */

const scriptRoute = (id: string) => `/compute/script/${id}`;

/** A script the API sends without a name. */
const nameless = (id: string) =>
  fault({
    method: "GET",
    path: scriptRoute(id),
    status: 200,
    body: {
      Id: Number(id),
      ScriptType: 1,
      DeploymentKey: "CANARY-deployment-key-do-not-print",
      EdgeScriptVariables: [
        { Id: 4001, Name: "GREETING", DefaultValue: "hello" },
      ],
    },
  });

/** An answer sent as JSON and cut short. */
const cutShort = (id: string) =>
  fault({
    method: "GET",
    path: scriptRoute(id),
    status: 200,
    body: '{"Id":1001,"Name":"alpha-standalone","Value":"CANARY-deployment-key-do-not-print","Sc',
    contentType: "application/json",
  });

export const writeCommandScenarios = [
  spawned(
    "link/dns-script",
    `scripts link --id ${DELTA}`,
    "A DNS script given by id is linked like any other: the link holds its numeric type.",
  ),
  spawned(
    "link/drift-json",
    `scripts link --id ${ALPHA} --output json`,
    "A script the API sends without a name is an error naming the operation, and nothing is linked (D16). Before the move it was linked under no name.",
    { api: nameless(ALPHA), declared: ["D16"] },
  ),
  spawned(
    "link/broken-json",
    `scripts link --id ${ALPHA}`,
    "An answer sent as JSON and cut short: an error that quotes none of it, exit 1 (D19). Before the move, exit 2.",
    { api: cutShort(ALPHA), declared: ["D19"] },
  ),
  spawned(
    "link/zero-id-json",
    "scripts link --id 0 --output json",
    "An id of zero is refused before any request (D17). Before the move it was sent, and the API answered 404.",
    { declared: ["D17"] },
  ),
  spawned(
    "link/no-id-json-logged-out",
    "scripts link --output json",
    "No id under JSON, logged out: the login is what is reported, since it is checked first.",
    { auth: "none" },
  ),
  spawned(
    "delete/drift-json",
    `scripts delete ${GAMMA} --force --output json`,
    "A script the API sends without a name is an error naming the operation, and nothing is deleted (D16). Before the move it was deleted.",
    { api: nameless(GAMMA), declared: ["D16"] },
  ),
  spawned(
    "delete/broken-json",
    `scripts delete ${GAMMA} --force`,
    "An answer sent as JSON and cut short: an error that quotes none of it, exit 1 (D19). Before the move, exit 2.",
    { api: cutShort(GAMMA), declared: ["D19"] },
  ),
  spawned(
    "delete/zero-id-json",
    "scripts delete 0 --force --output json",
    "An id of zero is refused before any request (D17). Before the move it was read as no id.",
    { declared: ["D17"] },
  ),
  spawned(
    "delete/zero-id-linked-json",
    "scripts delete 0 --force --output json",
    "An id of zero in a linked directory is refused, and the linked script is not deleted in its place (D17). Before the move the linked script was deleted.",
    { files: LINKED_ALPHA, declared: ["D17"] },
  ),
  spawned(
    "delete/zero-id-logged-out",
    "scripts delete 0 --force",
    "An id of zero, logged out: the id is looked at before the login, so the id is what is refused (D17).",
    { auth: "none", declared: ["D17"] },
  ),
  spawned(
    "delete/fails-json",
    `scripts delete ${GAMMA} --force --output json`,
    "The delete itself answered 500: the API's message and its status.",
    {
      api: fault({
        method: "DELETE",
        path: scriptRoute(GAMMA),
        status: 500,
        body: { Message: "The delete failed." },
      }),
    },
  ),
  spawned(
    "env-pull/drift",
    `scripts env pull ${ALPHA}`,
    "A script the API sends without a name is an error naming the operation, and nothing is written (D16). Before the move its variables were written.",
    { api: nameless(ALPHA), declared: ["D16"] },
  ),
  spawned(
    "env-pull/broken-json",
    `scripts env pull ${ALPHA} --output json`,
    "An answer sent as JSON and cut short: an error that quotes none of it, exit 1 (D19). Before the move, exit 2.",
    { api: cutShort(ALPHA), declared: ["D19"] },
  ),
  spawned(
    "env-pull/zero-id-json",
    "scripts env pull 0 --output json",
    "An id of zero is refused before any request (D17). Before the move it was read as no id.",
    { declared: ["D17"] },
  ),
  atTerminal(
    "env-pull/picker-then-link",
    "scripts env pull",
    [PICK_ALPHA, true],
    "The script picker, the file, then the link offer accepted.",
  ),
  spawned(
    "env-remove/delete-404-json",
    `scripts env remove GREETING --id ${ALPHA} --force --output json`,
    "The entry went between the read and the delete: the API's 404 as it is, with its sentence, its status and its field.",
    {
      api: fault({
        method: "DELETE",
        path: /\/variables\/\d+$/,
        status: 404,
        body: {
          ErrorKey: "edgeScript.not_found",
          Field: "EdgeScript",
          Message: "The requested environment variable was not found",
        },
      }),
    },
  ),
  spawned(
    "env-remove/delete-500",
    `scripts env remove GREETING --id ${ALPHA} --force`,
    "The delete itself answered 500.",
    {
      api: fault({
        method: "DELETE",
        path: /\/variables\/\d+$/,
        status: 500,
        body: { Message: "The delete failed." },
      }),
    },
  ),
  spawned(
    "env-remove/unknown-name-json",
    `scripts env remove NOPE --id ${ALPHA} --force --output json`,
    "An unknown name under JSON: an error with no status.",
  ),
  spawned(
    "env-remove/no-name-empty-json",
    `scripts env remove --id ${GAMMA} --output json`,
    "No name under JSON is refused before any request, on a script with nothing set as on any other (D4). Before the move the script was read and the info line printed, exit 0.",
    { declared: ["D4"] },
  ),
  spawned(
    "env-remove/no-name-json-logged-out",
    "scripts env remove --output json",
    "No name under JSON, logged out: the login is what is reported, since it is checked first.",
    { auth: "none" },
  ),
  spawned(
    "env-remove/drift-json",
    `scripts env remove GREETING --id ${ALPHA} --force --output json`,
    "A script the API sends without a name is an error naming the operation, and nothing is removed (D16). Before the move the variable was removed.",
    { api: nameless(ALPHA), declared: ["D16"] },
  ),
  spawned(
    "env-remove/broken-json",
    `scripts env remove GREETING --id ${ALPHA} --force`,
    "An answer sent as JSON and cut short: an error that quotes none of it, exit 1 (D19). Before the move, exit 2.",
    { api: cutShort(ALPHA), declared: ["D19"] },
  ),
  spawned(
    "env-remove/zero-id-json",
    "scripts env remove GREETING --id 0 --force --output json",
    "An id of zero is refused before any request (D17). Before the move it was read as no id.",
    { declared: ["D17"] },
  ),
  spawned(
    "env-remove/unknown-name-no-force",
    `scripts env remove NOPE --id ${ALPHA}`,
    "An unknown name without --force and without a terminal: the name is what is reported, since it is looked up before the confirmation is.",
  ),
  spawned(
    "env-remove/nothing-to-remove-no-force",
    `scripts env remove ANY --id ${GAMMA}`,
    "Nothing to remove, without --force and without a terminal: the info line, exit 0, and no confirmation is asked for.",
  ),
  atTerminal(
    "env-pull/picker-empty-then-link",
    "scripts env pull",
    [PICK_GAMMA, true],
    "A picked script with no variables: nothing is written, and the link is still offered.",
  ),
  spawned(
    "delete/answers-200-json",
    `scripts delete ${GAMMA} --force --output json`,
    "A delete answered 200 where the spec says 204 is a delete done.",
    {
      api: fault({
        method: "DELETE",
        path: scriptRoute(GAMMA),
        status: 200,
        body: { Unexpected: true },
      }),
    },
  ),
  spawned(
    "delete/answers-proxy-page",
    `scripts delete ${GAMMA} --force`,
    "A delete answered 200 with a proxy's page is not a delete done: an error, exit 1. Before the move the error named the page; it names the operation now (D16).",
    {
      api: fault({
        method: "DELETE",
        path: scriptRoute(GAMMA),
        status: 200,
        body: "<html><body>Access denied by proxy</body></html>",
        contentType: "text/html",
      }),
      declared: ["D16"],
    },
  ),
  spawned(
    "env-pull/empty-beside-existing",
    `scripts env pull ${GAMMA}`,
    "No variables, beside a file already there: nothing is asked, the file is left as it is, exit 0.",
    {
      files: {
        ".bunny/.env": { content: "KEPT=by-hand\n", mode: 0o644 },
      },
    },
  ),
  atTerminal(
    "env-pull/script-picker-cancelled",
    "scripts env pull",
    [CANCEL],
    "A cancelled script picker: `A script is required.`, exit 1, nothing written.",
  ),
  atTerminal(
    "env-remove/script-picker-cancelled",
    "scripts env remove GREETING",
    [CANCEL],
    "A cancelled script picker: `A script is required.`, exit 1, nothing removed.",
  ),
  spawned(
    "env-remove/case-pair-json",
    `scripts env remove GREETING --id ${ALPHA} --force --output json`,
    "A variable `GREETING` and a secret `Greeting`: the name finds the first entry of that name without regard to case, in the environment's order, which is the secret, though the variable is spelt exactly so.",
    {
      api: (fake) => {
        fake.state.scripts.get(Number(ALPHA))?.secrets.push({
          Id: 4199,
          Name: "Greeting",
          LastModified: "2026-02-03T04:05:06",
          value: "fake-secret-value-for-tests",
        });
      },
    },
  ),
  atTerminal(
    "env-remove/named-under-json-at-terminal",
    `scripts env remove GREETING --id ${ALPHA} --output json`,
    [],
    "Under JSON nobody is asked to confirm, even at a terminal: --force is required, and nothing is removed (D4). Before the move the confirmation opened.",
    { declared: ["D4"] },
  ),
];
