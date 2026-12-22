/**
 * The `Terminal` port, live (`@bunny.net/domain`'s `kernel/ports/terminal.ts`):
 * `bunny apps console`'s session in a running container, as the released
 * CLI opens it.
 *
 * - The session is asked of the API (`POST /mc/apps/{app}/exec`, the run's
 *   credential in its header, like any request), which answers with a
 *   short-lived WebSocket URL and token. Both stay here: the token is the
 *   socket's first frame, never in a URL, an argument or a document, and
 *   `--verbose` withholds it (`token` is a secret field). The account key
 *   never goes near the socket.
 * - The socket is Node's own `WebSocket` (no dependency): binary frames are
 *   the terminal's bytes, a text frame `{"type":"resize"}` resizes it.
 * - A shell takes this terminal over: raw mode (every key, Ctrl-C too, is
 *   an `Input`), resizes followed, and raw mode undone when the scope ends,
 *   or when a signal would kill the process first.
 * - Ctrl-C from elsewhere (a command runs, so the terminal isn't raw) is an
 *   `Interrupt` the use case passes on.
 *
 * `ConsoleIo` (this terminal) and `ConsoleConnector` (the socket) are what
 * tests swap: no real terminal, no real socket.
 */
import { type ApiError, sendRaw } from "@bunny.net/catalogue";
import {
  type Frame,
  type Session,
  type SessionEvent,
  Terminal,
  type TerminalChoice,
  TerminalFailed,
} from "@bunny.net/domain";
import { Context, Duration, Effect, Layer, Queue, type Scope } from "effect";
import { Prompt } from "effect/cli";
import { outputMode, say } from "./output.ts";

/** How long the socket may take to open. */
export const CONNECT_TIMEOUT = Duration.seconds(15);

/** This terminal: what the session reads from and writes to. */
export interface ConsoleIo {
  /** Standard input and output are both a terminal. */
  readonly interactive: boolean;
  readonly size: () => { readonly cols: number; readonly rows: number } | undefined;
  /** The container's output, as it comes, on standard output. */
  readonly write: (data: string | Uint8Array) => void;
  /** Raw mode: every keystroke to `input`, resizes to `resize`. Returns what undoes it. */
  readonly takeOver: (on: {
    readonly input: (bytes: Uint8Array) => void;
    readonly resize: (cols: number, rows: number) => void;
  }) => () => void;
  /** Ctrl-C reaching the process. Returns what stops listening. */
  readonly onInterrupt: (handler: () => void) => () => void;
}

/** Signals that kill the process without "exit", so raw mode is undone by hand (128 + the signal's number). */
const FATAL_SIGNALS = { SIGHUP: 1, SIGQUIT: 3, SIGTERM: 15 } as const;

const nodeIo = (): ConsoleIo => ({
  interactive: process.stdin.isTTY === true && process.stdout.isTTY === true,
  size: () =>
    process.stdout.columns && process.stdout.rows
      ? { cols: process.stdout.columns, rows: process.stdout.rows }
      : undefined,
  write: (data) => {
    process.stdout.write(data);
  },
  takeOver: (on) => {
    const stdin = process.stdin;
    let raw = false;
    const restore = () => {
      if (raw) stdin.setRawMode?.(false);
      raw = false;
    };
    const signals = Object.entries(FATAL_SIGNALS).map(([signal, number]) => {
      const handler = () => {
        restore();
        process.exit(128 + number);
      };
      process.once(signal as NodeJS.Signals, handler);
      return [signal as NodeJS.Signals, handler] as const;
    });
    if (stdin.isTTY && stdin.setRawMode) {
      stdin.setRawMode(true);
      raw = true;
      process.once("exit", restore);
    }
    const onData = (chunk: Buffer | string) =>
      on.input(typeof chunk === "string" ? new TextEncoder().encode(chunk) : new Uint8Array(chunk));
    const onResize = () => {
      if (process.stdout.columns && process.stdout.rows) on.resize(process.stdout.columns, process.stdout.rows);
    };
    stdin.on("data", onData);
    stdin.resume();
    process.stdout.on("resize", onResize);
    return () => {
      restore();
      stdin.off("data", onData);
      stdin.pause();
      process.stdout.off("resize", onResize);
      process.off("exit", restore);
      for (const [signal, handler] of signals) process.off(signal, handler);
    };
  },
  onInterrupt: (handler) => {
    process.on("SIGINT", handler);
    return () => {
      process.off("SIGINT", handler);
    };
  },
});

/** This terminal. Real runs use the process's; tests give a fake one. */
export const ConsoleIo = Context.Reference<ConsoleIo>("bunny/cli/ConsoleIo", { defaultValue: nodeIo });

/** A socket to the session, as the port uses it. */
export interface ConsoleSocket {
  readonly send: (frame: Frame) => void;
  readonly close: (code: number, reason: string) => void;
}

/** What the socket tells the port. */
export interface ConsoleSocketEvents {
  readonly open: () => void;
  readonly message: (frame: Frame) => void;
  readonly close: (code: number, reason: string) => void;
}

export type ConsoleConnector = (url: string, on: ConsoleSocketEvents) => ConsoleSocket;

/** Node's WebSocket. */
export const webSocketConnector: ConsoleConnector = (url, on) => {
  const socket = new WebSocket(url);
  socket.binaryType = "arraybuffer";
  socket.addEventListener("open", () => on.open());
  socket.addEventListener("message", (event) =>
    on.message(event.data instanceof ArrayBuffer ? new Uint8Array(event.data) : String(event.data)),
  );
  socket.addEventListener("close", (event) => on.close(event.code, event.reason));
  // An error is followed by a close, which says how it ended.
  socket.addEventListener("error", () => {});
  return {
    send: (frame) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(frame);
    },
    close: (code, reason) => {
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
        socket.close(code, reason);
      }
    },
  };
};

/** How the port reaches the session. Tests swap in a scripted container. */
export const ConsoleConnector = Context.Reference<ConsoleConnector>("bunny/cli/ConsoleConnector", {
  defaultValue: () => webSocketConnector,
});

/** The API's answer: where the session is, and the token it takes first. */
interface ExecSession {
  readonly url?: unknown;
  readonly token?: unknown;
}

/** Ask the API for a session in the container. */
const execSession = (app: string, pod: string, container: string) =>
  Effect.gen(function* () {
    const refused = (status: number, said: string | undefined) =>
      status === 403
        ? new TerminalFailed({
            reason: "The console isn't available for this account",
            hint: "Ask bunny.net support to enable it.",
          })
        : status === 404
          ? new TerminalFailed({
              reason: `Pod ${pod} or its container is gone`,
              hint: "It may have been replaced by a rollout. Run the command again to pick a running one.",
            })
          : new TerminalFailed({ reason: `The API refused the console session (${status})${said ? `: ${said}` : ""}` });
    const answer = yield* sendRaw({
      method: "POST",
      path: `/mc/apps/${encodeURIComponent(app)}/exec`,
      body: { podName: pod, containerName: container },
    }).pipe(
      Effect.catchIf(
        (error) => error._tag === "ApiRejected",
        (error) => {
          const rejected = error as { readonly status: number; readonly message: string };
          return Effect.fail(refused(rejected.status, undefined));
        },
      ),
    );
    if (answer.status >= 400) {
      const said = (answer.body as { readonly message?: unknown } | undefined)?.message;
      return yield* refused(answer.status, typeof said === "string" ? said : undefined);
    }
    const { url, token } = (answer.body ?? {}) as ExecSession;
    if (typeof url !== "string" || typeof token !== "string" || url === "" || token === "") {
      return yield* new TerminalFailed({ reason: "The API didn't say where the console session is" });
    }
    return { url, token };
  });

/** The live port, over this terminal and the socket the run uses. */
export const terminalLive: Layer.Layer<Terminal, never, Prompt.Environment> = Layer.effect(
  Terminal,
  Effect.gen(function* () {
    const io = yield* ConsoleIo;
    const connect = yield* ConsoleConnector;
    const prompting = yield* Effect.context<Prompt.Environment>();
    const json = (yield* outputMode) === "json";

    const open = (
      target: { readonly app: string; readonly pod: string; readonly container: { readonly id: string } },
      options: { readonly raw: boolean },
    ): Effect.Effect<Session, TerminalFailed | ApiError, Scope.Scope> =>
      Effect.gen(function* () {
        const { url, token } = yield* execSession(target.app, target.pod, target.container.id);
        const events = yield* Queue.unbounded<SessionEvent>();
        let opened = false;
        let closed = false;
        let refused: TerminalFailed | undefined;
        let wake: (() => void) | undefined;
        const socket = connect(url, {
          open: () => {
            opened = true;
            wake?.();
          },
          message: (frame) => {
            if (!closed) Queue.offerUnsafe(events, { _tag: "Output", frame });
          },
          close: (code, reason) => {
            if (closed) return;
            closed = true;
            if (!opened) {
              refused = new TerminalFailed({
                reason: "Couldn't connect to the console session",
                hint: reason || "The session may have expired; try again.",
              });
              wake?.();
              return;
            }
            Queue.offerUnsafe(events, { _tag: "Closed", code, reason });
          },
        });
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            if (!closed) socket.close(1000, "closed");
            closed = true;
          }),
        );
        if (!opened && !refused) {
          yield* Effect.callback<void>((resume) => {
            wake = () => resume(Effect.void);
          }).pipe(
            Effect.timeoutOrElse({
              duration: CONNECT_TIMEOUT,
              orElse: () =>
                Effect.fail(
                  new TerminalFailed({
                    reason: "Timed out connecting to the console session",
                    hint: "Check your connection and try again.",
                  }),
                ),
            }),
          );
        }
        if (refused) return yield* refused;
        // The session's token, first and only here: never in the URL, never shown.
        socket.send(token);
        const stopInterrupts = io.onInterrupt(() => Queue.offerUnsafe(events, { _tag: "Interrupt" }));
        yield* Effect.addFinalizer(() => Effect.sync(stopInterrupts));
        if (options.raw) {
          const restore = io.takeOver({
            input: (bytes) => Queue.offerUnsafe(events, { _tag: "Input", bytes }),
            resize: (cols, rows) => Queue.offerUnsafe(events, { _tag: "Resize", cols, rows }),
          });
          yield* Effect.addFinalizer(() => Effect.sync(restore));
        }
        return {
          send: (frame) => Effect.sync(() => socket.send(frame)),
          next: Queue.take(events),
          poll: Queue.poll(events),
          close: (code, reason) =>
            Effect.sync(() => {
              if (closed) return;
              closed = true;
              socket.close(code, reason);
            }),
        } satisfies Session;
      });

    return {
      interactive: io.interactive,
      size: io.size(),
      choose: (message: string, choices: ReadonlyArray<TerminalChoice>) =>
        Prompt.run(
          Prompt.Select({
            message,
            choices: choices.map((choice) => ({
              title: choice.title,
              value: choice.value,
              ...(choice.description ? { description: choice.description } : {}),
            })),
          }),
        ).pipe(
          Effect.provide(prompting),
          Effect.mapError(() => new TerminalFailed({ reason: `Nothing was picked: ${message.toLowerCase()} needed` })),
        ),
      // With JSON output the use case keeps the output for the document, so nothing goes to stdout as it comes.
      write: (data: string | Uint8Array) => (json ? Effect.void : Effect.sync(() => io.write(data))),
      say: (line: string) => say(line),
      open,
    };
  }),
);
