import { CANCEL } from "../harness/scenario.ts";
import {
  ALPHA,
  atTerminal,
  DELTA,
  fault,
  GAMMA,
  LINKED_ALPHA,
  LINKED_GAMMA,
  MISSING,
  PICK_ALPHA,
  spawned,
} from "./helpers.ts";

const DOTENV = [
  "# a comment",
  "GREETING=bonjour",
  "new_plain=one",
  "DB_PASSWORD=fake-db-password-value",
  'QUOTED="two words"',
  "",
].join("\n");

const FAKE_SECRET = "fake-secret-value-for-tests";

export const envScenarios = [
  // env list
  spawned(
    "env-list/text",
    `scripts env list ${ALPHA}`,
    "Variables and secrets merged and sorted by name; a secret has an empty value; the stored spelling of a name is kept.",
  ),
  spawned(
    "env-list/json",
    `scripts env list ${ALPHA} --output json`,
    "The constructed document: id, name, value, secret.",
  ),
  spawned(
    "env-list/alias-ls-linked",
    "scripts env ls --output json",
    "The `ls` alias, on the linked script.",
    { files: LINKED_ALPHA },
  ),
  spawned(
    "env-list/empty",
    `scripts env list ${GAMMA}`,
    "Nothing set: an info line, exit 0.",
  ),
  spawned(
    "env-list/empty-json",
    `scripts env list ${GAMMA} --output json`,
    "Nothing set under JSON: an empty array.",
  ),
  spawned(
    "env-list/not-found-json",
    `scripts env list ${MISSING} --output json`,
    "A missing script: `status: 404` and the `field` of the API's error body.",
    { declared: ["D21"] },
  ),
  spawned(
    "env-list/no-id-json",
    "scripts env list --output json",
    "No id and no link under JSON: an error naming `link`.",
  ),
  atTerminal(
    "env-list/picker",
    "scripts env list",
    [PICK_ALPHA, false],
    "The picker, the table, then the link offer declined.",
  ),
  atTerminal(
    "env-list/picker-link-accepted",
    "scripts env list",
    [PICK_ALPHA, true],
    "The offer accepted: `bunny.jsonc` is made with the script's id, name and type.",
  ),
  atTerminal(
    "env-list/picker-link-flag",
    "scripts env list --link",
    [PICK_ALPHA],
    "--link answers the offer in advance: `bunny.jsonc` is made without a question.",
  ),
  atTerminal(
    "env-list/picker-no-link-flag",
    "scripts env list --no-link",
    [PICK_ALPHA],
    "--no-link answers the offer in advance: no question, no link.",
  ),
  atTerminal(
    "env-list/picker-cancelled",
    "scripts env list",
    [CANCEL],
    "The picker cancelled: an error, exit 1, no script read.",
  ),
  atTerminal(
    "env-list/picker-no-scripts",
    "scripts env list",
    [],
    "An account without scripts: an error naming `init`, and no picker.",
    { api: (fake) => fake.state.scripts.clear() },
  ),
  atTerminal(
    "env-list/linked-at-terminal",
    "scripts env list",
    [],
    "At a terminal on a linked script: the progress lines, no picker, no link offer.",
    { files: LINKED_ALPHA },
  ),
  spawned(
    "env-list/csv",
    `scripts env list ${ALPHA} --output csv`,
    "The same rows as CSV.",
  ),
  spawned(
    "env-list/verbose",
    `scripts env list ${ALPHA} --verbose`,
    "Under --verbose: the credential line and each request and response; the deployment key is redacted.",
  ),
  spawned(
    "env-list/logged-out",
    `scripts env list ${ALPHA}`,
    "With an id and no login: the missing login is reported and no request is sent.",
    { auth: "none" },
  ),
  spawned(
    "env-list/no-id-no-terminal",
    "scripts env list",
    "No id, no link, no terminal: the scripts are listed and the picker is refused.",
  ),
  spawned(
    "env-list/server-error-json",
    `scripts env list ${ALPHA} --output json`,
    "The script cannot be read (500): the error document carries the status.",
    {
      api: fault({
        method: "GET",
        path: `/compute/script/${ALPHA}`,
        status: 500,
      }),
    },
  ),
  spawned(
    "env-list/secrets-error-json",
    `scripts env list ${ALPHA} --output json`,
    "The secrets cannot be read (500): the error document carries the status, and nothing is listed.",
    {
      api: fault({
        method: "GET",
        path: `/compute/script/${ALPHA}/secrets`,
        status: 500,
      }),
    },
  ),
  spawned(
    "env-list/garbled-json",
    `scripts env list ${ALPHA} --output json`,
    "A proxy's page instead of the script: the non-JSON error, with the status.",
    {
      api: fault({
        method: "GET",
        path: `/compute/script/${ALPHA}`,
        status: 200,
        body: "<html><body>Access denied by proxy</body></html>",
        contentType: "text/html",
      }),
    },
  ),
  spawned(
    "env-list/drift",
    `scripts env list ${ALPHA}`,
    "A script the API sends without a name is an error naming the operation, exit 1, and its secrets are not read (D16). Before the move its variables were listed anyway.",
    {
      api: fault({
        method: "GET",
        path: `/compute/script/${ALPHA}`,
        status: 200,
        body: {
          Id: 1001,
          ScriptType: 1,
          DeploymentKey: "CANARY-deployment-key-do-not-print",
          EdgeScriptVariables: [
            { Id: 4001, Name: "GREETING", DefaultValue: "hello" },
          ],
        },
      }),
      declared: ["D16"],
    },
  ),
  spawned(
    "env-list/drift-verbose-json",
    `scripts env list ${ALPHA} --verbose --output json`,
    "The same answer under --verbose and JSON: no value of the answer is printed (D16).",
    {
      api: fault({
        method: "GET",
        path: `/compute/script/${ALPHA}`,
        status: 200,
        body: {
          Id: 1001,
          ScriptType: 1,
          DeploymentKey: "CANARY-deployment-key-do-not-print",
          EdgeScriptVariables: [
            { Id: 4001, Name: "GREETING", DefaultValue: "hello" },
          ],
        },
      }),
      declared: ["D16"],
    },
  ),

  spawned(
    "env-list/drift-wrong-kind-verbose-json",
    `scripts env list ${ALPHA} --verbose --output json`,
    "A deployment key of the wrong kind, which the client's own failure quotes: under --verbose and JSON the key appears nowhere (D16).",
    {
      api: fault({
        method: "GET",
        path: `/compute/script/${ALPHA}`,
        status: 200,
        body: {
          Id: 1001,
          Name: "alpha-standalone",
          ScriptType: 1,
          DeploymentKey: ["CANARY-deployment-key-do-not-print"],
        },
      }),
      declared: ["D16"],
    },
  ),
  spawned(
    "env-list/broken-json",
    `scripts env list ${ALPHA}`,
    "An answer sent as JSON and cut short: an error that quotes none of it, exit 1 (D19). Before the move, exit 2.",
    {
      api: fault({
        method: "GET",
        path: `/compute/script/${ALPHA}`,
        status: 200,
        body: '{"Id":1001,"Name":"alpha-standalone","Value":"CANARY-deployment-key-do-not-print","Sc',
        contentType: "application/json",
      }),
      declared: ["D19"],
    },
  ),
  spawned(
    "env-list/broken-json-verbose-json",
    `scripts env list ${ALPHA} --verbose --output json`,
    "The same under --verbose and JSON (D19).",
    {
      api: fault({
        method: "GET",
        path: `/compute/script/${ALPHA}`,
        status: 200,
        body: '{"Id":1001,"Name":"alpha-standalone","Value":"CANARY-deployment-key-do-not-print","Sc',
        contentType: "application/json",
      }),
      declared: ["D19"],
    },
  ),
  spawned(
    "env-list/server-error-message-json",
    `scripts env list ${ALPHA} --output json`,
    "A 500 that carries the API's own message, on a status the spec declares without a body: the message is printed, as before the move.",
    {
      api: fault({
        method: "GET",
        path: `/compute/script/${ALPHA}`,
        status: 500,
        body: { Message: "Database is down for maintenance." },
      }),
    },
  ),
  spawned(
    "env-list/server-error-message-secrets-json",
    `scripts env list ${ALPHA} --output json`,
    "The same on the second read, of the secrets.",
    {
      api: fault({
        method: "GET",
        path: `/compute/script/${ALPHA}/secrets`,
        status: 500,
        body: { Message: "Secrets store is down for maintenance." },
      }),
    },
  ),
  spawned(
    "env-list/unauthorized-message-json",
    `scripts env list ${ALPHA} --output json`,
    "A 401 that carries a message of the API's own: the CLI's wording for a rejected key is printed and not that message, as before the move.",
    {
      api: fault({
        method: "GET",
        path: `/compute/script/${ALPHA}`,
        status: 401,
        body: { Message: "This API key was revoked." },
      }),
    },
  ),
  spawned(
    "env-list/no-id-logged-out-json",
    "scripts env list --output json",
    "Logged out, no id, no link, under JSON: the missing login is reported first, as in text mode.",
    { auth: "none" },
  ),
  spawned(
    "env-list/zero-id-linked-json",
    "scripts env list 0 --output json",
    "An id of zero in a linked directory is refused, and the link is not used in its place (D17). Before the move it was read as no id, and the link was not consulted either.",
    { files: LINKED_ALPHA, declared: ["D17"] },
  ),
  spawned(
    "env-list/text-id-in-link-json",
    "scripts env list --output json",
    "A link file edited by hand, with the id as text: the linked script is listed.",
    {
      files: {
        ".bunny/script.json": { content: '{"id":"1001"}\n', mode: 0o600 },
      },
    },
  ),
  spawned(
    "env-list/dns-script",
    `scripts env list ${DELTA}`,
    "A DNS script can be named, though the picker never offers one.",
  ),
  atTerminal(
    "env-list/link-through-symlink",
    "scripts env list --link",
    [PICK_ALPHA],
    "`.bunny` as a link out of the project, a link file behind it that names no script, so the picker still opens: the table prints, then bunny.jsonc is written here and nothing under `.bunny` is touched (D13). Recorded on the old command first, which refused the link, exit 1.",
    {
      links: { ".bunny": "{SANDBOX}/outside" },
      outside: true,
      files: {
        "../outside/script.json": {
          content: '{"scriptType":1}\n',
          mode: 0o600,
        },
      },
      declared: ["D13"],
    },
  ),
  atTerminal(
    "env-list/link-resets-loose-mode",
    "scripts env list --link",
    [PICK_ALPHA],
    "A link file that names no script, mode 644: the picker opens, and the file is removed once bunny.jsonc is written.",
    {
      files: { ".bunny/script.json": { content: "{}\n", mode: 0o644 } },
    },
  ),

  // No snapshot of these two could be made on the old command: it sent the id as given, and the fake API has no route for one that is not a whole number.
  spawned(
    "env-list/invalid-id",
    "scripts env list 1.5",
    "An id that is not a whole number is refused before any request (D17).",
    { declared: ["D17"] },
  ),
  spawned(
    "env-list/invalid-id-json",
    "scripts env list 1.5 --output json",
    "The same under JSON: an error and a hint, no status (D17).",
    { declared: ["D17"] },
  ),

  // env pull
  spawned(
    "env-pull/linked",
    "scripts env pull",
    "Variables are written to `.bunny/.env` with mode 600; secrets are not included and a warning says so.",
    { files: LINKED_ALPHA },
  ),
  spawned(
    "env-pull/by-id",
    `scripts env pull ${ALPHA}`,
    "Without a link the file is written under the current directory.",
  ),
  spawned(
    "env-pull/json",
    `scripts env pull ${ALPHA} --output json`,
    "Under JSON the variables are printed and no file is written.",
  ),
  spawned(
    "env-pull/empty",
    `scripts env pull ${GAMMA}`,
    "No variables: nothing written, the secrets warning still prints.",
  ),
  spawned(
    "env-pull/existing-force",
    "scripts env pull --force",
    "An existing file is overwritten with --force.",
    {
      files: {
        ...LINKED_ALPHA,
        ".bunny/.env": { content: "OLD=1\n", mode: 0o600 },
      },
    },
  ),
  spawned(
    "env-pull/existing-keeps-loose-mode",
    "scripts env pull -f",
    "An existing file is set to mode 600 when rewritten (D13). Before the move it kept its mode.",
    {
      files: {
        ...LINKED_ALPHA,
        ".bunny/.env": { content: "OLD=1\n", mode: 0o644 },
      },
      declared: ["D13"],
    },
  ),
  spawned(
    "env-pull/existing-no-terminal",
    "scripts env pull",
    "An existing file, no --force, no terminal: the gate fails, the file is untouched.",
    {
      files: {
        ...LINKED_ALPHA,
        ".bunny/.env": { content: "OLD=1\n", mode: 0o600 },
      },
    },
  ),
  atTerminal(
    "env-pull/existing-confirmed",
    "scripts env pull",
    [true],
    "Overwrite confirmed at the prompt.",
    {
      files: {
        ...LINKED_ALPHA,
        ".bunny/.env": { content: "OLD=1\n", mode: 0o600 },
      },
    },
  ),
  atTerminal(
    "env-pull/existing-declined",
    "scripts env pull",
    [false],
    "Overwrite declined: `Cancelled.`, exit 0, the file is untouched.",
    {
      files: {
        ...LINKED_ALPHA,
        ".bunny/.env": { content: "OLD=1\n", mode: 0o600 },
      },
    },
  ),
  spawned(
    "env-pull/through-symlink",
    `scripts env pull ${ALPHA}`,
    "`.bunny` as a link out of the project is refused, and nothing is written through it (D13). Before the move the file was written outside the project.",
    {
      links: { ".bunny": "{SANDBOX}/outside" },
      outside: true,
      declared: ["D13"],
    },
  ),

  // env remove
  spawned(
    "env-remove/variable-force",
    `scripts env remove GREETING --id ${ALPHA} --force`,
    "A variable is removed by its id.",
  ),
  spawned(
    "env-remove/variable-force-json",
    `scripts env remove GREETING --id ${ALPHA} --force --output json`,
    "The removal document.",
  ),
  spawned(
    "env-remove/secret-force-json",
    `scripts env rm API_TOKEN --id ${ALPHA} -f --output json`,
    "A secret is removed through the secrets route; the `rm` alias and `-f`.",
  ),
  spawned(
    "env-remove/name-ignores-case",
    `scripts env remove mixed_case --id ${ALPHA} --force --output json`,
    "The lookup ignores case and the stored spelling is reported.",
  ),
  spawned(
    "env-remove/linked",
    "scripts env remove GREETING --force --output json",
    "On the linked script.",
    { files: LINKED_ALPHA },
  ),
  spawned(
    "env-remove/unknown-name",
    `scripts env remove NOPE --id ${ALPHA} --force`,
    "An unknown name: an error, exit 1, nothing removed.",
  ),
  spawned(
    "env-remove/nothing-to-remove",
    `scripts env remove ANY --id ${GAMMA} --force`,
    "A script with nothing set: an info line, exit 0.",
  ),
  spawned(
    "env-remove/nothing-to-remove-json",
    `scripts env remove ANY --id ${GAMMA} --force --output json`,
    "The same under JSON prints `{ removed: false }` (D5). Before the move it printed nothing.",
    { declared: ["D5"] },
  ),
  spawned(
    "env-remove/no-name-no-terminal",
    `scripts env remove --id ${ALPHA}`,
    "No name and no terminal: the pick is refused, `Cancelled.` as an error, exit 1.",
  ),
  spawned(
    "env-remove/no-name-no-terminal-json",
    `scripts env remove --id ${ALPHA} --output json`,
    "The same under JSON (D4 fails with a hint naming the name instead).",
    { declared: ["D4"] },
  ),
  spawned(
    "env-remove/no-force-no-terminal",
    `scripts env remove GREETING --id ${ALPHA}`,
    "A name, no --force, no terminal: the gate fails with the --force hint; nothing removed.",
  ),
  spawned(
    "env-remove/no-force-no-terminal-json",
    `scripts env remove GREETING --id ${ALPHA} --output json`,
    "The same under JSON.",
  ),
  atTerminal(
    "env-remove/picked-and-confirmed",
    `scripts env remove --id ${ALPHA}`,
    ["API_TOKEN", true],
    "Picked from the list and confirmed.",
  ),
  atTerminal(
    "env-remove/pick-cancelled",
    `scripts env remove --id ${ALPHA}`,
    [CANCEL],
    "A cancelled pick: exit 1.",
  ),
  atTerminal(
    "env-remove/declined",
    `scripts env remove GREETING --id ${ALPHA}`,
    [false],
    "The confirmation declined: `Cancelled.` on stdout, exit 0.",
  ),
  atTerminal(
    "env-remove/picker-then-remove",
    "scripts env remove GREETING",
    [PICK_ALPHA, true, false],
    "The script picker, the confirmation, the removal, then the link offer.",
  ),
  atTerminal(
    "env-remove/picked-under-json",
    `scripts env remove --id ${ALPHA} --output json`,
    [],
    "Under JSON nobody picks, even at a terminal: an error with a hint naming the argument, before any request (D4). Before the move the pick and the confirmation opened.",
    { declared: ["D4"] },
  ),

  // env set
  spawned(
    "env-set/variable",
    `scripts env set new_name hello --id ${ALPHA}`,
    "The name is uppercased; a plain variable's value is printed.",
  ),
  spawned(
    "env-set/variable-json",
    `scripts env set new_name hello --id ${ALPHA} --output json`,
    "The set document.",
  ),
  spawned(
    "env-set/update-existing",
    `scripts env set greeting bonjour --id ${ALPHA} --output json`,
    "Setting an existing variable sends the same upsert.",
  ),
  spawned(
    "env-set/secret",
    `scripts env set new_token ${FAKE_SECRET} --secret --id ${ALPHA}`,
    "A secret goes to the secrets route and its value is not printed.",
  ),
  spawned(
    "env-set/secret-json",
    `scripts env set new_token ${FAKE_SECRET} --secret --id ${ALPHA} --output json`,
    "The set document for a secret.",
  ),
  spawned(
    "env-set/secret-verbose",
    `scripts env set new_token ${FAKE_SECRET} --secret --id ${ALPHA} --verbose`,
    "Under --verbose the secret's value is redacted in the logged request body.",
  ),
  spawned(
    "env-set/linked",
    "scripts env set A b --output json",
    "On the linked script.",
    {
      files: LINKED_ALPHA,
    },
  ),
  spawned(
    "env-set/empty-value",
    ["scripts", "env", "set", "EMPTY", "", "--id", ALPHA, "--output", "json"],
    "An empty value is a value.",
  ),
  spawned(
    "env-set/variable-held-by-secret",
    `scripts env set api_token x --id ${ALPHA}`,
    "A name held by a secret cannot be set as a variable: refused by the CLI before any write.",
  ),
  spawned(
    "env-set/secret-held-by-variable-json",
    `scripts env set greeting x --secret --id ${ALPHA} --output json`,
    "A name held by a variable cannot be set as a secret.",
  ),
  spawned(
    "env-set/api-refuses-json",
    `scripts env set BAD x --id ${ALPHA} --output json`,
    "A 400 from the upsert: the API's message, `status` and `field`.",
    {
      api: fault({
        method: "PUT",
        path: /\/variables$/,
        status: 400,
        body: {
          ErrorKey: "variable.invalid",
          Field: "Name",
          Message: "Invalid name.",
        },
      }),
    },
  ),
  spawned(
    "env-set/secret-write-fails",
    `scripts env set new_token ${FAKE_SECRET} --secret --id ${ALPHA} --verbose --output json`,
    "A failing secret write, under --verbose and JSON: the secret's value appears nowhere in the output.",
    { api: fault({ method: "PUT", path: /\/secrets$/, status: 500 }) },
  ),
  spawned(
    "env-set/not-found-json",
    `scripts env set A b --id ${MISSING} --output json`,
    "A missing script: `status: 404` and the `field` of the API's error body.",
    { declared: ["D20"] },
  ),
  spawned(
    "env-set/no-name-no-terminal",
    `scripts env set --id ${ALPHA}`,
    "No name, no terminal: the prompt is refused and the name is required.",
  ),
  spawned(
    "env-set/no-name-no-terminal-json",
    `scripts env set --id ${ALPHA} --output json`,
    "The same under JSON (D4: a hint naming the argument).",
    { declared: ["D4"] },
  ),
  spawned(
    "env-set/no-value-no-terminal",
    `scripts env set SOME_NAME --id ${ALPHA}`,
    "A name without a value, no terminal: the value is required.",
  ),
  spawned(
    "env-set/no-value-no-terminal-json",
    `scripts env set SOME_NAME --id ${ALPHA} --output json`,
    "The same under JSON (D4).",
    { declared: ["D4"] },
  ),
  atTerminal(
    "env-set/interactive-variable",
    `scripts env set --id ${ALPHA}`,
    ["asked_name", false, "asked value"],
    "Name, secret or not, value: all asked.",
  ),
  atTerminal(
    "env-set/interactive-secret",
    `scripts env set --id ${ALPHA}`,
    ["asked_token", true, FAKE_SECRET],
    "The same, as a secret: the value is not printed.",
  ),
  atTerminal(
    "env-set/name-cancelled",
    `scripts env set --id ${ALPHA}`,
    [CANCEL],
    "A cancelled name prompt: an error, exit 1.",
  ),
  atTerminal(
    "env-set/asked-under-json",
    `scripts env set --id ${ALPHA} --output json`,
    [],
    "Under JSON nobody is asked, even at a terminal: the name is required, and nothing is read or set (D4). Before the move the three prompts opened and the variable was set.",
    { declared: ["D4"] },
  ),
  spawned(
    "env-set/from-file",
    `scripts env set --from-file .env --id ${ALPHA}`,
    "--from-file without a terminal is refused as `env push` is without --all, which `env set` does not have: nothing is pushed, exit 1.",
    { files: { ".env": DOTENV } },
  ),
  spawned(
    "env-set/from-file-json",
    `scripts env set --from-file .env --id ${ALPHA} --output json`,
    "--from-file under JSON is the same refusal, as an error document: no push can be made under JSON.",
    { files: { ".env": DOTENV } },
  ),
  spawned(
    "env-set/from-file-with-name",
    `scripts env set NAME --from-file .env --id ${ALPHA}`,
    "--from-file takes no name.",
    { files: { ".env": DOTENV } },
  ),
  spawned(
    "env-set/from-file-with-secret",
    `scripts env set --from-file .env --secret --id ${ALPHA}`,
    "--from-file does not take --secret.",
    { files: { ".env": DOTENV } },
  ),
  spawned(
    "env-set/from-file-one-fails-json",
    `scripts env set --from-file .env --id ${ALPHA} --output json`,
    "The same refusal though a write would fail: no write is sent. A push with one entry failing is `env-set/from-file-picked-one-fails`.",
    {
      files: { ".env": DOTENV },
      api: fault({
        method: "PUT",
        path: /\/variables$/,
        status: 500,
        times: 1,
      }),
    },
  ),

  // env push
  spawned(
    "env-push/all",
    `scripts env push --all --id ${ALPHA}`,
    "The nearest .env, every variable: created, updated; a name that looks secret is stored as a secret.",
    { files: { ".env": DOTENV } },
  ),
  spawned(
    "env-push/all-json",
    `scripts env push --all --id ${ALPHA} --output json`,
    "The push report.",
    { files: { ".env": DOTENV } },
  ),
  spawned(
    "env-push/explicit-file-linked",
    "scripts env push config/.env.production --all --output json",
    "An explicit file, on the linked script.",
    { files: { ...LINKED_ALPHA, "config/.env.production": DOTENV } },
  ),
  spawned(
    "env-push/nearest-file-from-subdirectory",
    `scripts env push --all --id ${ALPHA} --output json`,
    "The nearest .env is found in a parent directory.",
    { files: { ".env": DOTENV }, cwd: "src" },
  ),
  spawned(
    "env-push/forced-kinds",
    `scripts env push --all --secrets new_plain,QUOTED --plain DB_PASSWORD --id ${GAMMA} --output json`,
    "--secrets and --plain override the guess, comma-separated and case-insensitive.",
    { files: { ".env": DOTENV } },
  ),
  spawned(
    "env-push/forced-kinds-repeated",
    `scripts env push --all --secrets new_plain --secrets QUOTED --id ${GAMMA} --output json`,
    "--secrets may be repeated.",
    { files: { ".env": DOTENV } },
  ),
  spawned(
    "env-push/skips-conflicts",
    `scripts env push --all --plain API_TOKEN --id ${ALPHA}`,
    "A name held by the other kind is skipped with a reason and a hint; exit 0.",
    { files: { ".env": "API_TOKEN=1\nFRESH=3\n" } },
  ),
  spawned(
    "env-push/skips-conflicts-json",
    `scripts env push --all --plain API_TOKEN --secrets GREETING --id ${ALPHA} --output json`,
    "Both directions of the conflict, skipped, with their reasons; exit 0.",
    { files: { ".env": "API_TOKEN=1\nGREETING=2\nFRESH=3\n" } },
  ),
  spawned(
    "env-push/one-fails",
    `scripts env push --all --id ${GAMMA}`,
    "A result with exit 1 in text mode: every outcome is reported, the failure included.",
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
  spawned(
    "env-push/secret-fails-verbose-json",
    `scripts env push --all --id ${GAMMA} --verbose --output json`,
    "A failing secret write: the report says failed, and the secret's value appears nowhere in the output.",
    {
      files: { ".env": "THREE_TOKEN=fake-secret-value-for-tests\n" },
      api: fault({ method: "PUT", path: /\/secrets$/, status: 500 }),
    },
  ),
  spawned(
    "env-push/no-all-no-terminal",
    `scripts env push --id ${ALPHA}`,
    "Without --all and without a terminal: an error whose hint names --all; nothing is read from the API.",
    { files: { ".env": DOTENV } },
  ),
  spawned(
    "env-push/no-all-json",
    `scripts env push --id ${ALPHA} --output json`,
    "The same under JSON.",
    { files: { ".env": DOTENV } },
  ),
  spawned(
    "env-push/no-file",
    `scripts env push --all --id ${ALPHA}`,
    "No .env anywhere: an error with a hint.",
  ),
  spawned(
    "env-push/missing-file",
    `scripts env push nowhere.env --all --id ${ALPHA}`,
    "A path that does not exist.",
  ),
  spawned(
    "env-push/empty-file",
    `scripts env push --all --id ${ALPHA}`,
    "A file without variables.",
    { files: { ".env": "# nothing here\n" } },
  ),
  spawned(
    "env-push/unclosed-quote",
    `scripts env push --all --id ${ALPHA}`,
    "An unclosed quote is refused before anything is pushed.",
    { files: { ".env": 'GOOD=1\nBAD="never closed\n' } },
  ),
  spawned(
    "env-push/secrets-names-absent",
    `scripts env push --all --secrets NOT_THERE --id ${ALPHA}`,
    "--secrets naming a variable the file does not have.",
    { files: { ".env": DOTENV } },
  ),
  spawned(
    "env-push/name-in-both",
    `scripts env push --all --secrets QUOTED --plain QUOTED --id ${ALPHA}`,
    "A name in both --secrets and --plain.",
    { files: { ".env": DOTENV } },
  ),
  spawned(
    "env-push/not-found-json",
    `scripts env push --all --id ${MISSING} --output json`,
    "A missing script: `status: 404` and the `field` of the API's error body, before the file is read.",
    { files: { ".env": DOTENV }, declared: ["D20"] },
  ),
  atTerminal(
    "env-push/picked",
    `scripts env push --id ${GAMMA}`,
    [
      [
        { key: "new_plain", value: "one" },
        { key: "DB_PASSWORD", value: "fake-db-password-value" },
      ],
      ["DB_PASSWORD"],
    ],
    "At a terminal: which variables, then which are secrets.",
    { files: { ".env": DOTENV } },
  ),
  atTerminal(
    "env-push/picked-nothing",
    `scripts env push --id ${GAMMA}`,
    [[]],
    "Nothing picked: `Nothing pushed.`, exit 0, no request for the variables.",
    { files: { ".env": DOTENV } },
  ),
  atTerminal(
    "env-push/all-at-terminal-then-link",
    "scripts env push --all",
    [PICK_ALPHA, true],
    "With --all at a terminal nothing is asked about the file; the script picker and the link offer still run.",
    { files: { ".env": "FRESH=1\n" } },
  ),
  spawned(
    "env-pull/linked-gamma-empty-json",
    "scripts env pull --output json",
    "No variables under JSON: an empty array.",
    { files: LINKED_GAMMA },
  ),
  ...[
    "list",
    "pull",
    "push --all",
    "remove NAME --force",
    "set NAME value",
  ].map((command) =>
    spawned(
      `env-${command.split(" ")[0]}/no-id-logged-out`,
      `scripts env ${command}`,
      "Login is checked before the missing id.",
      // No .env on purpose: for `push`, the login is reported before the missing file.
      { auth: "none" },
    ),
  ),
  spawned(
    "env-push/secret-heuristic",
    `scripts env push --all --id ${GAMMA} --output json`,
    "Which names look like secrets: every word of the pattern, and the names that only resemble one.",
    {
      files: {
        ".env":
          "A_TOKEN=1\nA_SECRET=1\nA_PASSWORD=1\nA_PASSWD=1\nA_CREDENTIAL=1\nA_PRIVATE=1\nA_KEY=1\nKEY=1\nKEYBOARD=1\nMONKEY=1\nPLAIN=1\n",
      },
    },
  ),
  spawned(
    "env-set/conflict-ignores-case",
    `scripts env set mixed_case x --secret --id ${ALPHA}`,
    "The conflict check ignores case: a variable stored as `Mixed_Case` blocks the secret `MIXED_CASE`.",
  ),
  spawned(
    "env-push/conflict-ignores-case",
    `scripts env push --all --secrets MIXED_CASE --id ${ALPHA} --output json`,
    "The same in a push: skipped, not written.",
    { files: { ".env": "MIXED_CASE=1\n" } },
  ),
];
