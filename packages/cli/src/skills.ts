/**
 * `bunny skills install|remove`: an agent skill for this CLI, so coding
 * agents know how to drive it, as the released CLI's `skills` writes one.
 *
 * Nothing in it is written by hand per command: SKILL.md says how every
 * command behaves (the contract), and each group's reference lists the
 * group's commands and actions as discovery has them, from the IR this
 * binary carries. Installing again after an upgrade refreshes it.
 *
 * A project install keeps a marked block in AGENTS.md (which most agents
 * read) and writes the skill under `.agents/skills/bunny-cli/`, and under
 * `.claude/skills/bunny-cli/` when the project uses Claude Code. `--global`
 * writes both under your home directory instead. Not an MCP tool: it
 * writes files on this machine.
 */
import { Catalogue, CommandInputError } from "@bunny.net/catalogue";
import { discovery, type Entry } from "@bunny.net/domain";
import { Effect, FileSystem, Option, Path } from "effect";
import { Command, Flag, Prompt, TerminalCapabilities } from "effect/cli";
import { optionalEnv } from "./config-file.ts";
import { gate } from "./confirm.ts";
import { handled, outputMode, printResult, say } from "./output.ts";

export const SKILL_NAME = "bunny-cli";
export const AGENTS_FILE = "AGENTS.md";
const AGENTS_HEADING = "# Agent instructions";
const START = `<!-- ${SKILL_NAME}:start -->`;
const END = `<!-- ${SKILL_NAME}:end -->`;

// Rendering ---------------------------------------------------------------------

interface Group {
  readonly name: string;
  readonly description: string;
  readonly entries: ReadonlyArray<Entry>;
}

/** Every group discovery mounts, with what it holds, in name order. */
const groups = (): ReadonlyArray<Group> => {
  const described = new Map<string, string>([
    ...Catalogue.groups.map((group) => [group.name, group.description] as const),
    ...discovery.actions
      .filter((entry) => entry.object.path.length === 1)
      .map((entry) => [entry.group, entry.object.description] as const),
  ]);
  const names = [...new Set(discovery.entries.map((entry) => entry.group))].sort();

  return names.map((name) => ({
    name,
    description: described.get(name) ?? `${name} commands`,
    entries: discovery.entries
      .filter((entry) => entry.group === name)
      .sort((a, b) => a.path.join(" ").localeCompare(b.path.join(" "))),
  }));
};

const oneLine = (text: string) => text.replace(/\s*\n\s*/g, " ").trim();

/** What an agent needs to know before running it: whether it changes anything, needs --force, runs only here. */
const markers = (entry: Entry) =>
  [
    entry.readOnly ? undefined : "changes things",
    entry.destructive ? "destructive" : undefined,
    entry.kind === "action" && entry.local ? "CLI only" : undefined,
  ].filter((marker) => marker !== undefined);

/** `bunny sites domains add <hostname> --site`: positionals as they're typed. */
const usage = (entry: Entry) => {
  if (entry.kind === "command") return `bunny ${entry.path.join(" ")}`;
  const positional = entry.action.fields.filter((field) => field.positional);
  const id = entry.action.target === "one" ? (positional.length > 0 ? [`--${entry.object.id.name}`] : ["[id]"]) : [];
  const args = positional.map((field) => (field.required ? `<${field.flag}>` : `[${field.flag}]`));

  return ["bunny", ...entry.path, ...args, ...id].join(" ");
};

const referenceFile = (group: Group) => `references/${group.name}.md`;

const referencePage = (group: Group) =>
  [
    `# bunny ${group.name}`,
    "",
    oneLine(group.description),
    "",
    `Every flag and the JSON each returns: \`bunny schema <command>\`, or \`bunny <command> --help\`. Marked _changes things_: \`--dry-run\` shows what it would do. _destructive_: needs \`--force\` without a terminal. _CLI only_: it works on this machine (files, programs, git), so MCP doesn't offer it.`,
    "",
    ...group.entries.map((entry) => {
      const notes = markers(entry);
      return `- \`${usage(entry)}\`: ${oneLine(entry.summary)}${notes.length > 0 ? ` _(${notes.join(", ")})_` : ""}`;
    }),
    "",
  ].join("\n");

const DESCRIPTION =
  "Manage bunny.net from the command line with the `bunny` CLI: CDN pull zones, DNS, Edge Storage, Edge Scripts, static sites, Magic Containers, databases, Stream, and raw API requests. Use when working with bunny.net resources, deploying a project's bunny.jsonc, or calling api.bunny.net.";

const skillPage = (all: ReadonlyArray<Group>) =>
  [
    "---",
    `name: ${SKILL_NAME}`,
    `description: ${DESCRIPTION}`,
    "---",
    "",
    "# bunny.net CLI",
    "",
    "`bunny` manages bunny.net resources. Its commands are generated from bunny.net's OpenAPI specs, plus business objects (sites, scripts, apps) that take several API calls each.",
    "",
    "## Before anything",
    "",
    "- Authenticate with `bunny login` (a browser) or set `BUNNYNET_API_KEY`. `bunny whoami` checks the key.",
    "- Find the command for a task: `bunny search <what you want to do>`. See what it takes and returns: `bunny schema <command>`.",
    "- Nothing covers it? `bunny api <METHOD> <path>` sends a raw request with the same credentials (`--body`, `--file`, or a pipe for the body).",
    "",
    "## How every command behaves",
    "",
    "- `--output json` prints one JSON document on stdout; it's the default when stdout isn't a terminal. Errors are a JSON document too: `{ error, hint?, status? }`.",
    "- Exit codes: 0 done, 1 failed (bad input, the API refused, a confirmation nobody could give), 2 unexpected, 130 interrupted.",
    "- Destructive commands ask first; without a terminal they need `--force`. Pass a flag for every value a command would otherwise ask for.",
    "- `--dry-run` on anything that changes things prints the requests and local steps it would take. Reads still reach the API.",
    "- `--verbose` traces requests on stderr with secrets withheld. The API key is never printed.",
    "",
    "## Projects",
    "",
    "- `bunny.jsonc` is the project's only state: what `bunny deploy` creates or updates, and the ids commands default to (`sites`, `scripts`, `storage`, `apps`, ...).",
    "- `bunny deploy` plans and applies it; `bunny deploy --dry-run` shows the plan.",
    "",
    "## MCP",
    "",
    "`bunny mcp` serves the same commands as MCP tools (stdio, or `--http`). Commands that work on this machine (deploys from a directory, builds, git) stay CLI-only.",
    "",
    "## Command groups",
    "",
    "Each reference lists its group's commands, generated from this CLI's own command list:",
    "",
    ...all.map((group) => `- [\`bunny ${group.name}\`](${referenceFile(group)}): ${oneLine(group.description)}`),
    "",
  ].join("\n");

/** The AGENTS.md block: short, pointing at the skill. */
export const agentsSection = () =>
  [
    "## bunny.net CLI",
    "",
    "This project uses bunny.net. Manage its resources with the `bunny` CLI.",
    "",
    "- Authenticate once with `bunny login`, or set `BUNNYNET_API_KEY`.",
    "- Find a command with `bunny search <task>`; see what it takes with `bunny schema <command>`.",
    "- Without a terminal, pass every value as a flag and `--force` on destructive commands; `--dry-run` shows what a change would do.",
    "- `bunny.jsonc` holds the project's resources; `bunny deploy` applies it.",
    `- The full skill is in \`.agents/skills/${SKILL_NAME}/SKILL.md\`.`,
  ].join("\n");

/** The skill's files, by path under its directory. SKILL.md is last: written last, it marks a finished install. */
export const renderSkill = (): ReadonlyArray<readonly [path: string, text: string]> => {
  const all = groups();
  return [...all.map((group) => [referenceFile(group), referencePage(group)] as const), ["SKILL.md", skillPage(all)]];
};

// AGENTS.md ---------------------------------------------------------------------

const malformed = () =>
  new CommandInputError({
    message: `${AGENTS_FILE} has a broken ${SKILL_NAME} block: it needs one "${START}" followed by one "${END}". Fix or remove the markers, then run this again`,
  });

const locate = (text: string) => {
  const startAt = text.indexOf(START);
  const endAt = text.indexOf(END);
  if (startAt === -1 && endAt === -1) return Effect.succeed(undefined);
  const twice = text.indexOf(START, startAt + 1) !== -1 || text.indexOf(END, endAt + 1) !== -1;
  if (startAt === -1 || endAt === -1 || endAt < startAt || twice) return Effect.fail(malformed());

  return Effect.succeed({ startAt, endAt });
};

/** AGENTS.md with the block made, appended, or replaced where it is. */
export const withBlock = (current: string | undefined, body: string) =>
  Effect.gen(function* () {
    const block = `${START}\n\n${body.trim()}\n\n${END}`;
    if (current === undefined) return `${AGENTS_HEADING}\n\n${block}\n`;
    const at = yield* locate(current);
    if (!at) return `${current}${current.endsWith("\n") ? "\n" : "\n\n"}${block}\n`;

    return `${current.slice(0, at.startAt)}${block}${current.slice(at.endAt + END.length)}`;
  });

/** AGENTS.md without the block, `""` when nothing else is left, or undefined when it has none. */
export const withoutBlock = (current: string) =>
  Effect.gen(function* () {
    const at = yield* locate(current);
    if (!at) return undefined;
    const rest = [current.slice(0, at.startAt).trimEnd(), current.slice(at.endAt + END.length).trim()]
      .filter(Boolean)
      .join("\n\n");

    return rest === "" || rest === AGENTS_HEADING ? "" : `${rest}\n`;
  });

// Files ---------------------------------------------------------------------------

const failed = (what: string) => () => new CommandInputError({ message: `Couldn't ${what}` });

/** Where a project's skill goes: the cross-tool directory, and Claude Code's when the project uses it. */
const projectRoots = (cwd: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const claude =
      (yield* fs.exists(path.join(cwd, ".claude")).pipe(Effect.orElseSucceed(() => false))) ||
      (yield* fs.exists(path.join(cwd, "CLAUDE.md")).pipe(Effect.orElseSucceed(() => false)));

    return [`.agents/skills/${SKILL_NAME}`, ...(claude ? [`.claude/skills/${SKILL_NAME}`] : [])];
  });

const ALL_ROOTS = [`.agents/skills/${SKILL_NAME}`, `.claude/skills/${SKILL_NAME}`];

const homeDir = Effect.gen(function* () {
  const home = yield* optionalEnv("HOME");
  if (!home) return yield* new CommandInputError({ message: "HOME isn't set, so there's no home directory to use" });
  return home;
});

/** The real path of what's there (or of the nearest parent that is): symlinks followed. */
const realOf = (target: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    let at = target;
    while (!(yield* fs.exists(at).pipe(Effect.orElseSucceed(() => false)))) {
      const parent = path.dirname(at);
      if (parent === at) break;
      at = parent;
    }
    return yield* fs.realPath(at).pipe(Effect.orElseSucceed(() => at));
  });

/** Refuse a write that a symlink would carry outside `boundary`. */
const inside = (boundary: string, target: string, label: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const root = yield* realOf(boundary);
    const real = yield* realOf(target);
    if (real !== root && !real.startsWith(`${root}${path.sep}`)) {
      return yield* new CommandInputError({
        message: `Refusing to write ${label}: a symlink takes it outside ${boundary}. Remove the symlink, then run this again`,
      });
    }
  });

/** A project install makes no sense in your home directory (whose ~/.claude isn't a project's) or the filesystem root. */
const projectDir = Effect.gen(function* () {
  const path = yield* Path.Path;
  const cwd = yield* realOf(path.resolve("."));
  const home = yield* optionalEnv("HOME");
  if (home && cwd === (yield* realOf(home))) {
    return yield* new CommandInputError({
      message:
        "Your home directory isn't a project: run this from one, or use `bunny skills install --global` for every project",
    });
  }
  if (path.dirname(cwd) === cwd) {
    return yield* new CommandInputError({ message: "The filesystem root isn't a project: run this from one" });
  }
  return cwd;
});

/** Write the skill under `root`: SKILL.md removed first and written last, so a half-done install reads as missing. */
const writeSkill = (root: string, boundary: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const skillMd = path.join(root, "SKILL.md");
    yield* inside(boundary, skillMd, "SKILL.md");
    yield* fs.remove(skillMd, { force: true }).pipe(Effect.mapError(failed(`remove ${skillMd}`)));
    const written: Array<string> = [];
    for (const [file, text] of renderSkill()) {
      const target = path.join(root, file);
      yield* inside(boundary, target, file);
      yield* fs
        .makeDirectory(path.dirname(target), { recursive: true })
        .pipe(Effect.mapError(failed(`create ${path.dirname(target)}`)));
      yield* fs.writeFileString(target, text).pipe(Effect.mapError(failed(`write ${target}`)));
      written.push(target);
    }
    return written;
  });

const readText = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    if (!(yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false)))) return undefined;
    return yield* fs.readFileString(file).pipe(Effect.mapError(failed(`read ${file}`)));
  });

export const installSkill = (global: boolean) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    if (global) {
      const home = yield* homeDir;
      const files: Array<string> = [];
      for (const root of ALL_ROOTS) files.push(...(yield* writeSkill(path.join(home, root), home)));
      return { scope: "global" as const, files };
    }
    const cwd = yield* projectDir;
    const agents = path.join(cwd, AGENTS_FILE);
    yield* inside(cwd, agents, AGENTS_FILE);
    const updated = yield* withBlock(yield* readText(agents), agentsSection());
    yield* fs.writeFileString(agents, updated).pipe(Effect.mapError(failed(`write ${AGENTS_FILE}`)));
    const files = [AGENTS_FILE];
    for (const root of yield* projectRoots(cwd)) {
      for (const file of yield* writeSkill(path.join(cwd, root), cwd)) files.push(path.relative(cwd, file));
    }
    return { scope: "project" as const, files };
  });

export const removeSkill = (global: boolean) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const removed: Array<string> = [];
    const removeDir = (dir: string, shown: string) =>
      Effect.gen(function* () {
        if (!(yield* fs.exists(dir).pipe(Effect.orElseSucceed(() => false)))) return;
        yield* fs.remove(dir, { recursive: true }).pipe(Effect.mapError(failed(`remove ${dir}`)));
        removed.push(shown);
      });
    if (global) {
      const home = yield* homeDir;
      for (const root of ALL_ROOTS) yield* removeDir(path.join(home, root), path.join(home, root));
      return { scope: "global" as const, removed };
    }
    const cwd = path.resolve(".");
    const agents = path.join(cwd, AGENTS_FILE);
    const current = yield* readText(agents);
    if (current !== undefined) {
      yield* inside(cwd, agents, AGENTS_FILE);
      const updated = yield* withoutBlock(current);
      if (updated === "") yield* fs.remove(agents).pipe(Effect.mapError(failed(`remove ${AGENTS_FILE}`)));
      else if (updated !== undefined)
        yield* fs.writeFileString(agents, updated).pipe(Effect.mapError(failed(`write ${AGENTS_FILE}`)));
      if (updated !== undefined) removed.push(AGENTS_FILE);
    }
    // In your home directory these are the global install: only --global removes them.
    const home = yield* optionalEnv("HOME");
    if (home && (yield* realOf(cwd)) === (yield* realOf(home))) return { scope: "project" as const, removed };
    for (const root of ALL_ROOTS) {
      yield* inside(cwd, path.join(cwd, root), root);
      yield* removeDir(path.join(cwd, root), root);
    }
    return { scope: "project" as const, removed };
  });

// The offer after a login ------------------------------------------------------

/**
 * Where it's remembered that the offer was made: the released CLI's marker,
 * so a person who answered one CLI isn't asked again by the other. Not
 * project state (bunny.jsonc stays the only one), and losing it costs one
 * repeat offer.
 */
const offeredMarker = Effect.gen(function* () {
  const path = yield* Path.Path;
  const cache = (yield* optionalEnv("XDG_CACHE_HOME")) ?? path.join(yield* homeDir, ".cache");
  return path.join(cache, "bunnynet", "skills-offered");
});

const exists = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false));
  });

const markOffered = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const marker = yield* offeredMarker;
  yield* fs.makeDirectory(path.dirname(marker), { recursive: true });
  yield* fs.writeFileString(marker, `${new Date().toISOString()}\n`);
});

/** Installed for every project already: both global roots hold it. */
const installedGlobally = Effect.gen(function* () {
  const path = yield* Path.Path;
  const home = yield* homeDir;
  for (const root of ALL_ROOTS) if (!(yield* exists(path.join(home, root, "SKILL.md")))) return false;
  return true;
});

const installAndSay = Effect.gen(function* () {
  yield* installSkill(true);
  yield* markOffered;
  yield* say("Installed the bunny agent skill in ~/.agents/skills and ~/.claude/skills.");
}).pipe(
  // Not marked, so the next login offers again.
  Effect.catch((error) =>
    say(`Couldn't install the agent skill (${error.message}). Run: bunny skills install --global`),
  ),
);

/**
 * After a login: `--install-skill` installs the skill for every project,
 * `--no-install-skill` doesn't; without either, a terminal is asked once
 * (never a script or an agent, and not again once answered). It never fails
 * the login.
 */
export const offerSkill = (wanted: Option.Option<boolean>) =>
  Effect.gen(function* () {
    if (Option.isSome(wanted)) {
      if (wanted.value) yield* installAndSay;
      return;
    }
    const { canPrompt } = yield* TerminalCapabilities.TerminalCapabilities;
    if (!canPrompt || (yield* outputMode) === "json") return;
    if ((yield* exists(yield* offeredMarker)) || (yield* installedGlobally)) return;
    const yes = yield* Prompt.run(
      Prompt.Confirm({
        message:
          "Install the bunny agent skill, so coding agents (Claude Code, Cursor, Codex, ...) know how to use this CLI?",
        initial: true,
      }),
    );
    if (!yes) {
      yield* markOffered;
      return yield* say("You can install it any time: bunny skills install --global");
    }
    yield* installAndSay;
  }).pipe(Effect.ignore);

// Commands ------------------------------------------------------------------------

const globalFlag = Flag.Boolean("global").pipe(
  Flag.withDescription("Your home directory's ~/.agents/skills and ~/.claude/skills, for every project"),
  Flag.withDefault(false),
);

const installCommand = Command.make("install", { global: globalFlag }, ({ global }) =>
  Effect.flatMap(installSkill(global), printResult).pipe(handled),
).pipe(
  Command.withDescription(
    "Install (or refresh) the bunny agent skill: AGENTS.md and .agents/skills/bunny-cli here, or --global for every project",
  ),
);

const removeCommand = Command.make(
  "remove",
  {
    global: globalFlag,
    force: Flag.Boolean("force").pipe(
      Flag.withDescription("Don't ask for confirmation. Required without a terminal or with --output json."),
      Flag.withDefault(false),
    ),
  },
  ({ global, force }) =>
    Effect.gen(function* () {
      const where = global ? "~/.agents/skills and ~/.claude/skills" : "this project";
      yield* gate(
        `bunny skills remove${global ? " --global" : ""}`,
        `Remove the bunny agent skill from ${where}?`,
        force,
      );
      return yield* printResult(yield* removeSkill(global));
    }).pipe(handled),
).pipe(Command.withDescription("Remove the bunny agent skill from this project, or --global from your home directory"));

export const skillsCommand = Command.make("skills").pipe(
  Command.withDescription("An agent skill that teaches coding agents to use this CLI, generated from its commands"),
  Command.withSubcommands([installCommand, removeCommand]),
);
