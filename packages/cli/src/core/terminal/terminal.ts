import { emitKeypressEvents } from "node:readline";
import { Terminal } from "@effect/platform";
import { Effect, Exit, Mailbox, Option } from "effect";

/** `@effect/platform`'s Terminal over this process: keys from stdin in raw mode, frames on stderr so stdout stays the command's output. */
export const processTerminal = Terminal.Terminal.of({
  columns: Effect.sync(() => process.stderr.columns ?? 80),
  rows: Effect.sync(() => process.stderr.rows ?? 24),
  isTTY: Effect.sync(() =>
    Boolean(process.stdin.isTTY && process.stderr.isTTY),
  ),
  readInput: Effect.gen(function* () {
    const input = yield* Mailbox.make<Terminal.UserInput>();
    const stdin = process.stdin;
    emitKeypressEvents(stdin);
    const originalRaw = stdin.isRaw;
    if (stdin.isTTY) stdin.setRawMode(true);
    const onKey = (
      text: string | undefined,
      key: {
        name?: string;
        ctrl?: boolean;
        meta?: boolean;
        shift?: boolean;
      } = {},
    ) => {
      // Ctrl-C and Ctrl-D end the input, which the prompt reads as a quit.
      if (key.ctrl && (key.name === "c" || key.name === "d"))
        return input.unsafeDone(Exit.void);
      input.unsafeOffer({
        input: Option.fromNullable(text),
        key: {
          name: key.name ?? "",
          ctrl: Boolean(key.ctrl),
          meta: Boolean(key.meta),
          shift: Boolean(key.shift),
        },
      });
    };
    const onEnd = () => input.unsafeDone(Exit.void);
    stdin.on("keypress", onKey);
    stdin.once("end", onEnd);
    stdin.resume();
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        stdin.off("keypress", onKey);
        stdin.off("end", onEnd);
        if (stdin.isTTY) stdin.setRawMode(originalRaw);
        stdin.pause();
      }),
    );
    return input;
  }),
  readLine: Effect.fail(new Terminal.QuitException()),
  display: (text) => Effect.sync(() => void process.stderr.write(text)),
});
