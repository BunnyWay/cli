import { spawned } from "./helpers.ts";

const COMMANDS = [
  "",
  "create",
  "delete",
  "deploy",
  "deployments",
  "deployments list",
  "deployments publish",
  "docs",
  "domains",
  "domains add",
  "domains list",
  "domains remove",
  "domains ssl",
  "env",
  "env list",
  "env pull",
  "env push",
  "env remove",
  "env set",
  "init",
  "link",
  "list",
  "show",
  "stats",
];

/** `--help` of every scripting command: an option's order, default or wording changes only here. */
export const helpScenarios = [
  ...COMMANDS.map((command) =>
    spawned(
      `help/scripts${command ? `-${command.replaceAll(" ", "-")}` : ""}`,
      `scripts ${command} --help`,
      `The help text of \`bunny scripts${command ? ` ${command}` : ""}\`.`,
      { auth: "none" },
    ),
  ),
  spawned(
    "help/scripts-bare",
    "scripts",
    "The bare namespace prints its help.",
    { auth: "none" },
  ),
  spawned(
    "help/scripts-unknown-subcommand",
    "scripts lst",
    "A mistyped subcommand: what was rejected, a suggestion, where to find help.",
    { auth: "none" },
  ),
  spawned(
    "help/scripts-unknown-flag-json",
    "scripts list --outptu json --output json",
    "An unknown flag under JSON: one error document.",
    { auth: "none" },
  ),
  spawned(
    "docs/text",
    "scripts docs",
    "`docs` starts the browser opener with the documentation URL, logged out, and without the CLI's API URL in its environment (D12). Before the move the opener was given the caller's whole environment.",
    { auth: "none", declared: ["D12"] },
  ),
  spawned(
    "docs/logged-in",
    "scripts docs",
    "Logged in: the opener is started without the API key in its environment (D12). Before the move it was given the key.",
    { declared: ["D12"] },
  ),
  spawned(
    "docs/json",
    "scripts docs --output json",
    "Under JSON `docs` still starts the opener, and prints the page's address as a document (D1). Before the move it printed no document.",
    { auth: "none", declared: ["D1", "D12"] },
  ),
];
