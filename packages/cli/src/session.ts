/**
 * Standard input, for an action with a `session` (`db shell`): what's piped
 * in is the session's field, and at a terminal the person types entries
 * one after another. Reading it is the interface's, like reading flags.
 */
import { createInterface } from "node:readline";
import type * as Ir from "@bunny.net/ir";
import { Context, Effect, Option, type Scope } from "effect";

/** Shows `prompt`, then the line typed: none once the person leaves (Ctrl+D, Ctrl+C). */
export type ReadLine = (prompt: string) => Effect.Effect<Option.Option<string>>;

export interface StdinService {
  /** A person types here; otherwise it's a pipe, a file or nothing. */
  readonly isTerminal: boolean;
  /** Everything piped in. */
  readonly readAll: Effect.Effect<string>;
  /** Lines typed at the terminal, for as long as the scope lasts. */
  readonly lines: Effect.Effect<ReadLine, never, Scope.Scope>;
}

const stdinLive: StdinService = {
  isTerminal: process.stdin.isTTY === true,
  readAll: Effect.promise(async () => {
    const chunks: Array<Buffer> = [];
    for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks).toString("utf8");
  }),
  lines: Effect.acquireRelease(
    Effect.sync(() => {
      const lines = createInterface({ input: process.stdin, output: process.stdout, terminal: true, historySize: 500 });
      let closed = false;
      lines.on("close", () => {
        closed = true;
      });
      // Ctrl+C leaves the shell, as Ctrl+D does, rather than stopping the CLI part-way.
      lines.on("SIGINT", () => lines.close());
      return { lines, isClosed: () => closed };
    }),
    ({ lines }) => Effect.sync(() => lines.close()),
  ).pipe(
    Effect.map(
      ({ lines, isClosed }): ReadLine =>
        (prompt) =>
          Effect.callback<Option.Option<string>>((resume) => {
            if (isClosed()) return resume(Effect.succeed(Option.none()));
            const onClose = () => resume(Effect.succeed(Option.none()));
            lines.once("close", onClose);
            lines.question(prompt, (answer) => {
              lines.off("close", onClose);
              resume(Effect.succeed(Option.some(answer)));
            });
          }),
    ),
  ),
};

/** Standard input. Real runs read the process's; tests give text, or lines typed. */
export const Stdin = Context.Reference<StdinService>("bunny/cli/Stdin", { defaultValue: () => stdinLive });

type Session = NonNullable<Ir.ObjectAction["session"]>;

/** `sql> ` continues as `...> `. */
const continuation = (prompt: string) => `${".".repeat(Math.max(3, prompt.trimEnd().length - 1))}> `;

/**
 * The next entry typed: lines joined until one ends with the session's
 * `end` (`;`), or one line starting with `commands` (`.tables`). None when
 * the person quits: Ctrl+D, or an entry in `quit`. Blank lines are skipped.
 */
export const nextEntry = (session: Session, readLine: ReadLine) =>
  Effect.gen(function* () {
    let entry = "";
    while (true) {
      const line = yield* readLine(entry === "" ? session.prompt : continuation(session.prompt));
      if (Option.isNone(line)) return Option.none<string>();
      if (entry === "" && line.value.trim() === "") continue;
      entry = entry === "" ? line.value : `${entry}\n${line.value}`;
      const trimmed = entry.trim();
      const command = session.commands !== undefined && trimmed.startsWith(session.commands);
      if ((session.quit ?? []).includes(trimmed.replace(/;+$/, ""))) return Option.none<string>();
      if (command || session.end === undefined || trimmed.endsWith(session.end)) return Option.some(trimmed);
    }
  });
