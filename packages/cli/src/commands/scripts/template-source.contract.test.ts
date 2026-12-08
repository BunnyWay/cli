import { afterAll, beforeAll } from "bun:test";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runContract } from "@bunny.net/effect-kit/testing";
import { customTemplate } from "@bunny.net/scripting";
import {
  gitTemplateSource,
  TEMPLATE_FILE,
  type TemplateSourceSubject,
  templateSourceContract,
} from "@bunny.net/scripting/testing";
import { Effect, Option, type Scope } from "effect";
import { liveProcessRunner } from "@/core/effect/host/process-runner.ts";
import { temporaryDirectory } from "@/core/effect/testing/temporary-directory.ts";

/**
 * What git is run with, here and inside the adapter, which hands its child
 * the process's environment: no configuration of the machine's or the
 * person's, a fixed identity, nothing signed, messages in one language,
 * and no transport but local files, so nothing can leave the machine.
 */
const pinned = (home: string): Record<string, string> => ({
  HOME: home,
  GIT_CONFIG_GLOBAL: join(home, "gitconfig"),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_ALLOW_PROTOCOL: "file",
  GIT_TERMINAL_PROMPT: "0",
  GIT_AUTHOR_NAME: "Contract",
  GIT_AUTHOR_EMAIL: "contract@example.com",
  GIT_COMMITTER_NAME: "Contract",
  GIT_COMMITTER_EMAIL: "contract@example.com",
  LC_ALL: "C",
});

/**
 * The adapter hands its child the process's environment, so the pinned
 * variables are set on the process: once for this file, before its first
 * case, and put back after its last. Not per case: a case that outlived
 * its time limit would put them back under the next one, or leave them
 * set for the files that run after this one.
 */
const HOME = realpathSync(mkdtempSync(join(tmpdir(), "bunny-git-home-")));
const ENVIRONMENT = pinned(HOME);
const before = new Map<string, string | undefined>();

beforeAll(() => {
  writeFileSync(join(HOME, "gitconfig"), "[commit]\n\tgpgsign = false\n");
  for (const [name, value] of Object.entries(ENVIRONMENT)) {
    before.set(name, process.env[name]);
    process.env[name] = value;
  }
});

afterAll(() => {
  for (const [name, value] of before) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(HOME, { recursive: true, force: true });
});

const git = (cwd: string, env: Record<string, string>, ...args: string[]) => {
  const result = Bun.spawnSync(["git", ...args], {
    cwd,
    env: { ...env, PATH: process.env.PATH ?? "" },
    stdout: "ignore",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  }
};

const present = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

/** The adapter over git, on the CLI's own process runner, a real `git` and a repository on this machine given as an absolute path. */
const overGit: Effect.Effect<TemplateSourceSubject, never, Scope.Scope> =
  Effect.gen(function* () {
    const sandbox = yield* temporaryDirectory("template-source");
    const repository = join(sandbox, "template");
    const taken = join(sandbox, "taken");
    mkdirSync(taken, { recursive: true });
    writeFileSync(join(taken, "keep"), "kept");
    const environment = ENVIRONMENT;
    symlinkSync(join(sandbox, "nowhere"), join(sandbox, "dangling"));
    mkdirSync(dirname(join(repository, TEMPLATE_FILE.path)), {
      recursive: true,
    });
    writeFileSync(join(repository, TEMPLATE_FILE.path), TEMPLATE_FILE.text);
    git(repository, environment, "init", "--quiet", "--initial-branch=main");
    git(repository, environment, "add", "--all");
    git(repository, environment, "commit", "--quiet", "--message", "template");
    return {
      source: gitTemplateSource(liveProcessRunner),
      // An absolute path is no `owner/repo` shorthand, so it is cloned as given.
      template: customTemplate(repository, "standalone"),
      unfetchable: customTemplate(join(sandbox, "no-such"), "standalone"),
      free: join(sandbox, "free"),
      taken,
      dangling: join(sandbox, "dangling"),
      join,
      read: (path) =>
        Effect.sync(() => {
          try {
            return Option.some(readFileSync(path, "utf-8"));
          } catch {
            return Option.none();
          }
        }),
      exists: (path) => Effect.sync(() => present(path)),
    };
  });

runContract(templateSourceContract, {
  "over git, on the CLI's process runner": overGit,
});
