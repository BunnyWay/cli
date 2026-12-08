import { Context, Data, type Effect } from "effect";

/** The command could not be started: no such executable, or the system refused. */
export class ProcessNotStarted extends Data.TaggedError("ProcessNotStarted")<{
  /** The executable, as given. Never its arguments, which may hold a URL with credentials. */
  readonly executable: string;
}> {}

export type ProcessArguments = readonly [executable: string, ...string[]];

export interface ProcessOptions {
  readonly cwd?: string;
}

export interface ProcessResult {
  readonly exitCode: number;
  /** What the process wrote to stderr. Its stdout is discarded. */
  readonly stderr: string;
}

export interface ProcessRunnerService {
  /**
   * Run a command, given as an argument array and never through a shell, and
   * wait for it. A non-zero exit is a result, not a failure; an executable
   * that cannot be started is.
   *
   * An implementation that starts real processes owes three more things,
   * which a contract shared with an in-memory one cannot state: the child
   * does not receive the host's own credentials, its stdout does not reach
   * the host's, and it is killed when the calling fiber is interrupted. The
   * implementation's own tests hold them.
   */
  readonly run: (
    command: ProcessArguments,
    options?: ProcessOptions,
  ) => Effect.Effect<ProcessResult, ProcessNotStarted>;
}

export class ProcessRunner extends Context.Tag(
  "@bunny.net/effect-kit/ProcessRunner",
)<ProcessRunner, ProcessRunnerService>() {}
