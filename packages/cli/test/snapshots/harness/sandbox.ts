/**
 * One throwaway directory per scenario, and an environment built from nothing.
 *
 * Nothing is inherited from the machine: no real HOME, no profile, no PATH
 * beyond the stubs below. Locale and time zone are pinned, and the zone is not
 * UTC so that a date without a zone cannot hide behind a zero offset.
 */
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { VERSION } from "@/core/version.ts";

/** Obviously fake, and never shaped like a real key. Their count in any snapshot must be 0. */
export const TEST_KEYS = {
  env: "test-key-from-env",
  flag: "test-key-from-flag",
  profile: "test-key-from-profile",
} as const;

export type KeyLabel = keyof typeof TEST_KEYS;

export const PACKAGE_MANAGERS = ["bun", "pnpm", "yarn", "npm"] as const;
export type PackageManagerName = (typeof PACKAGE_MANAGERS)[number];

export interface ProjectFile {
  content: string;
  mode?: number;
}

export interface TemplateSpec {
  /** Files of the template repository, by relative path. */
  files: Record<string, string>;
  /** Symbolic links to create in the template, by relative path. */
  links?: Record<string, string>;
}

export interface SandboxOptions {
  /** Files to create under the working directory before the run. */
  files?: Record<string, string | ProjectFile>;
  /** Symbolic links to create under the working directory, by relative path. */
  links?: Record<string, string>;
  /** Create `<sandbox>/outside/`, a directory outside the project a planted link can point at. */
  outside?: boolean;
  /** Directory, relative to the working directory, the command runs in. */
  cwd?: string;
  /** Local template repositories, by the name they have under the mapped GitHub owner. */
  templates?: Record<string, TemplateSpec>;
  /** Package managers present on PATH. All four when omitted. */
  packageManagers?: ReadonlyArray<PackageManagerName>;
  /** Leave `git` off PATH, as on a machine without it. Not with `templates`, which the sandbox builds with git. */
  withoutGit?: boolean;
  /** Exit code of the stub package manager's `install`. */
  installExitCode?: number;
  /** Where the credential comes from. `none` leaves the run logged out. */
  auth?: KeyLabel | "none";
  /** A profile file to write; `{API}` in `api_url` is replaced by the fake's URL. */
  profile?: { name: string; apiUrl?: boolean };
  /** Leave `BUNNYNET_API_URL` unset (the profile's `api_url` must carry it). */
  noApiUrlEnv?: boolean;
  /** Extra variables, set by the caller of the CLI. */
  env?: Record<string, string>;
}

export interface Sandbox {
  root: string;
  /** The directory the command runs in. */
  cwd: string;
  /** The project root: the top of the recorded file tree. */
  work: string;
  env: Record<string, string>;
  guardLog: string;
  processLog: string;
  /** Text replaced in every snapshot: paths, the fakes' addresses, the CLI version. */
  normalise: (text: string) => string;
  cleanup: () => void;
}

/** GitHub owners whose repositories are served from the sandbox instead. */
export const MAPPED_OWNERS = ["BunnyWay", "example-org"] as const;

const which = (name: string): string => {
  const found = Bun.which(name);
  if (!found) throw new Error(`snapshot harness: ${name} is not installed`);
  return found;
};

// Shell builtins only: PATH holds nothing but these stubs.
function stubScript(log: string, exitFile: string): string {
  return `#!/bin/sh
name="\${0##*/}"
if [ -n "$BUNNYNET_API_KEY" ]; then key=present; else key=absent; fi
if [ -n "$BUNNYNET_API_URL" ]; then url=present; else url=absent; fi
printf '%s %s | cwd=%s | BUNNYNET_API_KEY=%s BUNNYNET_API_URL=%s SNAPSHOT_CALLER_VAR=%s\\n' "$name" "$*" "$PWD" "$key" "$url" "\${SNAPSHOT_CALLER_VAR:-absent}" >> "${log}"
if [ "$1" = "install" ] && [ -r "${exitFile}" ]; then
  read -r code < "${exitFile}"
  exit "$code"
fi
exit 0
`;
}

function git(cwd: string, env: Record<string, string>, ...args: string[]) {
  const result = Bun.spawnSync(["git", ...args], {
    cwd,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `snapshot harness: git ${args.join(" ")} failed: ${result.stderr.toString()}`,
    );
  }
  return result.stdout.toString();
}

/**
 * The nearest `bunny.jsonc` in `directory` or above it, if any. Anything of
 * that name counts, readable or not, as it does for the command.
 */
export function configAbove(directory: string): string | undefined {
  let current = directory;
  while (true) {
    const candidate = join(current, "bunny.jsonc");
    try {
      lstatSync(candidate);
      return candidate;
    } catch {
      // Not there: go on.
    }
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

/**
 * A sandbox under `base`, the system's temporary directory unless a test
 * of the harness says otherwise.
 *
 * `storageUrl` is the fake storage host's address, for a scenario that
 * asked for one: `BUNNYNET_STORAGE_URL` is then set to it, and the address
 * is replaced by `<STORAGE>` in every snapshot. Without it the variable is
 * not set by the harness.
 *
 * It refuses to exist below a `bunny.jsonc`: `bunny scripts deploy` reads
 * the nearest one upward, so a file above the sandbox would decide every
 * scenario that plants none, and each would record this machine and not the
 * command. The search has no stop marker to plant: that would be behaviour
 * of the command, which `bunny apps` does not have.
 */
export function createSandbox(
  options: SandboxOptions,
  apiUrl: string,
  base: string = tmpdir(),
  storageUrl?: string,
): Sandbox {
  const stray = configAbove(realpathSync(base));
  if (stray !== undefined) {
    throw new Error(
      `snapshot harness: ${stray} is above the sandboxes and would decide every scenario; move it, or point TMPDIR elsewhere`,
    );
  }
  const root = realpathSync(mkdtempSync(join(base, "bunny-snapshot-")));
  const home = join(root, "home");
  const cache = join(root, "cache");
  const bin = join(root, "bin");
  const work = join(root, "work");
  const logs = join(root, "logs");
  const templates = join(root, "templates");
  for (const dir of [home, cache, bin, work, logs, templates]) {
    mkdirSync(dir, { recursive: true });
  }

  const guardLog = join(logs, "guard.log");
  const processLog = join(logs, "processes.log");
  writeFileSync(guardLog, "");
  writeFileSync(processLog, "");

  // A fresh cache entry for this version: the update check then neither prints nor fetches.
  mkdirSync(join(cache, "bunnynet"), { recursive: true });
  writeFileSync(
    join(cache, "bunnynet", "update-check.json"),
    JSON.stringify({ latest: VERSION, checkedAt: Date.now() }),
  );

  const exitFile = join(bin, ".install-exit-code");
  if (options.installExitCode !== undefined) {
    writeFileSync(exitFile, `${options.installExitCode}\n`);
  }
  for (const name of options.packageManagers ?? PACKAGE_MANAGERS) {
    const path = join(bin, name);
    writeFileSync(path, stubScript(processLog, exitFile));
    chmodSync(path, 0o755);
  }
  // A browser must never open from a test.
  for (const name of ["open", "xdg-open"]) {
    const path = join(bin, name);
    writeFileSync(path, stubScript(processLog, exitFile));
    chmodSync(path, 0o755);
  }
  if (options.withoutGit && options.templates) {
    throw new Error(
      "snapshot harness: a scenario without git cannot have templates",
    );
  }
  if (!options.withoutGit) symlinkSync(which("git"), join(bin, "git"));
  symlinkSync(which("rm"), join(bin, "rm"));

  const gitConfig = join(root, "gitconfig");
  writeFileSync(
    gitConfig,
    MAPPED_OWNERS.map(
      (owner) =>
        `[url "file://${templates}/${owner}/"]\n\tinsteadOf = https://github.com/${owner}/\n`,
    ).join(""),
  );

  const env: Record<string, string> = {
    HOME: home,
    XDG_CACHE_HOME: cache,
    PATH: bin,
    LC_ALL: "en_US.UTF-8",
    TZ: "America/Los_Angeles",
    GIT_CONFIG_GLOBAL: gitConfig,
    GIT_CONFIG_NOSYSTEM: "1",
    // Fail closed: git may only read the local template repositories.
    GIT_ALLOW_PROTOCOL: "file",
    GIT_TERMINAL_PROMPT: "0",
    SNAPSHOT_GUARD_LOG: guardLog,
    ...(storageUrl === undefined ? {} : { BUNNYNET_STORAGE_URL: storageUrl }),
    ...options.env,
  };
  if (!options.noApiUrlEnv) env.BUNNYNET_API_URL = apiUrl;
  if ((options.auth ?? "env") === "env") {
    env.BUNNYNET_API_KEY = TEST_KEYS.env;
  }

  if (options.profile) {
    mkdirSync(join(home, ".config"), { recursive: true });
    writeFileSync(
      join(home, ".config", "bunnynet.json"),
      JSON.stringify({
        profiles: {
          [options.profile.name]: {
            api_key: TEST_KEYS.profile,
            ...(options.profile.apiUrl ? { api_url: apiUrl } : {}),
          },
        },
      }),
      { mode: 0o600 },
    );
  }

  // Each template is reachable under every mapped owner.
  for (const owner of MAPPED_OWNERS) {
    for (const [name, spec] of Object.entries(options.templates ?? {})) {
      const repo = join(templates, owner, name);
      mkdirSync(repo, { recursive: true });
      for (const [path, content] of Object.entries(spec.files)) {
        mkdirSync(dirname(join(repo, path)), { recursive: true });
        writeFileSync(join(repo, path), content);
      }
      for (const [path, target] of Object.entries(spec.links ?? {})) {
        mkdirSync(dirname(join(repo, path)), { recursive: true });
        symlinkSync(target.replaceAll("{SANDBOX}", root), join(repo, path));
      }
      const gitEnv = {
        PATH: bin,
        HOME: home,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "Snapshot",
        GIT_AUTHOR_EMAIL: "snapshot@example.com",
        GIT_COMMITTER_NAME: "Snapshot",
        GIT_COMMITTER_EMAIL: "snapshot@example.com",
      };
      git(repo, gitEnv, "init", "--quiet", "--initial-branch=main");
      git(repo, gitEnv, "add", "--all");
      git(repo, gitEnv, "commit", "--quiet", "--message", "template");
    }
  }

  for (const [path, file] of Object.entries(options.files ?? {})) {
    const target = join(work, path);
    mkdirSync(dirname(target), { recursive: true });
    const spec = typeof file === "string" ? { content: file } : file;
    writeFileSync(target, spec.content.replaceAll("{SANDBOX}", root));
    chmodSync(target, spec.mode ?? 0o644);
  }

  if (options.outside) mkdirSync(join(root, "outside"), { recursive: true });
  for (const [path, target] of Object.entries(options.links ?? {})) {
    mkdirSync(dirname(join(work, path)), { recursive: true });
    symlinkSync(target.replaceAll("{SANDBOX}", root), join(work, path));
  }

  const cwd = options.cwd ? join(work, options.cwd) : work;
  mkdirSync(cwd, { recursive: true });

  // The longer address first: one listener's port can be the start of the other's (`:5432`, `:54321`).
  const addresses: Array<[string, string]> = [[apiUrl, "<API>"]];
  if (storageUrl !== undefined) addresses.push([storageUrl, "<STORAGE>"]);
  addresses.sort(([a], [b]) => b.length - a.length);
  const normalise = (text: string): string =>
    addresses
      .reduce(
        (replaced, [address, word]) => replaced.replaceAll(address, word),
        text.replaceAll(root, "<SANDBOX>"),
      )
      .replaceAll(`bunny-cli/${VERSION}`, "bunny-cli/<VERSION>");

  return {
    root,
    cwd,
    work,
    env,
    guardLog,
    processLog,
    normalise,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

/**
 * Fail closed before an `init` scenario: if git would not rewrite the template
 * URL to the sandbox, the clone would leave the machine.
 */
export function assertTemplatesMapped(sandbox: Sandbox): void {
  for (const owner of MAPPED_OWNERS) {
    const rewritten = git(
      sandbox.cwd,
      sandbox.env,
      "ls-remote",
      "--get-url",
      `https://github.com/${owner}/probe`,
    ).trim();
    if (!rewritten.startsWith(`file://${sandbox.root}/`)) {
      throw new Error(
        `snapshot harness: git would reach ${rewritten}; the insteadOf mapping is missing`,
      );
    }
  }
}

const TEXT_LIMIT = 8 * 1024;

/** The file tree under `dir`: path, mode and content. `.git/` is named, not read. */
export function snapshotTree(dir: string, prefix = ""): string[] {
  if (!existsSync(dir)) return [];
  const lines: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    const shown = `${prefix}${name}`;
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) {
      lines.push(`${shown} -> ${readlinkSync(path)}`);
    } else if (stat.isDirectory()) {
      if (name === ".git") {
        lines.push(`${shown}/ (git repository, contents not recorded)`);
      } else {
        const children = snapshotTree(path, `${shown}/`);
        if (children.length === 0) lines.push(`${shown}/ (empty)`);
        lines.push(...children);
      }
    } else {
      const mode = (stat.mode & 0o777).toString(8).padStart(3, "0");
      lines.push(`${shown} ${mode}`);
      const content = readFileSync(path);
      if (content.length > TEXT_LIMIT) {
        lines.push(`    (${content.length} bytes)`);
      } else {
        for (const line of content.toString("utf-8").split("\n")) {
          lines.push(`    | ${line}`);
        }
      }
    }
  }
  return lines;
}
