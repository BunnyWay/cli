/**
 * The scope check of the scripting rewrite: nothing outside
 * `bunny scripts` changes, and the snapshots only move under a declared change.
 *
 *   bun scripts/check-scripting-scope.ts [--base <ref>] [--working-tree]
 *
 * It compares HEAD with the merge base of `<ref>` (default `origin/main`) and
 * HEAD, which on a developer's branch is where the branch left the base.
 * `--working-tree` also counts uncommitted and untracked files. Exit codes:
 * 0 clean, 1 a violation, 2 the check could not run (bad arguments, a git
 * failure).
 *
 * CI passes `--base 'HEAD^1'` on a checkout of depth 2. On a `pull_request`
 * run HEAD is the merge commit GitHub built, and its first parent is the tip
 * of the base branch at the time of that merge, so the diff is exactly the
 * pull request. Comparing with the fetched tip of the base branch instead is
 * wrong once the base has moved: its newer commits appear in the diff in
 * reverse, and a scripting commit merged meanwhile made an unrelated pull
 * request fail.
 *
 * When `<ref>` and HEAD share no ancestor in the history at hand (a shallow
 * checkout), it compares with `<ref>` itself and says so.
 *
 * The rules are pure functions over a list of changes and two readers, so the
 * tests need no repository. The git plumbing at the bottom is the only part
 * that touches one.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export type ChangeStatus = "A" | "M" | "D" | "R";

export interface Change {
  status: ChangeStatus;
  path: string;
  /** The path before a rename. Set only when `status` is `R`. */
  oldPath?: string;
}

/** Reads a file's text on one side of the comparison; `null` when absent. */
export type ReadFile = (path: string) => string | null;

export interface Readers {
  head: ReadFile;
  base: ReadFile;
}

export interface Violation {
  rule: 1 | 2 | 3 | 4 | 5;
  path: string;
  reason: string;
}

export interface ScopeReport {
  changedFiles: number;
  /** The trigger paths the diff touches; empty when the rules do not apply. */
  triggers: string[];
  violations: Violation[];
  /** Facts worth a line in a review brief that are not violations. */
  notes: string[];
}

const SNAPSHOTS = "packages/cli/test/snapshots/";
const SNAPSHOT_FILES = `${SNAPSHOTS}__snapshots__/`;
const OUTSIDE_SNAPSHOTS = `${SNAPSHOT_FILES}outside/`;
const TARGET_SNAPSHOTS = `${SNAPSHOTS}targets/__snapshots__/`;
const LOCKFILE = "bun.lock";

/**
 * A change under one of these is scripting work and makes rules 1, 3 and 5
 * apply, except the snapshots listed in `firedTriggers`. A trailing
 * `/` is a directory.
 */
export const TRIGGER_PATHS: ReadonlyArray<string> = [
  "packages/scripting/",
  "packages/effect-kit/",
  // The storage client the scripting model's storage context is built on (owner, 2026-12-03): a change to it is scripting work.
  "packages/storage-client-effect/",
  "packages/cli/src/core/effect/",
  "packages/cli/src/commands/scripts/",
  SNAPSHOTS,
];

/** What else may change once a trigger fired. A trailing `/` is a directory. */
export const ALLOWED_PATHS: ReadonlyArray<string> = [
  SNAPSHOTS,
  "packages/cli/src/core/tools-boundary.test.ts",
  "packages/cli/package.json",
  LOCKFILE,
  ".github/workflows/ci.yml",
  "scripts/check-scripting-scope.ts",
  "scripts/check-scripting-scope.test.ts",
  "AGENTS.md",
  "CLAUDE.md",
  "reviewer/",
  "packages/cli/README.md",
  "skills/bunny-cli/references/scripts.md",
  // Temporary (owner, 2026-12-03): the skill's own file says what `deploy --force` does, changed with the creation by `deploy`, corrected when a link came to win over it, changed again when `--force` came to answer the question of a deploy with assets, and once more when `create` came to write `bunny.jsonc` and no link file (2026-12-04), so that a script it made deploys without `--force`, and again when `init` came to record its project in `bunny.jsonc` (2026-12-04): a script `init --deploy` made needs no `--force` either, and a project `init` made without it is created by `bunny scripts create`, and again when `--config <path>` came to name the file in place of the nearest one (2026-12-08): under it no link is read, so `deploy --force -c <path>` beside a link still creates a script. To be removed once those changes are in the base this check compares with.
  "skills/bunny-cli/SKILL.md",
  ".changeset/",
  ".gitignore",
  // The owner excluded Bunny's own Effect clients from the release age on 2026-11-16; `reviewer/security.md` holds what a further change must answer.
  "bunfig.toml",
  // The `scripts` section of `bunny.jsonc` (owner, 2026-12-01: by file, never the directory, so that what `bunny apps` sends cannot change unseen). These are the section's own files and stay.
  "packages/config/src/scripts-config.ts",
  "packages/config/src/scripts-config.test.ts",
  "packages/config/src/record-script-id.test.ts",
  "packages/config/src/json-schema.ts",
  "packages/config/src/json-schema.test.ts",
  "packages/config/scripts/generate-schema.ts",
  "packages/config/generated/schema.json",
  "packages/config/package.json",
  "packages/config/README.md",
  // For the changes that add the `scripts` section and its keys, while they are on a branch: the section itself, then `name` and `type` with the edit that records a created script's id, then the edit that takes an id out with its law (`removeScriptId` and `isRemovalOf`, which the package's entry exports), then `pullZones` and `assets` with the two edits that record a pull zone and their laws (`recordPullZone`, `recordPullZoneId`, `isPullZoneRecordingOf`, `isPullZoneIdRecordingOf`, which the entry exports too), then the reader of a file's root and the edit that records a created script with its law (`scriptsRootOf`, `withCreatedScript`, `isCreatedScriptInsertionOf`, which the entry exports with their types), then the reader of a template's records and the edit that takes them out with its law (`templateRecordsOf`, `withoutTemplateRecords`, `isTemplateRecordsRemovalOf`, which the entry exports with their types). To be removed once those changes are in the base this check compares with (`main` in CI): if they are removed sooner, each of these files fails rule 1 on the branch that changed it. They are the root schema and the package's entry, which hold the apps schemas too; the two apps files that keep the section on save and on pull; the root README's line on what the file holds.
  "packages/config/src/schema.ts",
  "packages/config/src/index.ts",
  "packages/cli/src/commands/apps/config.test.ts",
  "packages/cli/src/commands/apps/pull.ts",
  "packages/cli/src/commands/apps/pull.test.ts",
  "README.md",
];

const RULE_NAMES: Record<Violation["rule"], string> = {
  1: "scope",
  2: "feature snapshot",
  3: "outside-scripting snapshot",
  4: "target snapshot",
  5: "lockfile",
};

function matches(path: string, entries: ReadonlyArray<string>): boolean {
  return entries.some((entry) =>
    entry.endsWith("/") ? path.startsWith(entry) : path === entry,
  );
}

/** Every path a change touches: a rename counts for both of its paths. */
function touchedPaths(change: Change): string[] {
  return change.oldPath === undefined
    ? [change.path]
    : [change.oldPath, change.path];
}

/**
 * What happened to each path: a rename is a deletion of the old path and an
 * addition of the new one, so a snapshot cannot leave a rule by moving.
 */
function fates(changes: ReadonlyArray<Change>): Map<string, "A" | "M" | "D"> {
  const result = new Map<string, "A" | "M" | "D">();
  for (const change of changes) {
    if (change.status === "R") {
      if (change.oldPath !== undefined) result.set(change.oldPath, "D");
      result.set(change.path, "A");
    } else {
      result.set(change.path, change.status);
    }
  }
  return result;
}

// --- Rule 1 ---------------------------------------------------------------

export function firedTriggers(changes: ReadonlyArray<Change>): string[] {
  // Two kinds of snapshot are regenerated by work that is not scripting work,
  // so on their own they fire nothing: the snapshots outside scripting, which
  // hold `--help` of the root and of every namespace (a new command in any
  // family), and the presentation snapshots of scripting itself, which print
  // the global options (a new global flag, a yargs upgrade). A scripting
  // feature snapshot stays a trigger, and rule 2 guards it.
  const paths = changes
    .flatMap(touchedPaths)
    .filter(
      (path) =>
        !path.startsWith(OUTSIDE_SNAPSHOTS) &&
        !(
          path.startsWith(SNAPSHOT_FILES) && path.endsWith(".presentation.snap")
        ),
    );
  return TRIGGER_PATHS.filter((trigger) =>
    paths.some((path) => matches(path, [trigger])),
  );
}

function scopeViolations(changes: ReadonlyArray<Change>): Violation[] {
  const violations: Violation[] = [];
  const seen = new Set<string>();
  for (const change of changes) {
    for (const path of touchedPaths(change)) {
      if (seen.has(path)) continue;
      seen.add(path);
      if (matches(path, TRIGGER_PATHS) || matches(path, ALLOWED_PATHS)) {
        continue;
      }
      const renamed =
        change.status !== "R"
          ? ""
          : path === change.path
            ? ` (renamed from ${change.oldPath})`
            : ` (renamed to ${change.path})`;
      violations.push({
        rule: 1,
        path,
        reason: `changed alongside scripting work but outside its allowlist${renamed}`,
      });
    }
  }
  return violations;
}

// --- Rule 2 ---------------------------------------------------------------

export type Declared =
  | { ok: true; declared: string[] }
  | { ok: false; reason: string };

/**
 * Reads the `declared changes:` line of a feature snapshot's header (the lines
 * before the first blank one). `(none)` is an empty list; anything that is
 * not a list of D-numbers is refused rather than read as a declaration.
 */
export function declaredChanges(snapshot: string): Declared {
  const prefix = "declared changes:";
  for (const line of snapshot.split(/\r?\n/)) {
    if (line.trim() === "") break;
    if (!line.startsWith(prefix)) continue;
    const value = line.slice(prefix.length).trim();
    if (value === "(none)") return { ok: true, declared: [] };
    const declared = value.split(",").map((item) => item.trim());
    const bad = declared.find((item) => !/^D\d+$/.test(item));
    if (bad !== undefined) {
      return {
        ok: false,
        reason: `its "declared changes" header is not a list of D-numbers: "${value}"`,
      };
    }
    return { ok: true, declared };
  }
  return { ok: false, reason: 'its header has no "declared changes" line' };
}

function featureSnapshotViolations(
  fate: Map<string, "A" | "M" | "D">,
  readers: Readers,
): Violation[] {
  const violations: Violation[] = [];
  for (const [path, status] of fate) {
    if (status === "A") continue;
    if (!path.startsWith(SNAPSHOT_FILES) || !path.endsWith(".feature.snap"))
      continue;
    // Rule 3 refuses any change to these, declared or not.
    if (path.startsWith(OUTSIDE_SNAPSHOTS)) continue;
    const verb = status === "D" ? "deleted" : "modified";
    const side = status === "D" ? "base" : "head";
    const text = readers[side](path);
    if (text === null) {
      violations.push({
        rule: 2,
        path,
        reason: `${verb}, and its ${side} version could not be read to find its declared changes`,
      });
      continue;
    }
    const declared = declaredChanges(text);
    if (!declared.ok) {
      violations.push({
        rule: 2,
        path,
        reason: `${verb}, and ${declared.reason}`,
      });
    } else if (declared.declared.length === 0) {
      violations.push({
        rule: 2,
        path,
        reason: `${verb}, but its scenario lists no declared change`,
      });
    }
  }
  return violations;
}

// --- Rules 3 and 4 --------------------------------------------------------

function frozenViolations(
  fate: Map<string, "A" | "M" | "D">,
  scripting: boolean,
): Violation[] {
  const violations: Violation[] = [];
  for (const [path, status] of fate) {
    if (status === "A") continue;
    const verb = status === "D" ? "deleted" : "modified";
    if (path.startsWith(OUTSIDE_SNAPSHOTS)) {
      if (!scripting) continue;
      violations.push({
        rule: 3,
        path,
        reason: `${verb}, but scripting work must leave a snapshot outside scripting as recorded`,
      });
    } else if (path.startsWith(TARGET_SNAPSHOTS)) {
      violations.push({
        rule: 4,
        path,
        reason: `${verb}, but a target snapshot is written once and never regenerated`,
      });
    }
  }
  return violations;
}

// --- Rule 5 ---------------------------------------------------------------

/**
 * `bun.lock` is JSON with trailing commas (and, by its `.jsonc` grammar,
 * possibly comments). Remove both, leaving string contents alone.
 */
export function stripJsonc(text: string): string {
  let out = "";
  let index = 0;
  while (index < text.length) {
    const char = text[index] as string;
    const next = text[index + 1];
    if (char === '"') {
      const start = index;
      index += 1;
      while (index < text.length && text[index] !== '"') {
        index += text[index] === "\\" ? 2 : 1;
      }
      index += 1;
      out += text.slice(start, index);
    } else if (char === "/" && next === "/") {
      while (index < text.length && text[index] !== "\n") index += 1;
    } else if (char === "/" && next === "*") {
      const end = text.indexOf("*/", index + 2);
      index = end === -1 ? text.length : end + 2;
    } else if (char === ",") {
      // A comma is trailing when the next token closes the container.
      const after = text[index + 1 + lookahead(text, index + 1)];
      if (after !== "}" && after !== "]") out += char;
      index += 1;
    } else {
      out += char;
      index += 1;
    }
  }
  return out;
}

/** Length of the whitespace and comments starting at `from`. */
function lookahead(text: string, from: number): number {
  let index = from;
  while (index < text.length) {
    const char = text[index] as string;
    if (/\s/.test(char)) {
      index += 1;
    } else if (char === "/" && text[index + 1] === "/") {
      while (index < text.length && text[index] !== "\n") index += 1;
    } else if (char === "/" && text[index + 1] === "*") {
      const end = text.indexOf("*/", index + 2);
      index = end === -1 ? text.length : end + 2;
    } else {
      break;
    }
  }
  return index - from;
}

/**
 * The resolutions of a `bun.lock`: each key of its `packages` object (the
 * path a dependency is resolved from, such as `ora/strip-ansi`) with the
 * `name@version` it resolves to. Throws when the file is not in that shape.
 */
export function parseLockfile(text: string): Map<string, string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonc(text));
  } catch (error) {
    throw new Error(
      `not parseable as JSON with trailing commas (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("its top level is not an object");
  }
  const packages = (parsed as Record<string, unknown>).packages;
  if (
    packages === null ||
    typeof packages !== "object" ||
    Array.isArray(packages)
  ) {
    throw new Error('it has no "packages" object');
  }
  const resolutions = new Map<string, string>();
  for (const [key, entry] of Object.entries(packages)) {
    const resolved: unknown = Array.isArray(entry) ? entry[0] : undefined;
    if (typeof resolved !== "string" || resolved === "") {
      throw new Error(
        `the "packages" entry "${key}" does not start with a "name@version" string`,
      );
    }
    resolutions.set(key, resolved);
  }
  return resolutions;
}

/** `ora/@scope/name/strip-ansi` as `["ora", "@scope/name", "strip-ansi"]`. */
function packagePath(key: string): string[] {
  const names: string[] = [];
  const parts = key.split("/");
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index] as string;
    const scoped = parts[index + 1];
    if (part.startsWith("@") && scoped !== undefined) {
      names.push(`${part}/${scoped}`);
      index += 1;
    } else {
      names.push(part);
    }
  }
  return names;
}

/**
 * What a key that left the lockfile resolves to now: the same dependency
 * looked up from each enclosing package in turn, as Bun does when a nested
 * entry is hoisted away.
 */
function hoistedResolution(
  key: string,
  head: Map<string, string>,
): string | undefined {
  const names = packagePath(key);
  const name = names[names.length - 1] as string;
  for (let depth = names.length - 2; depth >= 0; depth -= 1) {
    const found = head.get([...names.slice(0, depth), name].join("/"));
    if (found !== undefined) return found;
  }
  return undefined;
}

export interface LockfileDiff {
  /** One sentence per base dependency whose resolution changed. */
  changed: string[];
  added: number;
  /** Base keys that resolve to nothing at head: the dependency is gone. */
  removed: string[];
}

export function compareLockfiles(
  base: Map<string, string>,
  head: Map<string, string>,
): LockfileDiff {
  const changed: string[] = [];
  const removed: string[] = [];
  for (const [key, before] of base) {
    const after = head.get(key);
    if (after === before) continue;
    if (after !== undefined) {
      changed.push(`"${key}" resolved to ${before} and now to ${after}`);
      continue;
    }
    const hoisted = hoistedResolution(key, head);
    if (hoisted === undefined) removed.push(key);
    else if (hoisted !== before) {
      changed.push(
        `"${key}" resolved to ${before}, its entry is gone and it now falls back to ${hoisted}`,
      );
    }
  }
  let added = 0;
  for (const key of head.keys()) if (!base.has(key)) added += 1;
  return { changed, added, removed };
}

function lockfileCheck(
  fate: Map<string, "A" | "M" | "D">,
  readers: Readers,
): { violations: Violation[]; notes: string[] } {
  const status = fate.get(LOCKFILE);
  if (status === undefined) return { violations: [], notes: [] };
  const fail = (reason: string) => ({
    violations: [{ rule: 5 as const, path: LOCKFILE, reason }],
    notes: [],
  });
  if (status === "D") {
    return fail("deleted, so every dependency lost its resolved version");
  }
  const sides: Map<string, string>[] = [];
  for (const side of status === "A"
    ? (["head"] as const)
    : (["base", "head"] as const)) {
    const text = readers[side](LOCKFILE);
    if (text === null) {
      return fail(`its ${side} version could not be read`);
    }
    try {
      sides.push(parseLockfile(text));
    } catch (error) {
      return fail(
        `its ${side} version could not be checked: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (status === "A") {
    return { violations: [], notes: ["bun.lock: added, no base to compare"] };
  }
  const diff = compareLockfiles(
    sides[0] as Map<string, string>,
    sides[1] as Map<string, string>,
  );
  const removed =
    diff.removed.length === 0 ? "" : ` (${diff.removed.join(", ")})`;
  return {
    violations: diff.changed.map((reason) => ({
      rule: 5 as const,
      path: LOCKFILE,
      reason,
    })),
    notes: [
      `bun.lock: ${diff.changed.length} existing resolutions changed, ${diff.added} added, ${diff.removed.length} removed${removed}`,
    ],
  };
}

// --- The check ------------------------------------------------------------

export function checkScope(
  changes: ReadonlyArray<Change>,
  readers: Readers,
): ScopeReport {
  const fate = fates(changes);
  const triggers = firedTriggers(changes);
  const report: ScopeReport = {
    changedFiles: new Set(changes.flatMap(touchedPaths)).size,
    triggers,
    violations: [],
    notes: [],
  };
  const scripting = triggers.length > 0;
  // Rules 2 and 4 concern paths under a trigger, so they need no gate. Rules
  // 1, 3 and 5 bind scripting work only: a dependency upgrade or a command
  // added to another family is not it.
  if (scripting) report.violations.push(...scopeViolations(changes));
  report.violations.push(
    ...featureSnapshotViolations(fate, readers),
    ...frozenViolations(fate, scripting),
  );
  const outside = [...fate].filter(
    ([path, status]) => status !== "A" && path.startsWith(OUTSIDE_SNAPSHOTS),
  ).length;
  if (scripting) {
    report.notes.push(`outside snapshots modified or deleted: ${outside}`);
  } else if (outside > 0) {
    report.notes.push(
      `outside snapshots: changed, not checked (no scripting change): ${outside} modified or deleted`,
    );
  }
  if (scripting) {
    const lockfile = lockfileCheck(fate, readers);
    report.violations.push(...lockfile.violations);
    report.notes.push(...lockfile.notes);
  } else if (fate.has(LOCKFILE)) {
    report.notes.push("bun.lock: changed, not checked (no scripting change)");
  }
  const snapshots = [...fate].filter(
    ([path, status]) =>
      status !== "A" &&
      path.startsWith(SNAPSHOT_FILES) &&
      path.endsWith(".feature.snap"),
  ).length;
  if (scripting) {
    report.notes.push(`feature snapshots modified or deleted: ${snapshots}`);
  }
  report.violations.sort(
    (a, b) =>
      a.rule - b.rule || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  );
  return report;
}

export function formatReport(report: ScopeReport, comparison: string): string {
  const lines = report.violations.map(
    (violation) =>
      `rule ${violation.rule} (${RULE_NAMES[violation.rule]}): ${violation.path}: ${violation.reason}`,
  );
  const count = report.violations.length;
  lines.push(
    `check-scripting-scope: ${count === 0 ? "ok" : `FAILED, ${count} ${count === 1 ? "violation" : "violations"}`}`,
    `  compared: ${comparison}`,
    `  changed files: ${report.changedFiles}`,
    `  scripting paths touched: ${report.triggers.length > 0 ? report.triggers.join(", ") : "none, so the allowlist, the outside snapshots and the lockfile are not checked"}`,
    ...report.notes.map((note) => `  ${note}`),
  );
  return lines.join("\n");
}

// --- Parsing git's output and the arguments -------------------------------

/**
 * Parses `git diff --name-status --find-renames -z`: NUL-separated fields, a
 * status then one path, or two (old, new) after a rename or a copy.
 */
export function parseNameStatus(output: string): Change[] {
  const fields = output.split("\0");
  if (fields[fields.length - 1] === "") fields.pop();
  const changes: Change[] = [];
  for (let index = 0; index < fields.length; ) {
    const status = fields[index] as string;
    const letter = status[0];
    const first = fields[index + 1];
    if (first === undefined) {
      throw new Error(`git diff output ends after the status "${status}"`);
    }
    if (letter === "R" || letter === "C") {
      const second = fields[index + 2];
      if (second === undefined) {
        throw new Error(`git diff output has no new path for "${first}"`);
      }
      changes.push(
        letter === "R"
          ? { status: "R", path: second, oldPath: first }
          : { status: "A", path: second },
      );
      index += 3;
      continue;
    }
    if (letter === "A" || letter === "D") {
      changes.push({ status: letter, path: first });
    } else if (letter === "M" || letter === "T") {
      changes.push({ status: "M", path: first });
    } else {
      throw new Error(
        `git diff reported the status "${status}" for "${first}"`,
      );
    }
    index += 2;
  }
  return changes;
}

/** Parses `git ls-files --others --exclude-standard -z`: every file is an addition. */
export function parseUntracked(output: string): Change[] {
  return output
    .split("\0")
    .filter((path) => path !== "")
    .map((path) => ({ status: "A", path }));
}

export interface Options {
  base: string;
  workingTree: boolean;
}

export function parseArgs(argv: ReadonlyArray<string>): Options {
  const options: Options = { base: "origin/main", workingTree: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (arg === "--working-tree") {
      options.workingTree = true;
    } else if (arg === "--base" || arg.startsWith("--base=")) {
      const value = arg === "--base" ? argv[++index] : arg.slice(7);
      if (value === undefined || value === "" || value.startsWith("-")) {
        throw new Error("--base needs a git ref");
      }
      options.base = value;
    } else {
      throw new Error(`unknown argument "${arg}"`);
    }
  }
  return options;
}

// --- Git plumbing ---------------------------------------------------------

function git(
  cwd: string,
  args: string[],
): { ok: boolean; stdout: string; stderr: string } {
  const result = Bun.spawnSync(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    ok: result.exitCode === 0,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString().trim(),
  };
}

function gitOrThrow(cwd: string, args: string[]): string {
  const result = git(cwd, args);
  if (!result.ok) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout;
}

function main(argv: ReadonlyArray<string>): number {
  const options = parseArgs(argv);
  const cwd = gitOrThrow(process.cwd(), [
    "rev-parse",
    "--show-toplevel",
  ]).trim();
  const resolved = git(cwd, [
    "rev-parse",
    "--verify",
    "--quiet",
    "--end-of-options",
    `${options.base}^{commit}`,
  ]);
  if (!resolved.ok) {
    throw new Error(
      `the base ref "${options.base}" is not a commit in this repository (fetch it, or pass --base)`,
    );
  }
  const tip = resolved.stdout.trim();
  const mergeBase = git(cwd, ["merge-base", tip, "HEAD"]);
  const from = mergeBase.ok ? mergeBase.stdout.trim() : tip;
  const to = options.workingTree ? "the working tree" : "HEAD";
  const comparison = mergeBase.ok
    ? from === tip
      ? `${to} against ${options.base} (${from.slice(0, 12)}), an ancestor of HEAD`
      : `${to} against the merge base of ${options.base} and HEAD (${from.slice(0, 12)})`
    : `${to} against the tip of ${options.base} (${from.slice(0, 12)}): no merge base in this history, which is expected of a shallow checkout`;

  const diff = ["diff", "--name-status", "--find-renames", "-z", from];
  const changes = parseNameStatus(
    gitOrThrow(cwd, options.workingTree ? diff : [...diff, "HEAD"]),
  );
  if (options.workingTree) {
    changes.push(
      ...parseUntracked(
        gitOrThrow(cwd, ["ls-files", "--others", "--exclude-standard", "-z"]),
      ),
    );
  }

  const show = (ref: string) => (path: string) => {
    const result = git(cwd, ["show", `${ref}:${path}`]);
    return result.ok ? result.stdout : null;
  };
  const report = checkScope(changes, {
    base: show(from),
    head: options.workingTree
      ? (path) => {
          try {
            return readFileSync(join(cwd, path), "utf8");
          } catch {
            return null;
          }
        }
      : show("HEAD"),
  });
  console.log(formatReport(report, comparison));
  return report.violations.length === 0 ? 0 : 1;
}

if (import.meta.main) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (error) {
    console.error(
      `check-scripting-scope: could not run: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(2);
  }
}
