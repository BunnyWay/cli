import { CANCEL } from "../harness/scenario.ts";
import {
  atTerminal,
  creation,
  fault,
  INIT_DEFAULTS_CONFIG,
  LINKED_GAMMA,
  spawned,
} from "./helpers.ts";

/**
 * A custom domain given at a terminal enters the Bunny DNS lookup: the
 * account's DNS zones, read from the fake, then the nameserver check, whose
 * name lookups the guard refuses (they are in the feature snapshot). Each
 * such scenario declines the wait.
 *
 * Not covered here, and why: the wait itself asks real resolvers through
 * functions the guard does not see. It is tested under a scripted resolver
 * and `TestClock`, in `commands/scripts/domains/flow.test.ts` and
 * `commands/scripts/create.test.ts`.
 */
/** A created script as the API answers it, without a pull zone. Ids from 9001 are the fake's next ones. */
const CREATED = {
  Id: 9001,
  Name: "my-script",
  LastModified: "2026-03-05T10:20:30.1234567Z",
  ScriptType: 1,
  CurrentReleaseId: -1,
  EdgeScriptVariables: [],
  Deleted: false,
  LinkedPullZones: [],
  Integration: null,
  DefaultHostname: null,
  SystemHostname: null,
  DeploymentKey: "CANARY-deployment-key-do-not-print",
  RepositoryId: null,
  IntegrationId: null,
  MonthlyCost: 0,
  MonthlyRequestCount: 0,
  MonthlyCpuTime: 0,
};

/** The zone the fake makes for the first script created: its id follows the script's. */
const NEW_ZONE = "/pullzone/9002";

/** A `bunny.jsonc` whose `scripts` section is `scripts`, as JSON text. */
const config = (scripts: string): string =>
  `{\n  "version": "2026-05-11",\n  "scripts": ${scripts}\n}\n`;
/** A section that names no script. Its name and type are not what most scenarios ask for with their flags: the flags win, the section keeps its values, and a warning says so for each. */
const NO_ID = {
  "bunny.jsonc": config(
    '{\n    "name": "site",\n    "type": "middleware",\n    "main": "dist/index.js"\n  }',
  ),
};
/** A `bunny.jsonc` that holds an app and no `scripts` section, with a comment of its own. */
const APPS_ONLY = {
  "bunny.jsonc":
    '{\n  // the app this directory deploys\n  "version": "2026-05-11",\n  "app": {\n    "name": "shop",\n    "containers": {}\n  }\n}\n',
};

export const createScenarios = [
  spawned(
    "create/after-init",
    "scripts create",
    "In a project `init` made (seeded with the `bunny.jsonc` `init/defaults` records): the script is named after the directory `init` was given, with its type, and the section gains the id and the zone.",
    { files: { "bunny.jsonc": INIT_DEFAULTS_CONFIG } },
  ),
  spawned(
    "create/after-init-json",
    "scripts create --output json",
    "The same under JSON.",
    { files: { "bunny.jsonc": INIT_DEFAULTS_CONFIG } },
  ),
  spawned(
    "create/standalone",
    "scripts create my-script --type standalone",
    "In an empty directory: a script with a linked pull zone is created and recorded in a new `bunny.jsonc` (`$schema`, `version`, and a `scripts` section with the id, the name, the type and the zone); one line says the file was written, and the deploy hint closes the output. No link file is written.",
  ),
  spawned(
    "create/standalone-json",
    "scripts create my-script --type standalone --output json",
    "The same under JSON. The document: `Type` is the kind as a word (D1); before the move, `scriptType` as a number. `Linked` is true: this directory is the script's project, by its new `bunny.jsonc`. The line on the file is on stderr.",
    { declared: ["D1", "D20"] },
  ),
  spawned(
    "create/middleware-json",
    "scripts create my-middleware --type middleware --output json",
    "A middleware script.",
    { declared: ["D1", "D20"] },
  ),
  spawned(
    "create/name-from-directory",
    "scripts create --type standalone --output json",
    "Without a name the directory's name is used.",
    { cwd: "dir-named-script", declared: ["D1", "D20"] },
  ),
  spawned(
    "create/type-from-manifest",
    "scripts create my-script --output json",
    "The project `init` leaves: without --type the type remembered in the link file is used, the new `bunny.jsonc` holds it as a word, and the link file, which names no script, is removed.",
    {
      files: {
        ".bunny/script.json": {
          content: '{\n  "scriptType": 2\n}\n',
          mode: 0o600,
        },
      },
      declared: ["D1", "D20"],
    },
  ),
  spawned(
    "create/no-pull-zone-no-link",
    "scripts create my-script --type standalone --no-pull-zone --no-link --output json",
    "--no-pull-zone and --no-link: no zone asked for, no `bunny.jsonc` written, `Hostname: null`, `Linked: false`.",
    { declared: ["D1"] },
  ),
  spawned(
    "create/no-pull-zone-text",
    "scripts create my-script --type standalone --no-pull-zone",
    "Without a pull zone there is no hostname line, and the new `bunny.jsonc` has no `pullZones` key.",
  ),
  spawned(
    "create/pull-zone-name",
    "scripts create my-script --type standalone --pull-zone-name custom-zone --output json",
    "--pull-zone-name is sent.",
    { declared: ["D1", "D20"] },
  ),
  spawned(
    "create/relinks-without-terminal",
    "scripts create my-script --type standalone --output json",
    "A directory linked to another script, under JSON: the command refuses before anything is sent, with an error and a hint; the link is as it was. Until 2026-12-04 the link was replaced without a question, and the scenario printed the document.",
    { files: LINKED_GAMMA },
  ),
  spawned(
    "create/no-type-logged-out",
    "scripts create my-script",
    "The type is required before the login is checked.",
    { auth: "none" },
  ),
  spawned(
    "create/no-type-json",
    "scripts create my-script --output json",
    "The same under JSON: an error with a hint naming --type, no request.",
  ),
  spawned(
    "create/invalid-type",
    "scripts create my-script --type worker",
    "A type outside the choices is a usage error.",
  ),
  spawned(
    "create/domain-needs-pull-zone-logged-out",
    "scripts create my-script --type standalone --domain shop.example.net --no-pull-zone",
    "--domain with --no-pull-zone is refused before the login is checked.",
    { auth: "none" },
  ),
  spawned(
    "create/logged-out",
    "scripts create my-script --type standalone",
    "With valid flags, in a directory that can take the record, the missing login is reported; no request, no file.",
    { auth: "none" },
  ),
  spawned(
    "create/name-taken-json",
    "scripts create alpha-standalone --type standalone --no-pull-zone --output json",
    "A name already in use is not refused: a second script of that name is created, and recorded in the directory's new `bunny.jsonc`. Run with --no-pull-zone because that is what was recorded: a second creation without a pull zone answers 201; with one it has not been recorded. Until 2026-11-24 the fake answered 400 here, a refusal the API does not give (D20).",
    { declared: ["D1", "D20"] },
  ),
  spawned(
    "create/refused-json",
    "scripts create my-script --type standalone --output json",
    "A creation the API refuses with a 400 and its error body: the message, `status` and `field`; exit 1, no file. A creation the API refused created nothing, and no warning says it may have. The refusal is a fault: no refusal of a creation has been recorded.",
    {
      api: fault({
        method: "POST",
        path: "/compute/script",
        status: 400,
        body: {
          ErrorKey: "script.name_invalid",
          Field: "Name",
          Message: "The script name is invalid.",
        },
      }),
    },
  ),
  spawned(
    "create/domain-json",
    "scripts create my-script --type standalone --domain https://Shop.Example.net/ --output json",
    "--domain under JSON: the hostname is normalised and added, and the CNAME target reported.",
    { declared: ["D1", "D20"] },
  ),
  spawned(
    "create/domain-fails-json",
    "scripts create my-script --type standalone --domain shop.example.com --output json",
    "A result with exit 1: the script is created and recorded in `bunny.jsonc`, the document carries `CustomDomainError`.",
    { declared: ["D1", "D20"] },
  ),
  spawned(
    "create/domain-text",
    "scripts create my-script --type standalone --domain shop.example.net",
    "--domain in text mode without a terminal: added, the CNAME to set and the SSL hint printed; no waiting.",
  ),
  spawned(
    "create/domain-text-no-link",
    "scripts create my-script --type standalone --domain shop.example.net --no-link",
    "With `--no-link` no `bunny.jsonc` is written, and the hints carry the script id.",
  ),
  spawned(
    "create/domain-fails-text",
    "scripts create my-script --type standalone --domain shop.example.com",
    "A domain that cannot be added in text mode: a warning with a retry hint, exit 0.",
  ),
  spawned(
    "create/server-error",
    "scripts create my-script --type standalone",
    "A 500 on creation: exit 1, no file, and a warning that the script may have been created all the same.",
    { api: fault({ method: "POST", path: "/compute/script", status: 500 }) },
  ),
  spawned(
    "create/verbose-domain",
    "scripts create my-script --type standalone --domain shop.example.net --verbose --output json",
    "Under --verbose with a custom domain: one credential line. Before the move there were two, one per client built.",
    { declared: ["D1", "D20"] },
  ),
  spawned(
    "create/through-symlink",
    "scripts create my-script --type standalone --output json",
    "`.bunny` as a link out of the project: no link file is written any more, so nothing is refused. The script is created and recorded in `bunny.jsonc`, the document is printed, and nothing is made where the link leads. No link file was read there, so no removal is attempted and no warning is printed. Until 2026-12-04 the link file was refused after the creation and the scenario printed an error.",
    {
      links: { ".bunny": "{SANDBOX}/outside" },
      outside: true,
      // It prints the document again. Its target, removed on 2026-11-27 because no run could reach it, is not restored: a target pins the old command's document, and the old command never reached this one. It has a `NO_TARGET` entry instead.
      declared: ["D1"],
    },
  ),
  spawned(
    "create/type-twice",
    "scripts create my-script --type standalone --type standalone --output json",
    "`--type` given twice is refused by name, and nothing is sent. Until slice D the list named no type: the link file's was taken (middleware here), or the command asked. Recorded after that change only.",
    { files: { ".bunny/script.json": '{ "scriptType": 2 }\n' } },
  ),
  spawned(
    "create/state-directory-is-a-file",
    "scripts create my-script --type standalone --output json",
    "`.bunny` is a file: no link file is written any more, so nothing fails. The script is created and recorded in `bunny.jsonc`, and the document is printed. Until 2026-12-04 the link file could not be written and the scenario printed an error, exit 1.",
    { files: { ".bunny": "a file" }, declared: ["D1"] },
  ),
  spawned(
    "create/link-file-is-a-directory",
    "scripts create my-script --type standalone --output json",
    "`.bunny/script.json` is a directory: the link cannot be read, so whether it names a script is not known, and the command refuses before anything is sent, exit 1, with a hint to remove it. Recorded after the move only.",
    { files: { ".bunny/script.json/inside": "" } },
  ),
  atTerminal(
    "create/type-asked",
    "scripts create my-script",
    ["middleware", "", false],
    "At a terminal: the type is asked, the custom domain left blank, the browser offer declined. The scripted answer is the kind's word (D28): the question's values were the API's numbers, and the answer `2`.",
    { declared: ["D28"] },
  ),
  atTerminal(
    "create/replace-link-declined",
    "scripts create my-script --type standalone",
    [],
    "An existing link to another script, at a terminal: the command refuses before anything is asked or sent, and the link is as it was. Until 2026-12-04 replacing the link was offered after the creation, and declined here.",
    { files: LINKED_GAMMA },
  ),
  atTerminal(
    "create/replace-link-accepted",
    "scripts create my-script --type standalone",
    [],
    "The same: no question is asked, so there is nothing to accept. Until 2026-12-04 the replacement was offered and accepted here.",
    { files: LINKED_GAMMA },
  ),
  atTerminal(
    "create/browser-accepted",
    "scripts create my-script --type standalone",
    ["", true],
    "The browser offer accepted: the opener is started with the https URL, and without the CLI's credentials in its environment (D12). Before the move it was given the API key.",
    { declared: ["D12", "D20"] },
  ),
  atTerminal(
    "create/no-pull-zone-at-terminal",
    "scripts create my-script --type standalone --no-pull-zone",
    [],
    "Without a pull zone nothing is asked.",
  ),
  atTerminal(
    "create/json-at-terminal",
    "scripts create my-script --type standalone --output json",
    [],
    "Under JSON nothing is asked even at a terminal.",
    { declared: ["D1", "D20"] },
  ),
  spawned(
    "create/pull-zone-name-text",
    "scripts create my-script --type standalone --pull-zone-name custom-zone",
    "The request body with --pull-zone-name, in a snapshot no declared change exempts.",
  ),
  spawned(
    "create/name-from-directory-text",
    "scripts create --type middleware",
    "The request body with the directory's name and the middleware type, likewise.",
    { cwd: "dir-named-script" },
  ),
  spawned(
    "create/type-from-manifest-text",
    "scripts create my-script",
    "The request body with the type remembered in the link file, likewise.",
    {
      files: {
        ".bunny/script.json": {
          content: '{\n  "scriptType": 2\n}\n',
          mode: 0o600,
        },
      },
    },
  ),
  // `create` on Effect: each scenario below was recorded on the old command first, unless its description says it was recorded after the move only.
  spawned(
    "create/empty-name-logged-out",
    ["scripts", "create", "", "--type", "standalone"],
    "An empty name is refused before the login is checked.",
    { auth: "none" },
  ),
  spawned(
    "create/answer-drift",
    "scripts create my-script --type standalone",
    "The creation answers 201 with a script that has no name: the script may exist and cannot be read, so the command fails saying so, with how to check, and records nothing (D16); a warning says the same before the error. Before the move the name asked for stood in for the missing one and the command went on.",
    {
      api: creation({ status: 201, body: { ...CREATED, Name: undefined } }),
      declared: ["D16"],
    },
  ),
  spawned(
    "create/answer-drift-json",
    "scripts create my-script --type standalone --output json",
    "The same under JSON: an error and a hint, no status, exit 1 (D16). Before the move, the document and exit 0.",
    {
      api: creation({ status: 201, body: { ...CREATED, Name: undefined } }),
      declared: ["D16"],
    },
  ),
  spawned(
    "create/answer-broken-json",
    "scripts create my-script --type standalone --verbose --output json",
    "The creation answers 201 with JSON cut short, under --verbose and JSON: the same failure, which quotes none of it, exit 1 (D16, D19). Before the move, the runtime's parse error and exit 2.",
    {
      api: creation({
        status: 201,
        body: '{"Id":9001,"Name":"my-script","DeploymentKey":"CANARY-deployment-key-do-not-print","Sc',
        contentType: "application/json",
      }),
      declared: ["D16", "D19"],
    },
  ),
  spawned(
    "create/answer-text",
    "scripts create my-script --type standalone",
    "The creation answers 201 with a page of text: the same failure (D16). Before the move, the old client's sentence quoting the page.",
    {
      api: creation({
        status: 201,
        body: "<html>CANARY-proxy-page</html>",
        contentType: "text/html",
      }),
      declared: ["D16"],
    },
  ),
  spawned(
    "create/answer-text-json",
    "scripts create my-script --type standalone --output json",
    "The same under JSON: a `hint` and no `status` (D16). Before the move, `status: 201`.",
    {
      api: creation({
        status: 201,
        body: "<html>CANARY-proxy-page</html>",
        contentType: "text/html",
      }),
      declared: ["D16"],
    },
  ),
  spawned(
    "create/answer-key-of-wrong-kind-verbose",
    "scripts create my-script --type standalone --verbose --output json",
    "The creation answers 201 with a deployment key that is an object holding the key: the answer cannot be read, and neither the error nor the --verbose trace prints the key. Recorded after the move only.",
    {
      api: creation({
        status: 201,
        body: {
          ...CREATED,
          DeploymentKey: { nested: "CANARY-deployment-key-do-not-print" },
        },
      }),
      declared: ["D16"],
    },
  ),
  spawned(
    "create/answer-200-unread-verbose",
    "scripts create my-script --type standalone --verbose --output json",
    "The creation answers 200, a status the spec does not declare, with a body that is no script and holds the key: the answer cannot be read; the error prints nothing of it, and the --verbose trace prints the body with the key redacted. Recorded after the move only.",
    {
      api: creation({
        status: 200,
        // The key under its own name, in a body that is no script: under another name the trace could not know it for a key.
        body: {
          Id: "not a number",
          DeploymentKey: "CANARY-deployment-key-do-not-print",
        },
      }),
      declared: ["D16"],
    },
  ),
  spawned(
    "create/answer-200-json",
    "scripts create my-script --type standalone --no-link --output json",
    "The creation answers 200, a success status the spec does not declare, with a script: it is read, before the move and after it.",
    { api: creation({ status: 200, body: CREATED }), declared: ["D1"] },
  ),
  spawned(
    "create/answer-without-id-json",
    "scripts create my-script --type standalone --no-link --output json",
    "The creation answers 201 with a body that has no id: the script may exist and cannot be read (D16). Before the move, `Failed to create Edge Script.`.",
    {
      api: creation({ status: 201, body: { ...CREATED, Id: undefined } }),
      declared: ["D16"],
    },
  ),
  spawned(
    "create/domain-no-zone",
    "scripts create my-script --type standalone --domain shop.example.net",
    "--domain on a script the API gave no pull zone: one warning, and the deploy hint.",
    { api: creation({ status: 201, body: CREATED }) },
  ),
  spawned(
    "create/domain-no-zone-json",
    "scripts create my-script --type standalone --domain shop.example.net --output json",
    "The same under JSON: `CustomDomain: null`, no error key, exit 0.",
    { api: creation({ status: 201, body: CREATED }), declared: ["D1"] },
  ),
  spawned(
    "create/domain-add-500-json",
    "scripts create my-script --type standalone --domain shop.example.net --output json",
    "--domain under JSON with the add answering 500: the script is created and recorded in `bunny.jsonc`, `CustomDomainError` is the API's sentence, exit 1.",
    {
      api: fault({ method: "POST", path: /\/addHostname$/, status: 500 }),
      declared: ["D1"],
    },
  ),
  spawned(
    "create/domain-add-500",
    "scripts create my-script --type standalone --domain shop.example.net",
    "The same in text: a warning with a retry hint, exit 0.",
    { api: fault({ method: "POST", path: /\/addHostname$/, status: 500 }) },
  ),
  spawned(
    "create/domain-zone-unread-json",
    "scripts create my-script --type standalone --domain shop.example.net --output json",
    "--domain under JSON where the add works and the new zone cannot be read afterwards: `CustomDomainError` says the domain was added and the zone could not be read, exit 1 (D27). Before the move it was the read's sentence alone, as if the add had failed.",
    {
      api: fault({ method: "GET", path: NEW_ZONE, status: 500 }),
      declared: ["D1", "D27"],
    },
  ),
  spawned(
    "create/domain-zone-unread",
    "scripts create my-script --type standalone --domain shop.example.net",
    "The same in text: the warning says the domain was added, exit 0. Before the move it read `Couldn't add …`.",
    { api: fault({ method: "GET", path: NEW_ZONE, status: 500 }) },
  ),
  spawned(
    "create/domain-add-text-answer-json",
    "scripts create my-script --type standalone --domain shop.example.net --output json",
    "--domain under JSON with the add answered 200 with a page of text: not the API's yes; `CustomDomainError` is the family's sentence for an answer it cannot read (D16). Before the move, the old client's sentence quoting the page.",
    {
      api: fault({
        method: "POST",
        path: /\/addHostname$/,
        status: 200,
        body: "<html>CANARY-proxy-page</html>",
        contentType: "text/html",
      }),
      declared: ["D1", "D16"],
    },
  ),
  spawned(
    "create/no-domain",
    "scripts create my-script --type standalone --no-domain",
    "--no-domain is no domain: the script is created as without the flag. Recorded after the move only.",
  ),
  spawned(
    "create/no-pull-zone-name",
    "scripts create my-script --type standalone --no-pull-zone-name",
    "--no-pull-zone-name is no name for the pull zone: the script is created as without the flag. Recorded after the move only.",
  ),
  spawned(
    "create/no-name-logged-out",
    "scripts create --no-name --type standalone",
    "--no-name gives no name: the name is required, before the login is checked. Recorded after the move only.",
    { auth: "none" },
  ),
  spawned(
    "create/domain-twice",
    "scripts create my-script --type standalone --domain a.example.net --domain b.example.net",
    "--domain given twice is refused by name before anything is sent, exit 1. Before the move it was an unexpected error, exit 2. Recorded after the move only.",
  ),
  spawned(
    "create/zone-name-without-zone-json",
    "scripts create my-script --type standalone --pull-zone-name custom-zone --no-pull-zone --no-link --output json",
    "--pull-zone-name with --no-pull-zone: no pull zone is asked for, and no name for one is sent. Before the move the name was sent all the same, beside `CreateLinkedPullZone: false`. Recorded after the move only.",
    { declared: ["D1"] },
  ),
  spawned(
    "create/domain-zone-drift-json",
    "scripts create my-script --type standalone --domain shop.example.net --output json",
    "--domain under JSON where the add works and the new zone's answer does not decode (a hostname without an id): `CustomDomainError` says the domain was added and the zone could not be read, exit 1 (D16, D27). Before the move the document held the custom domain, with a null CNAME target, and the exit code was 0. Recorded after the move only.",
    {
      api: fault({
        method: "GET",
        path: NEW_ZONE,
        status: 200,
        body: {
          Id: 9002,
          Name: "my-script-zone",
          Hostnames: [{ Value: "my-script-zone.b-cdn.test" }],
        },
      }),
      declared: ["D1", "D16", "D27"],
    },
  ),
  atTerminal(
    "create/domain-json-at-terminal",
    "scripts create my-script --type standalone --domain shop.example.net --output json",
    [],
    "--domain under JSON at a terminal: added and nothing more; nobody is asked and Bunny DNS is not looked at.",
    { declared: ["D1"] },
  ),
  atTerminal(
    "create/domain-at-terminal-wait-declined",
    "scripts create my-script --type standalone --domain shop.example.net",
    [false, false],
    "--domain at a terminal: added, Bunny DNS looked at (the account's zones, then the nameservers, whose lookups the guard refuses), the CNAME with `->`, the offer to wait declined, then the browser offer declined.",
  ),
  atTerminal(
    "create/domain-typed-wait-declined",
    "scripts create my-script --type standalone",
    [" https://Shop.Example.net/ ", false, false],
    "The custom domain typed at the question, with a scheme, a slash and spaces: those are dropped, and the domain is set up with its capitals as typed.",
  ),
  atTerminal(
    "create/domain-fails-at-terminal",
    "scripts create my-script --type standalone --domain shop.example.com",
    [false],
    "A domain that cannot be added, at a terminal: the warning and the retry hint end the setup; the browser is still offered for the script's own address.",
  ),
  atTerminal(
    "create/type-cancelled",
    "scripts create my-script",
    [CANCEL],
    "The type question cancelled: the type is required, nothing is created.",
  ),
  atTerminal(
    "create/domain-cancelled",
    "scripts create my-script --type standalone",
    [CANCEL, false],
    "The custom-domain question cancelled: a blank answer; the command goes on to the browser offer, exit 0.",
  ),
  atTerminal(
    "create/replace-link-cancelled",
    "scripts create my-script --type standalone",
    [],
    "The same again: until 2026-12-04 the replace-link question was cancelled here.",
    { files: LINKED_GAMMA },
  ),
  atTerminal(
    "create/no-link-at-terminal",
    "scripts create my-script --type standalone --no-link",
    ["", false],
    "--no-link at a terminal in a directory linked to another script: the directory is not judged, the script is created, and the link is left as it was.",
    { files: LINKED_GAMMA },
  ),
  atTerminal(
    "create/domain-no-zone-at-terminal",
    "scripts create my-script --type standalone --domain shop.example.net",
    [],
    "--domain at a terminal on a script the API gave no pull zone: the warning, nothing asked, and the deploy hint in place of the browser offer.",
    { api: creation({ status: 201, body: CREATED }) },
  ),
  spawned(
    "create/linked-elsewhere-text",
    "scripts create my-script --type standalone",
    "A directory linked to another script, in text: the refusal names the script and the link file, never the name the link holds, and the hint gives the two ways out.",
    { files: LINKED_GAMMA },
  ),
  spawned(
    "create/link-with-text-id",
    "scripts create my-script --output json",
    "A link file whose id is a number as text names that script, as it does for every other command: the directory is another script's and the command refuses. Until 2026-12-04 it failed on the type, since a kind written as text is not a remembered kind; the two errors have the same keys, so only the presentation shows which one it is.",
    {
      files: {
        ".bunny/script.json": {
          content: '{ "id": "1003", "name": 7, "scriptType": "2" }\n',
          mode: 0o600,
        },
      },
    },
  ),
  spawned(
    "create/link-not-json",
    "scripts create my-script --type middleware --output json",
    "A link file that is not JSON is no link: the flag's kind is used, the script is recorded in `bunny.jsonc`, and the file, which names no script, is removed.",
    {
      files: {
        ".bunny/script.json": { content: "not json\n", mode: 0o600 },
      },
      declared: ["D1"],
    },
  ),
  // `create` beside a `bunny.jsonc`. Each scenario below was recorded first on the command that did not read the file, then on the one that wrote the id and the zone to a section with no id and the link file beside it. Since 2026-12-04 the file is the only record: all but `config-no-id-no-link` moved.
  spawned(
    "create/config-no-id",
    "scripts create my-script --type standalone",
    "The working directory's `bunny.jsonc` has a `scripts` section with no id: the script's id and its linked pull zone are written to it in one write, with one line on stderr, and no link file is written. The flags give another name and another type than the section's: the script is created as the flags say, the section keeps its `name` and `type`, and a warning says so for each.",
    { files: NO_ID },
  ),
  spawned(
    "create/config-no-id-no-pull-zone",
    "scripts create my-script --type standalone --no-pull-zone",
    "The same with `--no-pull-zone`: the id alone is written, and no `pullZones` key.",
    { files: NO_ID },
  ),
  spawned(
    "create/config-no-id-json",
    "scripts create my-script --type standalone --output json",
    "The same under JSON: the line and the two warnings are on stderr, and the document has no key for the file.",
    { files: NO_ID },
  ),
  spawned(
    "create/config-no-id-no-link",
    "scripts create my-script --type standalone --no-link",
    "With `--no-link` the script is not recorded here: `bunny.jsonc` is neither read nor written.",
    { files: NO_ID },
  ),
  atTerminal(
    "create/config-no-id-linked-elsewhere-at-terminal",
    "scripts create my-script --type standalone",
    [],
    "A link to another script beside a section with no id, at a terminal: the link beside the file counts, and the command refuses before anything is asked or sent. `bunny.jsonc` and the link are as they were.",
    { files: { ...NO_ID, ...LINKED_GAMMA } },
  ),
  atTerminal(
    "create/config-no-id-linked-elsewhere-explicit-link",
    "scripts create my-script --type standalone --link",
    [],
    "The same with an explicit `--link`: the flag changes nothing, and the command refuses before anything is asked or sent.",
    { files: { ...NO_ID, ...LINKED_GAMMA } },
  ),
  spawned(
    "create/config-with-id",
    "scripts create my-script --type standalone",
    "A section that names a script already: the directory is that script's, and the command refuses before anything is sent. The file is as it was.",
    {
      files: {
        "bunny.jsonc": config(
          '{\n    "id": 1003,\n    "main": "dist/index.js"\n  }',
        ),
      },
    },
  ),
  spawned(
    "create/config-no-section",
    "scripts create my-script --type standalone",
    "A `bunny.jsonc` with a `version` this CLI knows and no `scripts` section: the section is added, and the rest of the file is as it was.",
    { files: { "bunny.jsonc": '{\n  "version": "2026-05-11"\n}\n' } },
  ),
  spawned(
    "create/config-broken",
    "scripts create my-script --type standalone",
    "A `bunny.jsonc` that does not decode: the command refuses before anything is sent, in the family's sentence for such a file, with its issue and the two ways out.",
    { files: { "bunny.jsonc": '{\n  "scripts": \n' } },
  ),
  spawned(
    "create/config-above-only",
    "scripts create my-script --type standalone",
    "The section with no id is in the directory above only: it is not this directory's file, and is left as it is. A `bunny.jsonc` is made here, and a warning says the one above is no longer used from this directory.",
    { files: NO_ID, cwd: "app" },
  ),
  spawned(
    "create/config-comment-after-last-key",
    "scripts create my-script --type standalone",
    "A comment follows the section's last key, with no comma after the key: the file can take `scripts.id` and cannot take `pullZones`, which this run would write. The command refuses before anything is sent; with `--no-pull-zone` it would not.",
    {
      files: {
        "bunny.jsonc": config(
          '{\n    "name": "site",\n    "main": "dist/index.js" // the built file\n  }',
        ),
      },
    },
  ),
  spawned(
    "create/config-unreadable-here",
    "scripts create my-script --type standalone",
    "`bunny.jsonc` in the working directory is a directory: it cannot be read, and the command refuses before anything is sent.",
    { files: { "bunny.jsonc/inside": "" } },
  ),
  spawned(
    "create/config-unreadable-above",
    "scripts create my-script --type standalone",
    "`bunny.jsonc` in the directory above is a directory: it refuses nothing and nothing is said of it. A `bunny.jsonc` is made here.",
    { files: { "bunny.jsonc/inside": "" }, cwd: "app" },
  ),
  spawned(
    "create/config-no-id-state-directory-is-a-file",
    "scripts create my-script --type standalone --output json",
    "The twin of `create/state-directory-is-a-file` beside a section with no id: `.bunny` is a file, which holds no link, so nothing is refused. The id and the zone are written to the section, and the document is printed. Until 2026-12-04 the link file could not be written and the scenario printed an error, exit 1.",
    { files: { ...NO_ID, ".bunny": "a file" }, declared: ["D1"] },
  ),
  spawned(
    "create/config-no-id-state-directory-is-a-file-text",
    "scripts create my-script --type standalone",
    "The same in text.",
    { files: { ...NO_ID, ".bunny": "a file" } },
  ),
  spawned(
    "create/config-with-id-state-directory-is-a-file",
    "scripts create my-script --type standalone --output json",
    "The same beside a section that names a script already: the command refuses before anything is sent, as `create/config-with-id`, and nothing is created. Until 2026-12-04 the script was created first.",
    {
      files: {
        "bunny.jsonc": config(
          '{\n    "id": 1003,\n    "main": "dist/index.js"\n  }',
        ),
        ".bunny": "a file",
      },
    },
  ),
  // `create` records in `bunny.jsonc`, and refuses before anything is asked or sent where it cannot. Each scenario below was recorded first on the command that wrote the link file, on `23d5782`.
  spawned(
    "create/config-apps-only",
    "scripts create my-script --type standalone",
    "A `bunny.jsonc` with an `app` block, a comment and no `scripts` section: the section is added as the root's last key, and every byte that was there is as it was.",
    { files: APPS_ONLY },
  ),
  spawned(
    "create/config-defaults",
    "scripts create",
    "No name and no `--type` beside a section that gives both: the script is created under the section's `name` with its `type`, one line on stderr says which file gave them, and the section gains the id and the zone alone.",
    { files: NO_ID },
  ),
  spawned(
    "create/config-defaults-json",
    "scripts create --output json",
    "The same under JSON: the section's `type` stands for `--type`, so the type is not required; the line naming the file is on stderr.",
    { files: NO_ID, declared: ["D1"] },
  ),
  spawned(
    "create/type-from-manifest-no-link-json",
    "scripts create my-script --no-link --output json",
    "The project `init` leaves, with `--no-link`: the link file is still read for the type alone, no `bunny.jsonc` is written and the link file stays as it was.",
    {
      files: {
        ".bunny/script.json": {
          content: '{\n  "scriptType": 2\n}\n',
          mode: 0o600,
        },
      },
      declared: ["D1"],
    },
  ),
  spawned(
    "create/link-above",
    "scripts create my-script --type standalone",
    "No `bunny.jsonc` here and a link to another script in the directory above: that link counts for this directory, and the command refuses before anything is sent.",
    { files: LINKED_GAMMA, cwd: "app" },
  ),
  spawned(
    "create/link-above-section-here",
    "scripts create my-script --type standalone",
    "The same link above, and a `bunny.jsonc` here with a section that names no script: only a link beside that file counts, so the script is created and recorded in the section; the link above is left as it was.",
    {
      files: { ...LINKED_GAMMA, "app/bunny.jsonc": NO_ID["bunny.jsonc"] },
      cwd: "app",
    },
  ),
  // Added in the review of the implementation (2026-12-04), and recorded first on `23d5782` as the others here were.
  spawned(
    "create/config-no-id-type-only-link",
    "scripts create my-script",
    "The project `init` leaves, with a `scripts` section added by hand that names no script and gives no type: the type-only link beside the section gives the type, the id, the name, the type and the zone are written to the section, and the link file, which names no script, is removed. No `--type` is needed.",
    {
      files: {
        "bunny.jsonc": config('{\n    "main": "dist/index.js"\n  }'),
        ".bunny/script.json": {
          content: '{\n  "scriptType": 2\n}\n',
          mode: 0o600,
        },
      },
    },
  ),
  spawned(
    "create/refused-linked-elsewhere-logged-out",
    "scripts create my-script",
    "A directory linked to another script, logged out: the refusal comes before the login is checked. No request, and the link file is as it was.",
    { files: LINKED_GAMMA, auth: "none" },
  ),
  spawned(
    "create/refused-link-unreadable-logged-out",
    "scripts create my-script",
    "A link file that is a directory, logged out and with no `--type`: the refusal comes before the type is required and before the login is checked. No request, and nothing is changed. It cannot be read, so whether it names a script is not known.",
    { files: { ".bunny/script.json/inside": "" }, auth: "none" },
  ),
  spawned(
    "create/refused-link-beside-section-logged-out",
    "scripts create my-script",
    "A link file beside a section that is a symbolic link, likewise: beside a section only a plain file is read.",
    {
      files: { ...NO_ID, "kept/script.json": '{ "id": 1003 }\n' },
      links: { ".bunny/script.json": "../kept/script.json" },
      auth: "none",
    },
  ),
  spawned(
    "create/refused-state-directory-link-logged-out",
    "scripts create my-script",
    "`.bunny` beside a section is a symbolic link, likewise: the hint names the directory, since removing the link file would change nothing.",
    {
      files: { ...NO_ID, "kept/script.json": '{ "id": 1003 }\n' },
      links: { ".bunny": "kept" },
      auth: "none",
    },
  ),
  spawned(
    "create/refused-config-unreadable-logged-out",
    "scripts create my-script",
    "`bunny.jsonc` here is a directory, likewise.",
    { files: { "bunny.jsonc/inside": "" }, auth: "none" },
  ),
  spawned(
    "create/refused-config-blank-logged-out",
    "scripts create my-script",
    "`bunny.jsonc` here holds a comment and nothing else, likewise.",
    { files: { "bunny.jsonc": "// nothing yet\n" }, auth: "none" },
  ),
  spawned(
    "create/refused-config-not-json-logged-out",
    "scripts create my-script",
    "`bunny.jsonc` here is cut short, likewise.",
    { files: { "bunny.jsonc": '{\n  "scripts": \n' }, auth: "none" },
  ),
  spawned(
    "create/refused-section-invalid-logged-out",
    "scripts create my-script",
    "A section that does not decode, likewise: its issues are listed, then what to do.",
    {
      files: {
        "bunny.jsonc": config('{\n    "main": 7,\n    "colour": "red"\n  }'),
      },
      auth: "none",
    },
  ),
  spawned(
    "create/refused-names-a-script-logged-out",
    "scripts create my-script",
    "A section that names a script already, likewise.",
    {
      files: {
        "bunny.jsonc": config(
          '{\n    "id": 1003,\n    "main": "dist/index.js"\n  }',
        ),
      },
      auth: "none",
    },
  ),
  spawned(
    "create/refused-no-version-logged-out",
    "scripts create my-script",
    "A `bunny.jsonc` with no section and no `version`, likewise: the hint gives the version to set.",
    {
      files: { "bunny.jsonc": '{\n  // a site\n  "sites": {}\n}\n' },
      auth: "none",
    },
  ),
  spawned(
    "create/refused-unknown-version-logged-out",
    "scripts create my-script",
    "A `bunny.jsonc` with no section and a `version` this CLI does not know, likewise: the version is someone else's and is not changed.",
    {
      files: { "bunny.jsonc": '{\n  "version": "2999-01-01"\n}\n' },
      auth: "none",
    },
  ),
  spawned(
    "create/refused-comment-in-the-way-logged-out",
    "scripts create my-script",
    "A `bunny.jsonc` with no section, in which a comment follows the last key: the section cannot be placed, likewise.",
    {
      files: { "bunny.jsonc": '{\n  "version": "2026-05-11" // pinned\n}\n' },
      auth: "none",
    },
  ),
];
