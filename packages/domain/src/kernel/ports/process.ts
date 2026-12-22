/**
 * The port to programs on this machine: a build, `git`, a package manager,
 * a database shell. The CLI's adapter spawns them (`packages/cli/src/local.ts`,
 * over Effect's `ChildProcessSpawner`); nothing below the CLI can.
 *
 * Why a port of our own rather than Effect's `ChildProcessSpawner` in use
 * cases: a dry run needs to say what it would run and not run it, a test
 * needs to answer by command line without spawning anything, the rule that
 * a child never inherits the CLI's credentials belongs in one place, and an
 * action that runs programs says so in the IR (`needs: ["process"]`), so
 * MCP never offers it. Effect's spawner is what the live adapter is built on.
 */
import { Context, Data, Effect, Layer, type Redacted } from "effect";
import type { LocalPlan } from "./plan.ts";

export interface ProcessRequest {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  /** Where it runs. Default: the CLI's own working directory. */
  readonly cwd?: string;
  /** Variables set for the child, over what it inherits. Always passed, credentials or not. */
  readonly env?: Readonly<Record<string, string>>;
  /**
   * `true`: let the child inherit the CLI's own bunny.net credentials from
   * the environment (`BUNNYNET_API_KEY`, `BUNNY_API_KEY`). `"stdin"`: hand the run's API key
   * to the child on its standard input and nowhere else (`docker login
   * --password-stdin`), so it's never in an argument or the environment; the
   * use case never sees it either. Default: they're removed, so a build
   * script or a package's install hook never sees the account key unasked.
   */
  readonly credentials?: boolean | "stdin";
  /**
   * Text handed to the child on its standard input and nowhere else: a
   * secret a keychain program stores (`secret-tool store`), so it's never in
   * an argument `ps` shows, a plan or `--verbose`. Not with `credentials:
   * "stdin"` or `io: "interactive"`, which use standard input themselves.
   */
  readonly input?: Redacted.Redacted<string>;
  /**
   * `capture` (default): stdout and stderr come back as text, nothing is
   * shown. `stream`: both are shown on stderr as they come (stdout stays the
   * command's own, text or JSON) and nothing comes back. `interactive`: the
   * terminal is the child's (a shell), stdin included.
   */
  readonly io?: "capture" | "stream" | "interactive";
  /**
   * It changes nothing (`git rev-parse`), so a dry run runs it, as a dry run
   * reads through the `Api` port. Default: a dry run records it instead.
   */
  readonly readOnly?: boolean;
}

export interface ProcessResult {
  /** Not a failure when it isn't 0: what a non-zero exit means is the caller's call. */
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** It couldn't be run at all: not installed, not executable, killed. */
export class ProcessFailed extends Data.TaggedError("ProcessFailed")<{
  readonly command: string;
  readonly reason: string;
  /** The program isn't there (not installed, not on `PATH`). */
  readonly missing?: boolean;
}> {
  override get message() {
    return this.missing
      ? `${this.command} isn't installed, or isn't on your PATH`
      : `Couldn't run ${this.command}: ${this.reason}`;
  }
  get hint() {
    return this.missing ? `Install ${this.command}, then try again.` : undefined;
  }
}

export interface ProcessService {
  readonly run: (request: ProcessRequest) => Effect.Effect<ProcessResult, ProcessFailed>;
}

export class Process extends Context.Service<Process, ProcessService>()("@bunny.net/domain/Process") {}

/** Run a program through the port. */
export const runProcess = (request: ProcessRequest) => Process.use((process) => process.run(request));

const quote = (word: string) => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`);

/** The command line as a person would type it, for plans and messages: `npm run build`. */
export const commandLine = (request: Pick<ProcessRequest, "command" | "args">) =>
  [request.command, ...request.args].map(quote).join(" ");

/**
 * The port for a dry run, over the port it wraps: a `readOnly` program runs
 * (so `git` still answers), anything else is recorded in `plan` and answered
 * with a clean exit and no output.
 */
export const processPlanning = (plan: LocalPlan): Layer.Layer<Process, never, Process> =>
  Layer.effect(
    Process,
    Effect.map(Process, (through) => ({
      run: (request) =>
        request.readOnly
          ? through.run(request)
          : Effect.sync(() => {
              plan.steps.push(`would run \`${commandLine(request)}\`${request.cwd ? ` in ${request.cwd}` : ""}`);
              return { exitCode: 0, stdout: "", stderr: "" };
            }),
    })),
  );

/**
 * The port over a function, for tests: it gets each request (recorded in
 * `calls`) and answers with the result, or a failure. Nothing is spawned.
 */
export const processInMemory = (
  answer: (request: ProcessRequest) => Partial<ProcessResult> | ProcessFailed,
  calls: Array<ProcessRequest> = [],
) =>
  Layer.succeed(Process, {
    run: (request) =>
      Effect.suspend(() => {
        calls.push(request);
        const answered = answer(request);
        return answered instanceof ProcessFailed
          ? Effect.fail(answered)
          : Effect.succeed({ exitCode: 0, stdout: "", stderr: "", ...answered });
      }),
  });
