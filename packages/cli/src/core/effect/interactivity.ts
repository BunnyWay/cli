import { Context, type Effect } from "effect";
import type { OutputFormat } from "@/core/types.ts";

/**
 * Who is at the other end. Separate questions, because the commands ask
 * different ones and their answers differ when only one end is a terminal.
 */
export interface InteractivityService {
  /**
   * Whether a question can be asked and its answer read: both ends are a
   * terminal and the output is not JSON. `isInteractive` in `core/ui.ts`.
   */
  readonly canPrompt: (output: OutputFormat) => Effect.Effect<boolean>;
  /**
   * Whether a person is reading stdout: it is a terminal and the output is
   * not JSON, whatever stdin is. A command that asks nothing but prints for
   * a person decides on this.
   */
  readonly stdoutIsTerminal: (output: OutputFormat) => Effect.Effect<boolean>;
  /** Whether stdin is a terminal, the one condition under which `core/ui.ts` opens a prompt. */
  readonly stdinIsTerminal: () => Effect.Effect<boolean>;
}

export class Interactivity extends Context.Tag("@bunny.net/cli/Interactivity")<
  Interactivity,
  InteractivityService
>() {}
