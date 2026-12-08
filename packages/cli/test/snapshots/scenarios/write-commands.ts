import { type FakeApi, IDS } from "@bunny.net/scripting/testing";
import { CANCEL } from "../harness/scenario.ts";
import {
  ALPHA,
  atTerminal,
  BETA,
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

/** A secret of that name added to alpha, which holds the variable `GREETING`. */
const secretNamed = (name: string) => (fake: FakeApi) => {
  fake.state.scripts.get(Number(ALPHA))?.secrets.push({
    Id: 4199,
    Name: name,
    LastModified: "2026-02-03T04:05:06",
    value: "fake-secret-value-for-tests",
  });
};

const BUILD = { "dist/index.js": "export default { fetch() {} };\n" };

export const writeCommandScenarios = [
  spawned(
    "link/dns-script",
    `scripts link --id ${DELTA}`,
    "A DNS script given by id is refused after it is read: nothing is written. Recorded on the old command first, which linked it with its numeric type.",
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
  // env set and env push, recorded on the commands as they were.
  spawned(
    "env-set/secret-looking-name-with-value",
    `scripts env set api_key plain-value --id ${GAMMA} --output json`,
    "A value given without --secret is a plain variable, whatever the name looks like.",
  ),
  spawned(
    "env-set/doubly-held-name",
    `scripts env set greeting x --id ${ALPHA} --output json`,
    "A variable `GREETING` and a secret `Greeting`: any entry of the other kind holding the name refuses the set, though the variable is there too.",
    { api: secretNamed("Greeting") },
  ),
  spawned(
    "env-set/drift-json",
    `scripts env set A b --id ${ALPHA} --output json`,
    "A script the API sends without a name is an error naming the operation, and nothing is set (D16). Before the move the variable was set.",
    { api: nameless(ALPHA), declared: ["D16"] },
  ),
  spawned(
    "env-set/broken-json",
    `scripts env set A b --id ${ALPHA} --output json`,
    "An answer sent as JSON and cut short: an error that quotes none of it, exit 1 (D19). Before the move, exit 2.",
    { api: cutShort(ALPHA), declared: ["D19"] },
  ),
  spawned(
    "env-set/zero-id",
    "scripts env set A b --id 0 --output json",
    "An id of 0 is refused before any request (D17). Before the move it was read as no id: the linked script was used, and without one the command failed with `No script ID provided and no linked script found.`",
    { declared: ["D17"] },
  ),
  spawned(
    "env-set/no-name-json-logged-out",
    `scripts env set --id ${ALPHA} --output json`,
    "Logged out, with no name under JSON: the login is asked for first.",
    { auth: "none" },
  ),
  atTerminal(
    "env-set/picked-script",
    "scripts env set fresh one",
    [PICK_GAMMA, false],
    "No id and no link at a terminal: the script picker, the set, then the link offer.",
  ),
  atTerminal(
    "env-set/secret-flag-no-value",
    `scripts env set new_token --secret --id ${GAMMA}`,
    ["fake-secret-value-for-tests"],
    "--secret with no value at a terminal: only the value is asked, hidden, and it is not printed.",
  ),
  atTerminal(
    "env-set/kind-cancelled",
    `scripts env set some_name --id ${GAMMA}`,
    [CANCEL, "asked value"],
    "A cancelled `Is this a secret?` means no: the value is asked in a visible prompt and a plain variable is set.",
  ),
  atTerminal(
    "env-set/value-cancelled",
    `scripts env set some_name --id ${GAMMA}`,
    [false, CANCEL],
    "A cancelled value prompt: an error, exit 1, nothing set.",
  ),
  atTerminal(
    "env-set/from-file-entries-cancelled",
    `scripts env set --from-file .env --id ${GAMMA}`,
    [CANCEL],
    "--from-file at a terminal opens the pickers of `env push`. A cancelled entries picker prints `Cancelled.`, exits 1 and writes nothing (D22). Before the move it printed `Nothing pushed.` and exited 0.",
    {
      files: { ".env": "ONE=1\nTWO_TOKEN=fake-secret-value-for-tests\n" },
      declared: ["D22"],
    },
  ),
  spawned(
    "env-push/same-kind-case-variant",
    `scripts env push --all --id ${ALPHA} --output json`,
    "A key `greeting` and a stored variable `GREETING`: the name is uppercased and the entry is reported as updated.",
    { files: { ".env": "greeting=salut\n" } },
  ),
  spawned(
    "env-push/doubly-held-name-json",
    `scripts env push --all --id ${ALPHA} --output json`,
    "A variable `GREETING` and a secret `Greeting`: the first entry of that name without regard to case, in the environment's order, decides, and it is the secret, so the plain `GREETING` of the file is skipped though a variable of that spelling exists.",
    { files: { ".env": "GREETING=salut\n" }, api: secretNamed("Greeting") },
  ),
  spawned(
    "env-push/keys-differ-by-case",
    `scripts env push --all --id ${GAMMA} --output json`,
    "Two keys of one file that differ only by case are both uppercased and both sent: two upserts of one name, both reported as created.",
    { files: { ".env": "fresh=one\nFRESH=two\n" } },
  ),
  spawned(
    "env-push/drift-json",
    `scripts env push --all --id ${ALPHA} --output json`,
    "A script the API sends without a name is an error naming the operation, and nothing is pushed (D16). Before the move the file was pushed.",
    { files: { ".env": "FRESH=1\n" }, api: nameless(ALPHA), declared: ["D16"] },
  ),
  spawned(
    "env-push/broken-json",
    `scripts env push --all --id ${ALPHA} --output json`,
    "An answer sent as JSON and cut short: an error that quotes none of it, exit 1 (D19). Before the move, exit 2.",
    { files: { ".env": "FRESH=1\n" }, api: cutShort(ALPHA), declared: ["D19"] },
  ),
  spawned(
    "env-push/zero-id",
    "scripts env push --all --id 0 --output json",
    "An id of 0 is refused before any request (D17). Before the move it was read as no id: the linked script was used, and without one the command failed with `No script ID provided and no linked script found.`",
    { files: { ".env": "FRESH=1\n" }, declared: ["D17"] },
  ),
  atTerminal(
    "env-push/entries-cancelled",
    `scripts env push --id ${GAMMA}`,
    [CANCEL],
    "A cancelled entries picker prints `Cancelled.`, exits 1 and writes nothing (D22). Before the move it printed `Nothing pushed.` and exited 0.",
    {
      files: { ".env": "ONE=1\nTWO_TOKEN=fake-secret-value-for-tests\n" },
      declared: ["D22"],
    },
  ),
  atTerminal(
    "env-push/secrets-cancelled",
    `scripts env push --id ${GAMMA}`,
    [
      [
        { key: "ONE", value: "1" },
        { key: "TWO_TOKEN", value: "fake-secret-value-for-tests" },
      ],
      CANCEL,
    ],
    "A cancelled secrets picker prints `Cancelled.`, exits 1 and writes nothing (D22). Before the move every chosen entry was pushed as a plain variable, the token included.",
    {
      files: { ".env": "ONE=1\nTWO_TOKEN=fake-secret-value-for-tests\n" },
      declared: ["D22"],
    },
  ),
  // `--from-file` at a terminal, where it pushes. Recorded on the old commands too.
  atTerminal(
    "env-set/from-file-picked",
    `scripts env set --from-file .env --id ${GAMMA}`,
    [
      [
        { key: "new_plain", value: "one" },
        { key: "DB_PASSWORD", value: "fake-db-password-value" },
      ],
      ["DB_PASSWORD"],
    ],
    "--from-file at a terminal: the two pickers of `env push`, then the push and its report.",
    {
      files: {
        ".env":
          "GREETING=bonjour\nnew_plain=one\nDB_PASSWORD=fake-db-password-value\n",
      },
    },
  ),
  atTerminal(
    "env-set/from-file-picked-one-fails",
    `scripts env set --from-file .env --id ${GAMMA}`,
    [
      [
        { key: "ONE", value: "1" },
        { key: "TWO", value: "2" },
        { key: "THREE_TOKEN", value: "fake-secret-value-for-tests" },
      ],
      ["THREE_TOKEN"],
    ],
    "--from-file with one entry failing: every outcome is reported and the exit code is 1.",
    {
      files: {
        ".env": "ONE=1\nTWO=2\nTHREE_TOKEN=fake-secret-value-for-tests\n",
      },
      api: fault({
        method: "PUT",
        path: /\/variables$/,
        status: 500,
        after: 1,
      }),
    },
  ),
  atTerminal(
    "env-set/from-file-picked-script-then-link",
    "scripts env set --from-file .env",
    [PICK_GAMMA, [{ key: "FRESH", value: "1" }], [], true],
    "--from-file with no id and no link: the script picker, the two pickers of the push, the report, then the link offer.",
    { files: { ".env": "FRESH=1\n" } },
  ),
  atTerminal(
    "env-set/from-file-empty-path",
    ["scripts", "env", "set", "--from-file", "", "--id", GAMMA],
    [[{ key: "FRESH", value: "1" }], []],
    "--from-file with an empty path means the nearest .env.",
    { files: { ".env": "FRESH=1\n" } },
  ),
  spawned(
    "env-push/empty-path",
    ["scripts", "env", "push", "", "--all", "--id", GAMMA],
    "An empty path is no path given and no file found, though a .env is there.",
    { files: { ".env": "FRESH=1\n" } },
  ),
  atTerminal(
    "env-set/empty-name-argument",
    ["scripts", "env", "set", "", "--id", GAMMA],
    ["asked_name", false, "asked value"],
    "An empty name is no name: it is asked for.",
  ),
  atTerminal(
    "env-set/empty-name-answered",
    `scripts env set --id ${GAMMA}`,
    [""],
    "An empty answer to the name prompt: the name is required, exit 1, nothing more is asked.",
  ),
  spawned(
    "env-push/two-skipped",
    `scripts env push --all --plain API_TOKEN --secrets GREETING --id ${ALPHA}`,
    "Two entries skipped: the hint names the first.",
    { files: { ".env": "API_TOKEN=1\nGREETING=2\n" } },
  ),
  spawned(
    "env-push/plain-names-absent",
    `scripts env push --all --plain NOT_THERE,NOR_THIS --id ${ALPHA}`,
    "--plain naming two variables the file does not have: the flag is named and the sentence is plural.",
    { files: { ".env": "FRESH=1\n" } },
  ),
  atTerminal(
    "env-set/secret-value-cancelled",
    `scripts env set new_token --secret --id ${GAMMA}`,
    [CANCEL],
    "A cancelled hidden prompt: the value is required, exit 1, and no secret is written, not even an empty one.",
  ),
  spawned(
    "env-set/secret-no-value-no-terminal",
    `scripts env set new_token --secret --id ${GAMMA}`,
    "--secret with no value and nobody to ask: the value is required, exit 1, no write.",
  ),
  // deploy and deployments publish, recorded on the commands as they were.
  spawned(
    "deploy/zero-id",
    "scripts deploy dist/index.js 0 --output json",
    "An id of 0 is refused before any request (D17). Before the move it was read as no id: the linked script was used, and without one the command failed with the error for a missing id.",
    { files: BUILD, declared: ["D17"] },
  ),
  spawned(
    "deploy/zero-id-logged-out",
    "scripts deploy dist/index.js 0",
    "The id is looked at before the login: logged out, an id of 0 is still what is reported (D17). Before the move the error was the one for a missing id, as in `deploy/zero-id`.",
    { files: BUILD, auth: "none", declared: ["D17"] },
  ),
  spawned(
    "deploy/upload-fails",
    `scripts deploy dist/index.js ${ALPHA}`,
    "An upload the API fails: its error, exit 1, and no publish is sent.",
    {
      files: BUILD,
      api: fault({ method: "POST", path: /\/code$/, status: 500 }),
    },
  ),
  spawned(
    "deploy/answers-200",
    `scripts deploy dist/index.js ${ALPHA} --output json`,
    "An upload and a publish answered 200 with a JSON body, where the API sends 204: both are done.",
    {
      files: BUILD,
      api: fault(
        { method: "POST", path: /\/code$/, status: 200, body: {} },
        { method: "POST", path: /\/publish$/, status: 200, body: {} },
      ),
    },
  ),
  spawned(
    "deploy/read-fails-after-publish",
    `scripts deploy dist/index.js ${ALPHA}`,
    "The script cannot be read after a publish that worked: the two success lines are printed, then the error, exit 1.",
    {
      files: BUILD,
      api: fault({
        method: "GET",
        path: scriptRoute(ALPHA),
        status: 500,
        body: { Message: "The script is down." },
      }),
    },
  ),
  spawned(
    "deploy/drift-after-publish",
    `scripts deploy dist/index.js ${ALPHA}`,
    "The script read after the publish comes back without a name: an error naming the operation, exit 1, after the two success lines (D16). Before the move nothing more was printed and the exit code was 0.",
    { files: BUILD, api: nameless(ALPHA), declared: ["D16"] },
  ),
  spawned(
    "deploy/broken-json-after-publish",
    `scripts deploy dist/index.js ${ALPHA}`,
    "The script read after the publish is JSON cut short: an error that quotes none of it, exit 1 (D19). Before the move, exit 2.",
    { files: BUILD, api: cutShort(ALPHA), declared: ["D19"] },
  ),
  spawned(
    "deployments-publish/zero-id",
    "scripts deployments publish 3004 0 --force --output json",
    "A script id of 0 is refused before any request (D17). Before the move it was read as no id: the linked script was used, and without one the command failed with `No script ID provided and no linked script found.`",
    { declared: ["D17"] },
  ),
  spawned(
    "deployments-publish/drift-json",
    `scripts deployments publish 3004 ${ALPHA} --force --output json`,
    "A script the API sends without a name is an error naming the operation, and nothing is published (D16). Before the move the release was published.",
    { api: nameless(ALPHA), declared: ["D16"] },
  ),
  spawned(
    "deployments-publish/broken-json",
    `scripts deployments publish 3004 ${ALPHA} --force --output json`,
    "An answer sent as JSON and cut short: an error that quotes none of it, exit 1 (D19). Before the move, exit 2.",
    { api: cutShort(ALPHA), declared: ["D19"] },
  ),
  spawned(
    "deployments-publish/refused-without-body-json",
    `scripts deployments publish 3004 ${ALPHA} --force --output json`,
    "A publish the API refuses with a 400 and no body, as it does for a uuid it does not know: an error with `status: 400`, exit 1.",
    {
      api: fault({ method: "POST", path: /\/publish\//, status: 400 }),
    },
  ),
  spawned(
    "deployments-publish/release-zero",
    `scripts deployments publish 0 ${ALPHA} --force`,
    "A release id of 0 is no release: `Release 0 not found`, with the hint, exit 1, and the history is not searched for it (D24). Before the move the history was read first.",
    { declared: ["D24"] },
  ),
  spawned(
    "deployments-publish/release-fraction-json",
    `scripts deployments publish 1.5 ${ALPHA} --force --output json`,
    "A release id that is not a whole number is not found either, without a search (D24).",
    { declared: ["D24"] },
  ),
  spawned(
    "deployments-publish/past-the-page-cap",
    `scripts deployments publish 3004 ${ALPHA} --force --output json`,
    "A release that sits past the fiftieth page of a history that pages as the spec describes: the search stops at its cap and says it did not finish, and nothing is published (D23). Before the move it read on, found the release and published it.",
    {
      api: (fake) => {
        fake.state.pagedReleases = true;
        const entry = fake.state.scripts.get(Number(ALPHA));
        if (!entry) return;
        const filler = Array.from({ length: 50_000 }, (_, index) => ({
          Id: 100_000 + index,
          Deleted: false,
          Code: null,
          Uuid: `release-uuid-${100_000 + index}`,
          Note: null,
          Author: null,
          AuthorEmail: null,
          CommitSha: null,
          Status: 0 as const,
          DateReleased: "2026-03-01T00:00:00Z",
          DatePublished: "0001-01-01T00:00:00",
        }));
        entry.releases = [...filler, ...entry.releases];
      },
      declared: ["D23"],
    },
  ),
  spawned(
    "deploy/missing-file-no-id",
    "scripts deploy dist/absent.js",
    "Order of checks: with no id, no link and no such file, the missing id is what is reported, not the file.",
  ),
  spawned(
    "deploy/directory-as-file-json",
    `scripts deploy dist ${ALPHA} --output json`,
    "A directory given as the file cannot be read: an unexpected error that carries the system's reason, exit 2, and no request.",
    { files: BUILD },
  ),
  spawned(
    "deploy/proxy-page-on-upload-json",
    `scripts deploy dist/index.js ${ALPHA} --output json`,
    "An upload answered 200 with a page that is not the API's: an error, exit 1, and no publish, since such an answer says nothing about the upload. It is worded as an answer the CLI does not expect, with no `status` (D16). Before the move it was an error too, worded as a response that is not JSON, with `status: 200`.",
    {
      files: BUILD,
      api: fault({
        method: "POST",
        path: /\/code$/,
        status: 200,
        body: "<html>a proxy's page</html>",
        contentType: "text/html",
      }),
      declared: ["D16"],
    },
  ),
  spawned(
    "deploy/unreadable-zone-verbose",
    `scripts deploy dist/index.js ${ALPHA} --verbose`,
    "Under --verbose the pull zone that cannot be read is a debug line with its reason, beside the warning (D7): before the move there was the debug line alone. The body of the upload is printed with the code left out: before the move --verbose printed the code.",
    {
      files: BUILD,
      api: fault({
        method: "GET",
        path: `/pullzone/${IDS.alphaZone}`,
        status: 500,
      }),
    },
  ),
  spawned(
    "deploy/two-zones",
    `scripts deploy dist/index.js ${BETA}`,
    "A script linked to two pull zones: both are read, and the addresses of both are printed.",
    { files: BUILD },
  ),
  spawned(
    "deployments-publish/unreadable-zone-verbose",
    `scripts deployments publish 3004 ${ALPHA} --force --verbose`,
    "Under --verbose the pull zone that cannot be read is a debug line with its reason, beside the warning (D7). The body of the release listing is printed too, with the code of each release left out: before the move --verbose printed it.",
    {
      api: fault({
        method: "GET",
        path: `/pullzone/${IDS.alphaZone}`,
        status: 500,
      }),
    },
  ),
  spawned(
    "deployments-publish/empty-uuid",
    `scripts deployments publish 3004 ${ALPHA} --force`,
    "A release whose uuid is empty text has none: it cannot be published, and no publish is sent.",
    {
      api: (fake) => {
        const release = fake.state.scripts
          .get(Number(ALPHA))
          ?.releases.find((held) => held.Id === 3004);
        if (release) release.Uuid = "";
      },
    },
  ),
  spawned(
    "deployments-publish/undecodable-release-json",
    `scripts deployments publish 3004 ${ALPHA} --force --output json`,
    "A release of the history that does not decode, here a deleted one with a status the spec does not list, fails the search for any other: an error naming the operation, and nothing is published (D16). Before the move the release asked for was published.",
    {
      api: (fake) => {
        const deleted = fake.state.scripts
          .get(Number(ALPHA))
          ?.releases.find((held) => held.Deleted);
        if (deleted) Object.assign(deleted, { Status: 7 });
      },
      declared: ["D16"],
    },
  ),
  // What --verbose and an error's detail print of a script's code, and of a page that is not the API's.
  spawned(
    "deployments-list/undeclared-status-verbose",
    `scripts deployments list ${ALPHA} --verbose`,
    "A listing answered under a status the spec does not declare, with the releases and their code: an error, and under --verbose neither the traced body nor the detail of the failure prints the code.",
    {
      api: fault({
        method: "GET",
        path: /\/releases$/,
        status: 202,
        body: {
          Items: [
            {
              Id: 3004,
              Code: "CANARY-release-code-do-not-print",
              Note: "kept",
            },
          ],
        },
      }),
    },
  ),
  spawned(
    "list/proxy-page",
    "scripts list",
    "A page that is not the API's, under a success status: the error quotes its start as it is, the word `code` in it included.",
    {
      api: fault({
        method: "GET",
        path: "/compute/script",
        status: 200,
        body: "<html><title>Error code: 502</title></html>",
        contentType: "text/html",
      }),
    },
  ),
];
