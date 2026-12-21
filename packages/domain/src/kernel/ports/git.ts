/**
 * The port to git: the repository a directory is in (its root, the commit
 * checked out, whether anything differs from it), and the two changes a
 * new project needs, cloning a template and starting a repository. Reads
 * run in a dry run too (as reads go through the `Api` port); changes are
 * planned: its planning form is `gitOverProcess` over `processPlanning`,
 * which runs read-only programs and records the rest.
 *
 * `gitOverProcess` is the only adapter that runs anything: the `git` program
 * through the `Process` port. A use case that uses git needs `git` in the IR,
 * not `process`: how the port is answered is the adapter's business.
 */
import { Context, Data, Effect, Layer, Option } from "effect";
import type { LocalPlan } from "./plan.ts";
import { commandLine, Process, type ProcessRequest } from "./process.ts";

/** Git ran and said no: a clone that couldn't reach the repository, a directory that isn't empty. */
export class GitFailed extends Data.TaggedError("GitFailed")<{
  readonly action: string;
  readonly reason: string;
}> {
  override get message() {
    return `Couldn't ${this.action}${this.reason ? `: ${this.reason}` : ""}`;
  }
  get hint() {
    return "Check the repository's address and your network, and that git is installed.";
  }
}

export interface Repository {
  /** The repository's top directory. */
  readonly root: string;
  /** The full sha of the commit checked out (HEAD). */
  readonly sha: string;
  /**
   * Something differs from that commit: a change, staged or not, or a file
   * git doesn't ignore and doesn't track. A status git couldn't give counts
   * as dirty, so a sha is never claimed for files it may not describe.
   */
  readonly dirty: boolean;
}

export interface GitService {
  /** The repository `dir` is in; none when it isn't in one, it has no commit yet, or git isn't installed. */
  readonly repository: (dir: string) => Effect.Effect<Option.Option<Repository>>;
  /**
   * Copy the latest commit of `url` into `dir`, which mustn't exist yet:
   * only that commit, no history (`--depth 1`). `dir` keeps the clone's
   * `.git`; a template's user removes it.
   */
  readonly clone: (url: string, dir: string) => Effect.Effect<void, GitFailed>;
  /** Start an empty repository in `dir`. */
  readonly init: (dir: string) => Effect.Effect<void, GitFailed>;
}

export class Git extends Context.Service<Git, GitService>()("@bunny.net/domain/Git") {}

const git = (dir: string, args: ReadonlyArray<string>): ProcessRequest => ({
  command: "git",
  args,
  cwd: dir,
  io: "capture",
  readOnly: true,
});

const cloneArgs = (url: string, dir: string) => ["clone", "--depth", "1", "--", url, dir];

/**
 * The port for a dry run, over the port it wraps: the repository is read
 * as usual, and a clone or a new repository is recorded in `plan`.
 */
export const gitPlanning = (plan: LocalPlan): Layer.Layer<Git, never, Git> =>
  Layer.effect(
    Git,
    Effect.map(Git, (through) => ({
      repository: through.repository,
      clone: (url, dir) =>
        Effect.sync(
          () => void plan.steps.push(`would run \`${commandLine({ command: "git", args: cloneArgs(url, dir) })}\``),
        ),
      init: (dir) => Effect.sync(() => void plan.steps.push(`would run \`git init\` in ${dir}`)),
    })),
  );

/** Run a git command that changes something; a non-zero exit, or no git, is `GitFailed`. */
const change = (process: Process["Service"], action: string, request: ProcessRequest) =>
  process.run(request).pipe(
    Effect.mapError((error) => new GitFailed({ action, reason: error.message })),
    Effect.flatMap((result) =>
      result.exitCode === 0
        ? Effect.void
        : Effect.fail(new GitFailed({ action, reason: (result.stderr.trim().split("\n").pop() ?? "").trim() })),
    ),
  );

/** Git, by running `git rev-parse`, `git status`, `git clone` and `git init` through the `Process` port. */
export const gitOverProcess: Layer.Layer<Git, never, Process> = Layer.effect(
  Git,
  Effect.map(Process, (process) => ({
    // `--` ends the options, so a URL can't be read as one.
    clone: (url, dir) =>
      change(process, `clone ${url}`, {
        command: "git",
        args: cloneArgs(url, dir),
        io: "capture",
      }),
    init: (dir) => change(process, `start a git repository in ${dir}`, { command: "git", args: ["init"], cwd: dir }),
    repository: (dir) =>
      Effect.gen(function* () {
        const head = yield* process.run(git(dir, ["rev-parse", "--show-toplevel", "HEAD"]));
        const [root, sha] = head.stdout.trim().split("\n");
        if (head.exitCode !== 0 || !root || !sha || !/^[0-9a-f]{40,64}$/.test(sha)) return Option.none<Repository>();
        const status = yield* process
          .run(git(dir, ["status", "--porcelain"]))
          .pipe(Effect.orElseSucceed(() => ({ exitCode: 1, stdout: "", stderr: "" })));

        return Option.some({ root, sha, dirty: status.exitCode !== 0 || status.stdout.trim() !== "" });
      }).pipe(
        // Not installed, or not runnable: not a repository as far as anyone here can tell.
        Effect.catchTag("ProcessFailed", () => Effect.succeed(Option.none<Repository>())),
      ),
  })),
);

/** What a test's git did: clones as `url → dir`, and directories made repositories. */
export interface GitLog {
  readonly cloned: Array<{ readonly url: string; readonly dir: string }>;
  readonly initialised: Array<string>;
}

/**
 * One repository for any directory (or none), for tests. Each directory
 * asked about lands in `asked`. A clone calls `onClone` (a test fills its
 * in-memory workspace with the template there), or fails with what it returns.
 */
export const gitInMemory = (
  repository: Repository | undefined,
  asked: Array<string> = [],
  options: {
    readonly log?: GitLog;
    readonly onClone?: (url: string, dir: string) => string | undefined;
  } = {},
) =>
  Layer.succeed(Git, {
    repository: (dir) =>
      Effect.sync(() => {
        asked.push(dir);
        return Option.fromNullishOr(repository);
      }),
    clone: (url, dir) =>
      Effect.suspend(() => {
        options.log?.cloned.push({ url, dir });
        const refused = options.onClone?.(url, dir);
        return refused ? Effect.fail(new GitFailed({ action: `clone ${url}`, reason: refused })) : Effect.void;
      }),
    init: (dir) => Effect.sync(() => void options.log?.initialised.push(dir)),
  });
