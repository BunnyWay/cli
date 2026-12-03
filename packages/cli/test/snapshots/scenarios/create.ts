import { atTerminal, fault, LINKED_GAMMA, spawned } from "./helpers.ts";

/**
 * Not covered here, and why: a custom domain given at a terminal enters the
 * Bunny DNS lookup and the DNS wait, which query real resolvers. Those paths
 * are specified from `core/hostnames/flow.ts` and tested under a scripted
 * resolver when they are rewritten (plan 8.3).
 */
export const createScenarios = [
  spawned(
    "create/standalone",
    "scripts create my-script --type standalone",
    "A script with a linked pull zone is created and the directory linked; the deploy hint closes the output.",
  ),
  spawned(
    "create/standalone-json",
    "scripts create my-script --type standalone --output json",
    "Today's document prints `scriptType` as a number (D1 prints `type` as a word).",
    { declared: ["D1"] },
  ),
  spawned(
    "create/middleware-json",
    "scripts create my-middleware --type middleware --output json",
    "A middleware script.",
    { declared: ["D1"] },
  ),
  spawned(
    "create/name-from-directory",
    "scripts create --type standalone --output json",
    "Without a name the directory's name is used.",
    { cwd: "dir-named-script", declared: ["D1"] },
  ),
  spawned(
    "create/type-from-manifest",
    "scripts create my-script --output json",
    "Without --type the type remembered in the manifest is used.",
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
    "create/no-pull-zone-no-link",
    "scripts create my-script --type standalone --no-pull-zone --no-link --output json",
    "--no-pull-zone and --no-link: no zone asked for, no manifest written, `hostname: null`.",
    { declared: ["D1"] },
  ),
  spawned(
    "create/no-pull-zone-text",
    "scripts create my-script --type standalone --no-pull-zone",
    "Without a pull zone there is no hostname line.",
  ),
  spawned(
    "create/pull-zone-name",
    "scripts create my-script --type standalone --pull-zone-name custom-zone --output json",
    "--pull-zone-name is sent.",
    { declared: ["D1"] },
  ),
  spawned(
    "create/relinks-without-terminal",
    "scripts create my-script --type standalone --output json",
    "Without a terminal an existing link is replaced without a question.",
    { files: LINKED_GAMMA, declared: ["D1"] },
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
    "With valid flags the missing login is reported; no request, no manifest.",
    { auth: "none" },
  ),
  spawned(
    "create/name-taken-json",
    "scripts create alpha-standalone --type standalone --output json",
    "A 400 from the API: its message, `status` and `field`; no manifest.",
  ),
  spawned(
    "create/domain-json",
    "scripts create my-script --type standalone --domain https://Shop.Example.net/ --output json",
    "--domain under JSON: the hostname is normalised and added, and the CNAME target reported.",
    { declared: ["D1"] },
  ),
  spawned(
    "create/domain-fails-json",
    "scripts create my-script --type standalone --domain shop.example.com --output json",
    "A result with exit 1: the script is created and linked, the document carries `customDomainError`.",
    { declared: ["D1"] },
  ),
  spawned(
    "create/domain-text",
    "scripts create my-script --type standalone --domain shop.example.net",
    "--domain in text mode without a terminal: added, the CNAME to set and the SSL hint printed; no waiting.",
  ),
  spawned(
    "create/domain-text-no-link",
    "scripts create my-script --type standalone --domain shop.example.net --no-link",
    "Without a link the hints carry the script id.",
  ),
  spawned(
    "create/domain-fails-text",
    "scripts create my-script --type standalone --domain shop.example.com",
    "A domain that cannot be added in text mode: a warning with a retry hint, exit 0.",
  ),
  spawned(
    "create/server-error",
    "scripts create my-script --type standalone",
    "A 500 on creation: exit 1, no manifest.",
    { api: fault({ method: "POST", path: "/compute/script", status: 500 }) },
  ),
  spawned(
    "create/verbose-domain",
    "scripts create my-script --type standalone --domain shop.example.net --verbose --output json",
    "Both clients under --verbose: today the credential line prints once per client built.",
    { declared: ["D1"] },
  ),
  spawned(
    "create/through-symlink",
    "scripts create my-script --type standalone --output json",
    "Today `.bunny` as a link out of the project is written through (D13 refuses it).",
    {
      links: { ".bunny": "{SANDBOX}/outside" },
      outside: true,
      declared: ["D1", "D13"],
    },
  ),
  atTerminal(
    "create/type-asked",
    "scripts create my-script",
    [2, "", false],
    "At a terminal: the type is asked, the custom domain left blank, the browser offer declined.",
  ),
  atTerminal(
    "create/replace-link-declined",
    "scripts create my-script --type standalone",
    [false, "", false],
    "An existing link to another script: replacing it is offered, and declined.",
    { files: LINKED_GAMMA },
  ),
  atTerminal(
    "create/replace-link-accepted",
    "scripts create my-script --type standalone",
    [true, "", false],
    "The replacement accepted.",
    { files: LINKED_GAMMA },
  ),
  atTerminal(
    "create/browser-accepted",
    "scripts create my-script --type standalone",
    ["", true],
    "The browser offer accepted: the opener is started with the https URL.",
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
    { declared: ["D1"] },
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
    "The request body with the type remembered in the manifest, likewise.",
    {
      files: {
        ".bunny/script.json": {
          content: '{\n  "scriptType": 2\n}\n',
          mode: 0o600,
        },
      },
    },
  ),
];
