import { withCatalogue } from "@/catalogue/families.ts";
import type { NativeLeaf } from "./native.ts";
import type { Group } from "./tree.ts";

/** A top-level command, known by name without importing it, so a run loads only the family it calls. */
export interface Family {
  /** The command as help shows it, positionals included. */
  readonly command: string;
  readonly describe: string;
  /** Registered and runnable, but left out of help and the landing page. */
  readonly hidden?: true;
  /** In root help, but not on the landing page. */
  readonly offLanding?: true;
  /** The family's commands: a group, or one leaf for a top-level command such as `whoami`. */
  readonly tree: () => Promise<Group | NativeLeaf>;
  /** In Public Preview: every run says so first, except under JSON; a string adds a note below. */
  readonly preview?: true | string;
}

const handWritten: ReadonlyArray<Family> = [
  {
    command: "login",
    describe: "Authenticate with bunny.net via the browser.",
    tree: () => import("@/commands/auth/login.ts").then((m) => m.authLoginLeaf),
  },
  {
    command: "logout",
    describe: "Remove a stored authentication profile.",
    tree: () =>
      import("@/commands/auth/logout.ts").then((m) => m.authLogoutLeaf),
  },
  {
    command: "whoami",
    describe: "Show the currently authenticated account.",
    tree: () => import("@/commands/whoami.ts").then((m) => m.whoamiLeaf),
  },
  {
    command: "db",
    describe: "Manage databases.",
    tree: () => import("@/commands/db/family.ts").then((m) => m.family),
  },
  {
    command: "dns",
    describe: "Manage DNS zones and records.",
    tree: () => import("@/commands/dns/family.ts").then((m) => m.family),
  },
  {
    command: "scripts",
    describe: "Manage Edge Scripts.",
    tree: () => import("@/commands/scripts/family.ts").then((m) => m.family),
  },
  {
    command: "sandbox",
    describe: "Manage sandboxes.",
    tree: () => import("@/commands/sandbox/family.ts").then((m) => m.family),
  },
  {
    command: "storage",
    describe: "Manage Storage zones and files.",
    tree: () => import("@/commands/storage/family.ts").then((m) => m.family),
  },
  {
    command: "sites",
    preview:
      "Sites is a starting point: it sets up a pull zone, storage zone, and edge rules for you. If you already manage those yourself, or want more control, eject and manage them directly.",
    describe: "Host static sites (preview).",
    tree: () => import("@/commands/sites/family.ts").then((m) => m.family),
  },
  {
    command: "stream",
    preview: true,
    describe: "Manage Stream video libraries and videos (preview).",
    tree: () => import("@/commands/stream/family.ts").then((m) => m.family),
  },
  {
    command: "apps",
    describe: "Deploy container apps (preview).",
    tree: () => import("@/commands/apps/family.ts").then((m) => m.family),
  },
  {
    command: "config",
    describe: "Manage CLI configuration.",
    tree: () => import("@/commands/config/family.ts").then((m) => m.family),
  },
  {
    command: "skills",
    describe: "Install agent skills for AI coding tools.",
    tree: () => import("@/commands/skills/family.ts").then((m) => m.family),
  },
  {
    command: "docs",
    describe: "Open bunny.net documentation in the browser.",
    tree: () => import("@/commands/docs.ts").then((m) => m.docsLeaf),
  },
  {
    command: "open",
    describe: "Open the bunny.net dashboard in the browser.",
    tree: () => import("@/commands/open.ts").then((m) => m.openLeaf),
  },
  {
    command: "api <method> [path]",
    describe: "Make a raw API request to bunny.net.",
    tree: () => import("@/commands/api.ts").then((m) => m.apiLeaf),
  },
  {
    command: "completion [shell]",
    offLanding: true,
    describe: "Generate shell completion script",
    tree: () =>
      import("@/commands/completion/family.ts").then((m) => m.completionLeaf),
  },
  {
    command: "__complete [words..]",
    describe: "Print the words that may follow, for shell completion.",
    hidden: true,
    tree: () =>
      import("@/commands/completion/family.ts").then((m) => m.completeLeaf),
  },
  {
    command: "registry",
    describe: "Manage container registries.",
    hidden: true,
    tree: () => import("@/commands/registry/family.ts").then((m) => m.family),
  },
  {
    command: "auth",
    describe: "Manage authentication.",
    hidden: true,
    tree: () => import("@/commands/auth/family.ts").then((m) => m.family),
  },
  {
    command: "pz",
    describe: "Manage pull zones.",
    hidden: true,
    tree: () => import("@/commands/pz/family.ts").then((m) => m.family),
  },
];

/** Every family: the hand-written ones, with generated leaves mounted where the catalogue names them, then the generated ones. */
export const families: ReadonlyArray<Family> = withCatalogue(handWritten);

/** The name a family is called by: the first word of its command. */
export const familyName = (family: Family): string =>
  family.command.split(" ")[0] ?? family.command;
