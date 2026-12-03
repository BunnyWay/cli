import { Context, type Effect } from "effect";

/** What a command prints. `log` is the result, on stdout; everything else is commentary, on stderr. */
export interface OutputService {
  /** A line of the command's result, on stdout. */
  readonly log: (text?: string) => Effect.Effect<void>;
  readonly info: (text: string) => Effect.Effect<void>;
  readonly success: (text: string) => Effect.Effect<void>;
  readonly warn: (text: string) => Effect.Effect<void>;
  readonly error: (text: string) => Effect.Effect<void>;
  readonly dim: (text: string) => Effect.Effect<void>;
  readonly accent: (text: string) => Effect.Effect<void>;
  /** A `--verbose` line. The caller decides whether verbose is on. */
  readonly debug: (text: string) => Effect.Effect<void>;
}

export class Output extends Context.Tag("@bunny.net/cli/Output")<
  Output,
  OutputService
>() {}
