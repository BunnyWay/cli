import type { CommandModule } from "yargs";
import { withCatalogue } from "@/catalogue/families.ts";
import type { NativeLeaf } from "./native.ts";
import type { Group } from "./tree.ts";

/** A top-level command, known by name without importing it, so a run loads only the family it calls. */
export interface Family {
  /** The yargs command string, positionals included. */
  readonly command: string;
  readonly describe: string;
  /** Registered and runnable, but left out of help and the landing page. */
  readonly hidden?: true;
  /** The family's commands: a group, or one leaf for a top-level command such as `whoami`. */
  readonly tree?: () => Promise<Group | NativeLeaf>;
  /** Until a family moves: the family on yargs, bridged; every subcommand not in `native` runs here. */
  readonly load?: () => Promise<CommandModule>;
  /** Until a family moves: subcommands, aliases included, that the root runs itself. */
  readonly native?: Readonly<Record<string, () => Promise<NativeLeaf>>>;
}

const scriptsList = () =>
  import("@/commands/scripts/list.cli.ts").then((m) => m.scriptsListLeaf);
const scriptsStats = () =>
  import("@/commands/scripts/stats.cli.ts").then((m) => m.scriptsStatsLeaf);

const handWritten: ReadonlyArray<Family> = [
  {
    command: "login",
    describe: "Authenticate with bunny.net via the browser.",
    load: () =>
      import("@/commands/auth/login.ts").then((m) => m.authLoginCommand),
  },
  {
    command: "logout",
    describe: "Remove a stored authentication profile.",
    load: () =>
      import("@/commands/auth/logout.ts").then((m) => m.authLogoutCommand),
  },
  {
    command: "whoami",
    describe: "Show the currently authenticated account.",
    tree: () => import("@/commands/whoami.ts").then((m) => m.whoamiLeaf),
  },
  {
    command: "db",
    describe: "Manage databases.",
    load: () => import("@/commands/db/index.ts").then((m) => m.dbNamespace),
  },
  {
    command: "dns",
    describe: "Manage DNS zones and records.",
    load: () => import("@/commands/dns/index.ts").then((m) => m.dnsNamespace),
  },
  {
    command: "scripts",
    describe: "Manage Edge Scripts.",
    load: () =>
      import("@/commands/scripts/index.ts").then((m) => m.scriptsNamespace),
    native: { list: scriptsList, ls: scriptsList, stats: scriptsStats },
  },
  {
    command: "sandbox",
    describe: "Manage sandboxes.",
    load: () =>
      import("@/commands/sandbox/index.ts").then((m) => m.sandboxNamespace),
  },
  {
    command: "storage",
    describe: "Manage Storage zones and files.",
    load: () =>
      import("@/commands/storage/index.ts").then((m) => m.storageNamespace),
  },
  {
    command: "sites",
    describe: "Host static sites (preview).",
    load: () =>
      import("@/commands/sites/index.ts").then((m) => m.sitesNamespace),
  },
  {
    command: "stream",
    describe: "Manage Stream video libraries and videos (preview).",
    load: () =>
      import("@/commands/stream/index.ts").then((m) => m.streamNamespace),
  },
  {
    command: "apps",
    describe: "Deploy container apps (preview).",
    load: () => import("@/commands/apps/index.ts").then((m) => m.appsNamespace),
  },
  {
    command: "config",
    describe: "Manage CLI configuration.",
    load: () =>
      import("@/commands/config/index.ts").then((m) => m.configNamespace),
  },
  {
    command: "skills",
    describe: "Install agent skills for AI coding tools.",
    load: () =>
      import("@/commands/skills/index.ts").then((m) => m.skillsNamespace),
  },
  {
    command: "docs",
    describe: "Open bunny.net documentation in the browser.",
    load: () => import("@/commands/docs.ts").then((m) => m.docsCommand),
  },
  {
    command: "open",
    describe: "Open the bunny.net dashboard in the browser.",
    load: () => import("@/commands/open.ts").then((m) => m.openCommand),
  },
  {
    command: "api <method> [path]",
    describe: "Make a raw API request to bunny.net.",
    load: () => import("@/commands/api.ts").then((m) => m.apiCommand),
  },
  {
    command: "registry",
    describe: "Manage container registries.",
    hidden: true,
    load: () =>
      import("@/commands/registry/index.ts").then((m) => m.registryNamespace),
  },
  {
    command: "auth",
    describe: "Manage authentication.",
    hidden: true,
    load: () => import("@/commands/auth/index.ts").then((m) => m.authNamespace),
  },
  {
    command: "pz",
    describe: "Manage pull zones.",
    hidden: true,
    load: () => import("@/commands/pz/index.ts").then((m) => m.pzNamespace),
  },
];

/** Every family: the hand-written ones, with generated leaves mounted where the catalogue names them, then the generated ones. */
export const families: ReadonlyArray<Family> = withCatalogue(handWritten);

/** The name a family is called by: the first word of its command. */
export const familyName = (family: Family): string =>
  family.command.split(" ")[0] ?? family.command;
