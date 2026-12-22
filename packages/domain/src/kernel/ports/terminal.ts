/**
 * The port to a person's terminal, and to a session in a running container
 * that takes it over: `bunny apps console`.
 *
 * The adapter opens the session: it asks the API for one (`POST
 * /apps/{appId}/exec`, with the account key the run already sends), gets a
 * short-lived WebSocket URL and token back, connects, and sends the token
 * as the first frame, as the released CLI does. The token and the URL stay
 * in the adapter: a use case, a plan or `--verbose` never sees them, and the
 * account key never goes near the WebSocket.
 *
 * What a use case gets is a `Session`: frames to send, and one queue of
 * everything that happens (the container's output, this terminal's
 * keystrokes and resizes, Ctrl-C, the close). The protocol on top (Ctrl-]
 * to leave, a command typed between markers that carry its exit code back)
 * is the use case's, in `apps/console.ts`, so it's tested here, over
 * `terminalInMemory`, which scripts the container's side.
 *
 * | Adapter              | For                                                                  |
 * | -------------------- | -------------------------------------------------------------------- |
 * | live (`packages/cli`)| The exec request, a WebSocket, raw mode on this terminal             |
 * | `terminalPlanning`   | `--dry-run`: picks still asked, no session (`would open a shell …`)  |
 * | `terminalInMemory`   | Tests: a scripted container, scripted keystrokes and picks           |
 */
import type { ApiError } from "@bunny.net/catalogue";
import { Context, Data, Effect, Layer, type Option, Queue, type Scope } from "effect";
import type { LocalPlan } from "./plan.ts";

/** Where a session goes: an app's pod, and one of its containers (the API wants its id). */
export interface ShellTarget {
  readonly app: string;
  readonly pod: string;
  readonly container: { readonly id: string; readonly name: string };
}

/** A frame either way: bytes, or text (the token, a resize). */
export type Frame = string | Uint8Array;

/** What happens during a session, in order. */
export type SessionEvent =
  /** The container wrote something. */
  | { readonly _tag: "Output"; readonly frame: Frame }
  /** The person typed something (only when the session took the terminal over). */
  | { readonly _tag: "Input"; readonly bytes: Uint8Array }
  /** This terminal changed size. */
  | { readonly _tag: "Resize"; readonly cols: number; readonly rows: number }
  /** Ctrl-C reached this process (a command runs; a shell gets it as input instead). */
  | { readonly _tag: "Interrupt" }
  /** The session closed, from either side, or the connection dropped. */
  | { readonly _tag: "Closed"; readonly code: number; readonly reason: string };

export interface SessionOptions {
  /** Take this terminal over: raw mode, every keystroke (Ctrl-C too) an `Input`, until the scope ends. */
  readonly raw: boolean;
}

/** An open session, until its scope closes it. */
export interface Session {
  readonly send: (frame: Frame) => Effect.Effect<void>;
  /** The next thing that happened. */
  readonly next: Effect.Effect<SessionEvent>;
  /** The next thing that happened, if anything has yet. */
  readonly poll: Effect.Effect<Option.Option<SessionEvent>>;
  /** Close it from this side; the scope ending closes it too. */
  readonly close: (code: number, reason: string) => Effect.Effect<void>;
}

/** The terminal couldn't do it: no session (the console isn't enabled, the pod went away), no terminal. */
export class TerminalFailed extends Data.TaggedError("TerminalFailed")<{
  readonly reason: string;
  readonly hint?: string;
}> {
  override get message() {
    return this.reason;
  }
}

export interface TerminalChoice {
  readonly title: string;
  readonly value: string;
  readonly description?: string;
}

export interface TerminalService {
  /** A person is at both ends (standard input and output are a terminal): they can pick, and a shell can take over. */
  readonly interactive: boolean;
  /** Its size, when it's a terminal. */
  readonly size: { readonly cols: number; readonly rows: number } | undefined;
  /** Ask the person to pick one. Only asked when `interactive`. */
  readonly choose: (message: string, choices: ReadonlyArray<TerminalChoice>) => Effect.Effect<string, TerminalFailed>;
  /** Show the container's output on standard output. With JSON output it's kept for the document instead. */
  readonly write: (text: string | Uint8Array) => Effect.Effect<void>;
  /** A line for the person (`Press Ctrl-] to disconnect`), on standard error when someone's watching. */
  readonly say: (line: string) => Effect.Effect<void>;
  /** A session in the container, connected and authenticated, for as long as the scope lasts. */
  readonly open: (
    target: ShellTarget,
    options: SessionOptions,
  ) => Effect.Effect<Session, TerminalFailed | ApiError, Scope.Scope>;
}

export class Terminal extends Context.Service<Terminal, TerminalService>()("@bunny.net/domain/Terminal") {}

/** How a plan names a session. */
const described = (target: ShellTarget) => `${target.container.name} on pod ${target.pod} of app ${target.app}`;

/**
 * The port for a dry run, over the port it wraps: the person still picks
 * (that only reads), but no session opens; the plan says which it would.
 */
export const terminalPlanning = (plan: LocalPlan): Layer.Layer<Terminal, never, Terminal> =>
  Layer.effect(
    Terminal,
    Effect.map(Terminal, (through) => ({
      ...through,
      write: () => Effect.void,
      say: () => Effect.void,
      open: (target, options) =>
        Effect.gen(function* () {
          plan.steps.push(
            options.raw ? `would open a shell in ${described(target)}` : `would run a command in ${described(target)}`,
          );
          const events = yield* Queue.unbounded<SessionEvent>();
          // Nothing runs: the session ends as soon as it starts, as a shell that exited would.
          Queue.offerUnsafe(events, { _tag: "Closed", code: 1000, reason: "dry run" });
          return {
            send: () => Effect.void,
            next: Queue.take(events),
            poll: Queue.poll(events),
            close: () => Effect.void,
          } satisfies Session;
        }),
    })),
  );

/** What the container does with a frame sent to it: frames back, and maybe a close. */
export interface ScriptedReply {
  readonly output?: ReadonlyArray<Frame>;
  readonly close?: { readonly code: number; readonly reason?: string };
}

/** A container for tests: what it says once connected, and how it answers each frame. */
export interface ScriptedContainer {
  /** Fails to open, as the live adapter would (the console isn't enabled, the pod is gone). */
  readonly refuse?: TerminalFailed;
  readonly onOpen?: () => ScriptedReply;
  readonly onFrame?: (frame: Frame, sent: ReadonlyArray<Frame>) => ScriptedReply;
}

export interface TerminalScript {
  readonly interactive?: boolean;
  readonly size?: { readonly cols: number; readonly rows: number };
  /** The person's picks, in order, by value. */
  readonly picks?: ReadonlyArray<string>;
  /** Keystrokes, each delivered after the container's answer to the one before. */
  readonly keys?: ReadonlyArray<string | Uint8Array>;
  /** Ctrl-C reaches the process after this many frames have been sent. */
  readonly interruptAfter?: number;
  readonly container: (target: ShellTarget) => ScriptedContainer;
}

/** What the in-memory terminal saw, for assertions. */
export interface TerminalLog {
  readonly opened: Array<ShellTarget & { readonly raw: boolean }>;
  /** Frames sent to the container, text as text. */
  readonly sent: Array<string>;
  readonly written: Array<string>;
  readonly said: Array<string>;
  readonly asked: Array<{ readonly message: string; readonly choices: ReadonlyArray<string> }>;
  readonly closed: Array<{ readonly code: number; readonly reason: string }>;
}

export const terminalLog = (): TerminalLog => ({ opened: [], sent: [], written: [], said: [], asked: [], closed: [] });

const text = (frame: Frame) => (typeof frame === "string" ? frame : new TextDecoder().decode(frame));

/**
 * The port for tests: a scripted container behind it, and a scripted person
 * in front (picks, keystrokes, Ctrl-C). Everything lands in `log`.
 */
export const terminalInMemory = (script: TerminalScript, log: TerminalLog = terminalLog()) => {
  const picks = [...(script.picks ?? [])];
  return Layer.succeed(Terminal, {
    interactive: script.interactive ?? false,
    size: script.size,
    choose: (message, choices) =>
      Effect.suspend(() => {
        log.asked.push({ message, choices: choices.map((choice) => choice.value) });
        const pick = picks.shift();
        return pick === undefined
          ? Effect.fail(new TerminalFailed({ reason: "Nothing was picked" }))
          : Effect.succeed(pick);
      }),
    write: (output) => Effect.sync(() => log.written.push(text(output))),
    say: (line) => Effect.sync(() => log.said.push(line)),
    open: (target, options) =>
      Effect.gen(function* () {
        const container = script.container(target);
        if (container.refuse) return yield* container.refuse;
        log.opened.push({ ...target, raw: options.raw });
        const events = yield* Queue.unbounded<SessionEvent>();
        const sent: Frame[] = [];
        const keys = options.raw ? [...(script.keys ?? [])] : [];
        let closed = false;
        const close = (code: number, reason: string) => {
          if (closed) return;
          closed = true;
          log.closed.push({ code, reason });
          Queue.offerUnsafe(events, { _tag: "Closed", code, reason });
        };
        const reply = (answer: ScriptedReply | undefined) => {
          for (const frame of answer?.output ?? []) if (!closed) Queue.offerUnsafe(events, { _tag: "Output", frame });
          if (answer?.close) close(answer.close.code, answer.close.reason ?? "");
          const key = keys.shift();
          if (key !== undefined && !closed) {
            Queue.offerUnsafe(events, {
              _tag: "Input",
              bytes: typeof key === "string" ? new TextEncoder().encode(key) : key,
            });
          }
        };
        reply(container.onOpen?.());
        yield* Effect.addFinalizer(() => Effect.sync(() => close(1000, "closed")));
        return {
          send: (frame) =>
            Effect.sync(() => {
              if (closed) return;
              sent.push(frame);
              log.sent.push(text(frame));
              if (script.interruptAfter !== undefined && sent.length === script.interruptAfter) {
                Queue.offerUnsafe(events, { _tag: "Interrupt" });
              }
              reply(container.onFrame?.(frame, sent));
            }),
          next: Queue.take(events),
          poll: Queue.poll(events),
          close: (code, reason) => Effect.sync(() => close(code, reason)),
        } satisfies Session;
      }),
  });
};
