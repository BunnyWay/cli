/**
 * `apps console`: picking the pod and the container, then a shell or one
 * command over the Terminal port. The markers and pods are in model/console.ts.
 */
import { CommandInputError, read } from "@bunny.net/catalogue";
import { Duration, Effect, Option, Random } from "effect";
import type { AppsConsoleInput } from "../../generated/inputs.ts";
import type { AppId } from "../../kernel/ids.ts";
import {
  type Frame,
  Planning,
  type Session,
  type SessionEvent,
  type ShellTarget,
  Terminal,
  TerminalFailed,
} from "../../kernel/ports/index.ts";
import {
  AppConsole,
  DETACH_BYTE,
  endedNormally,
  MarkedOutput,
  markedLine,
  NONCE_BYTES,
  type Pod,
  podsOf,
  untypeable,
} from "../model/console.ts";

/** Ctrl-C, as a terminal sends it. */
const CTRL_C = "\x03";

/** The start marker prints before the command runs, so silence this long means the shell never ran the line. */
const START_TIMEOUT = Duration.seconds(15);

/** After Ctrl-C, how long to keep what's already on its way. */
const ABORT_GRACE = Duration.seconds(1);

/** Several to choose from and nobody to ask: say which there are. */
const choiceNeeded = (what: "pod" | "container", options: ReadonlyArray<string>) =>
  new CommandInputError({
    message: `There's more than one ${what} to choose from. Pass --${what}: ${options.join(", ")}`,
  });

const pickPod = (id: AppId, pods: ReadonlyArray<Pod>, wanted: string | undefined) =>
  Effect.gen(function* () {
    if (pods.length === 0) {
      return yield* new TerminalFailed({
        reason: `App ${id} has no running instances`,
        hint: "Deploy it with `bunny apps deploy`, or check `bunny apps show`.",
      });
    }
    if (wanted !== undefined) {
      const found = pods.find((pod) => pod.name === wanted);
      if (found) return found;
      return yield* new CommandInputError({
        message: `App ${id} has no pod ${wanted}. Running: ${pods.map((pod) => pod.name).join(", ")}`,
      });
    }
    const terminal = yield* Terminal;
    if (pods.length === 1) return pods[0] as Pod;
    if (!terminal.interactive)
      return yield* choiceNeeded(
        "pod",
        pods.map((pod) => pod.name),
      );
    // Ready ones first, so the first choice can take a shell.
    const sorted = [...pods].sort((a, b) => Number(b.status === "ready") - Number(a.status === "ready"));
    const name = yield* terminal.choose(
      "Pod",
      sorted.map((pod) => ({
        title: pod.name,
        value: pod.name,
        description: [pod.region, pod.status].filter(Boolean).join(" · "),
      })),
    );
    return sorted.find((pod) => pod.name === name) as Pod;
  });

const pickPodContainer = (pod: Pod, wanted: string | undefined) =>
  Effect.gen(function* () {
    const { containers } = pod;
    if (wanted !== undefined) {
      const found =
        containers.find((container) => container.name === wanted) ??
        containers.find((container) => container.id === wanted);
      if (found) return found;
      return yield* new CommandInputError({
        message: `Pod ${pod.name} has no container ${wanted}${containers.length > 0 ? `. It runs: ${containers.map((container) => container.name).join(", ")}` : ""}`,
      });
    }
    if (containers.length === 0) return yield* new TerminalFailed({ reason: `Pod ${pod.name} has no containers` });
    if (containers.length === 1) return containers[0] as Pod["containers"][number];
    const terminal = yield* Terminal;
    if (!terminal.interactive)
      return yield* choiceNeeded(
        "container",
        containers.map((container) => container.name),
      );
    const picked = yield* terminal.choose(
      "Container",
      containers.map((container) => ({
        title: container.name,
        value: container.id,
        ...(container.status ? { description: container.status } : {}),
      })),
    );
    return containers.find((container) => container.id === picked) as Pod["containers"][number];
  });

/** The next event, or none when nothing comes within `within` (a queue already holding one answers at once). */
const nextWithin = (session: Session, within: Duration.Duration) =>
  Effect.flatMap(session.poll, (polled) =>
    Option.isSome(polled)
      ? Effect.succeed(polled)
      : Effect.raceFirst(
          Effect.map(session.next, Option.some<SessionEvent>),
          Effect.as(Effect.sleep(within), Option.none<SessionEvent>()),
        ),
  );

const textOf = (frame: Frame, decoder: TextDecoder) =>
  typeof frame === "string" ? frame : decoder.decode(frame, { stream: true });

const resize = (size: { readonly cols: number; readonly rows: number }) =>
  JSON.stringify({ type: "resize", cols: size.cols, rows: size.rows });

/** A shell: this terminal bridged to the container until either side ends it. */
const shell = (target: ShellTarget) =>
  Effect.scoped(
    Effect.gen(function* () {
      const terminal = yield* Terminal;
      const session = yield* terminal.open(target, { raw: true });
      yield* terminal.say(`Connected to ${target.container.name} in ${target.pod}. Press Ctrl-] to disconnect.`);
      if (terminal.size) yield* session.send(resize(terminal.size));
      while (true) {
        const event = yield* session.next;
        switch (event._tag) {
          case "Output":
            yield* terminal.write(event.frame);
            break;
          case "Input": {
            const at = event.bytes.indexOf(DETACH_BYTE);
            if (at === -1) {
              yield* session.send(event.bytes);
              break;
            }
            if (at > 0) yield* session.send(event.bytes.subarray(0, at));
            yield* session.close(1000, "detached");
            return { detached: true, code: 1000, reason: "detached" };
          }
          case "Resize":
            yield* session.send(resize(event));
            break;
          case "Interrupt":
            // In raw mode Ctrl-C is a key, so this came from elsewhere: pass it on, as the terminal would.
            yield* session.send(CTRL_C);
            break;
          case "Closed":
            return { detached: false, code: event.code, reason: event.reason };
        }
      }
    }),
  );

/** One command, typed between markers: its output, shown as it comes and kept, and its exit code. */
const command = (target: ShellTarget, argv: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const terminal = yield* Terminal;
      const bytes = yield* Effect.forEach(Array.from({ length: NONCE_BYTES }), () => Random.nextIntBetween(0, 255));
      const nonce = bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("");
      const marked = new MarkedOutput(nonce);
      const decoder = new TextDecoder();
      const session = yield* terminal.open(target, { raw: false });
      if (terminal.size) yield* session.send(resize(terminal.size));
      yield* session.send(new TextEncoder().encode(markedLine(argv, nonce)));
      let output = "";
      const show = (text: string) =>
        Effect.gen(function* () {
          const printable = marked.feed(text);
          if (printable === "") return;
          output += printable;
          yield* terminal.write(printable);
        });
      let interruptedAt: number | undefined;
      while (true) {
        const waiting = interruptedAt !== undefined ? ABORT_GRACE : marked.started ? undefined : START_TIMEOUT;
        const event = waiting === undefined ? Option.some(yield* session.next) : yield* nextWithin(session, waiting);
        if (Option.isNone(event)) {
          if (interruptedAt !== undefined) return { exitCode: 130, output };
          return yield* new TerminalFailed({
            reason: "The container's shell didn't start the command",
            hint: "Run it again. If it keeps happening, the container may not have a POSIX shell with printf.",
          });
        }
        const happened = event.value;
        switch (happened._tag) {
          case "Output": {
            yield* show(textOf(happened.frame, decoder));
            if (marked.exitCode !== undefined) {
              yield* session.close(1000, "done");
              return { exitCode: interruptedAt !== undefined ? 130 : marked.exitCode, output };
            }
            break;
          }
          case "Interrupt":
            if (interruptedAt === undefined) {
              interruptedAt = 1;
              yield* session.send(CTRL_C);
            }
            break;
          case "Closed":
            if (interruptedAt !== undefined) return { exitCode: 130, output };
            return yield* new TerminalFailed({
              reason: "The session ended before the command finished",
              hint:
                happened.code === 1000 || happened.code === 1006
                  ? "The connection may have dropped, or the command exited the shell (wrap a bare `exit` in `sh -c '...'`). Run it again."
                  : `It closed with ${happened.code}${happened.reason ? `: ${happened.reason}` : ""}.`,
            });
          default:
            break;
        }
      }
    }),
  );

/**
 * `bunny apps console`: pick the pod and the container, then a shell, or
 * one command with its output and exit code.
 */
export const openConsole = (id: AppId, input: AppsConsoleInput) =>
  Effect.gen(function* () {
    const terminal = yield* Terminal;
    const argv = input.command && input.command.length > 0 ? input.command : undefined;
    // Before anything is asked of the API: a line the shell can't take, or a shell nobody can type into.
    if (argv) {
      const problem = untypeable(argv);
      if (problem) return yield* new CommandInputError({ message: problem });
    } else if (!terminal.interactive) {
      return yield* new TerminalFailed({
        reason: "apps console needs an interactive terminal for a shell",
        hint: "Run one command with `bunny apps console -- <command>`.",
      });
    }
    const overview = yield* read("apps.overview", { params: { appId: id } });
    const pod = yield* pickPod(id, podsOf(overview), input.pod);
    if (pod.status && pod.status !== "ready") yield* terminal.say(`Pod ${pod.name} is ${pod.status}, not ready yet.`);
    const container = yield* pickPodContainer(pod, input.container);
    const target: ShellTarget = { app: id, pod: pod.name, container: { id: container.id, name: container.name } };
    const where = { app: id, pod: pod.name, container: target.container };
    // A dry run: the session the port would open is in the plan; nothing runs.
    if (yield* Planning) {
      yield* Effect.scoped(terminal.open(target, { raw: argv === undefined }));
      return AppConsole.make({ ...where, ...(argv ? { command: [...argv] } : {}), exitCode: 0 });
    }

    if (argv) {
      // Ctrl-C is the command's: it's sent on, and what follows for a second is kept, before the CLI stops.
      const ran = yield* Effect.uninterruptible(command(target, argv));
      return AppConsole.make({ ...where, command: [...argv], exitCode: ran.exitCode, output: ran.output });
    }
    const ended = yield* shell(target);
    if (ended.detached) yield* terminal.say("Disconnected.");
    else if (endedNormally(ended.code)) yield* terminal.say("Session ended.");
    else {
      return yield* new TerminalFailed({
        reason: `The session closed unexpectedly (${ended.code}${ended.reason ? `: ${ended.reason}` : ""})`,
        hint: "Run the command again to reconnect.",
      });
    }
    return AppConsole.make({ ...where, exitCode: 0, ended: ended.detached ? "detached" : "closed" });
  });
