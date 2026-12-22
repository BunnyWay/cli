/**
 * `bunny apps console` over the in-memory `Terminal` port: a scripted
 * container behind it and a scripted person in front. No socket, no TTY.
 */
import { apiInMemory } from "@bunny.net/catalogue";
import { Effect, Exit, Layer, Schema } from "effect";
import { describe, expect, test } from "vitest";
import type { AppsConsoleInput } from "../generated/inputs.ts";
import { AppId } from "../kernel/ids.ts";
import {
  type Frame,
  type ScriptedContainer,
  TerminalFailed,
  type TerminalLog,
  type TerminalScript,
  terminalInMemory,
  terminalLog,
} from "../kernel/ports/index.ts";
import { instantClock } from "../kernel/testing.ts";
import { MarkedOutput, markedLine, openConsole, untypeable } from "./index.ts";

const id = Schema.decodeUnknownSync(AppId)("app_1");

const pod = (name: string, status: string, containers: ReadonlyArray<string> = ["api"]) => ({
  name,
  status,
  containers: containers.map((each) => ({ id: `c_${each}`, name: each, status: "running" })),
});

const overviewOf = (...pods: ReadonlyArray<ReturnType<typeof pod>>) => ({
  status: "active",
  regions: [{ region: "DE", pods }],
});

const text = (frame: Frame) => (typeof frame === "string" ? frame : new TextDecoder().decode(frame));

/** A container's shell: echoes the typed line, then the command's output between the markers. */
const shellRunning =
  (
    output: ReadonlyArray<string>,
    exitCode: number,
    options: { readonly split?: boolean } = {},
  ): ScriptedContainer["onFrame"] =>
  (frame) => {
    const line = text(frame);
    const nonce = /\\036B([0-9a-f]+)\\036/.exec(line)?.[1];
    if (!nonce) return {};
    const reply = [`${line}\n`, `\x1eB${nonce}\x1e`, ...output, `\x1eE${nonce}:${exitCode}\x1e`, "\r\n$ "];
    if (!options.split) return { output: [reply.join("")] };
    // Every marker cut in two, across frames.
    return { output: reply.join("").match(/.{1,3}/gs) ?? [] };
  };

const run = (
  input: AppsConsoleInput,
  script: Partial<TerminalScript> & Pick<TerminalScript, "container">,
  overview = overviewOf(pod("shop-1", "ready")),
) => {
  const log: TerminalLog = terminalLog();
  const calls: Array<string> = [];
  const clock = instantClock(1_700_000_000_000);
  const effect = openConsole(id, input).pipe(
    Effect.provide(
      Layer.mergeAll(apiInMemory({ "apps.overview": { value: overview } }, calls), terminalInMemory(script, log)),
    ),
    clock.provide,
  );
  return { effect, log, calls };
};

const failureOf = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? (exit.cause.reasons[0] as { error?: unknown } | undefined)?.error : undefined;

describe("apps console -- <command>", () => {
  test("types the command between markers, streams only its output, and gives back its exit code", async () => {
    const { effect, log } = run(
      { command: ["ls", "-la", "/app dir"] },
      { container: () => ({ onFrame: shellRunning(["total 0\r\n", "a.txt\r\n"], 0) }) },
    );
    const done = await Effect.runPromise(effect);
    expect(done).toMatchObject({
      pod: "shop-1",
      container: { id: "c_api", name: "api" },
      command: ["ls", "-la", "/app dir"],
      exitCode: 0,
      output: "total 0\na.txt\n",
    });
    expect(log.opened).toEqual([{ app: "app_1", pod: "shop-1", container: { id: "c_api", name: "api" }, raw: false }]);
    expect(log.sent[0]).toMatch(
      /^printf '\\036B[0-9a-f]{12}\\036'; ls -la '\/app dir'; printf '\\036E[0-9a-f]{12}:%d\\036' \$\?; exit\r$/,
    );
    expect(log.written.join("")).toBe("total 0\na.txt\n");
    expect(log.closed).toEqual([{ code: 1000, reason: "done" }]);
  });

  test("a failing command's code comes back, even with the markers split across frames", async () => {
    const { effect } = run(
      { command: ["false"] },
      { container: () => ({ onFrame: shellRunning(["nope\r\n"], 3, { split: true }) }) },
    );
    expect(await Effect.runPromise(effect)).toMatchObject({ exitCode: 3, output: "nope\n" });
  });

  test("Ctrl-C is sent on to the command, what arrives in the next second is kept, and the code is 130", async () => {
    const { effect, log } = run(
      { command: ["sleep", "100"] },
      {
        interruptAfter: 1,
        container: () => ({
          onFrame: (frame) => {
            const line = text(frame);
            const nonce = /\\036B([0-9a-f]+)\\036/.exec(line)?.[1];
            if (nonce) return { output: [`\x1eB${nonce}\x1e`, "working\r\n"] };
            return line === "\x03" ? { output: ["^C\r\n"] } : {};
          },
        }),
      },
    );
    const done = await Effect.runPromise(effect);
    expect(log.sent[1]).toBe("\x03");
    expect(done).toMatchObject({ exitCode: 130, output: "working\n^C\n" });
  });

  test("the connection dropping before the command finishes is a failure, not a success", async () => {
    const { effect } = run(
      { command: ["ls"] },
      {
        container: () => ({
          onFrame: (frame) => {
            const nonce = /\\036B([0-9a-f]+)\\036/.exec(text(frame))?.[1];
            return { output: [`\x1eB${nonce}\x1epartial`], close: { code: 1006 } };
          },
        }),
      },
    );
    expect(failureOf(await Effect.runPromiseExit(effect))).toMatchObject({
      _tag: "TerminalFailed",
      reason: "The session ended before the command finished",
    });
  });

  test("a shell that never runs the line fails after the start timeout", async () => {
    const { effect } = run({ command: ["ls"] }, { container: () => ({}) });
    expect(failureOf(await Effect.runPromiseExit(effect))).toMatchObject({
      reason: "The container's shell didn't start the command",
    });
  });

  test("a command the shell can't take as one line is refused before the API is asked", async () => {
    const { effect, calls } = run({ command: ["echo", "a\nb"] }, { container: () => ({}) });
    expect(failureOf(await Effect.runPromiseExit(effect))).toMatchObject({
      _tag: "CommandInputError",
      message: expect.stringMatching(/newline/),
    });
    expect(calls).toEqual([]);
    expect(untypeable(["x".repeat(1100)])).toMatch(/too long \(\d+ of 1024 bytes/);
    expect(untypeable(["echo", "fine"])).toBeUndefined();
  });

  test("the session refused (the console isn't enabled, the pod went away) is the port's failure", async () => {
    const refuse = new TerminalFailed({ reason: "The console isn't available for this account" });
    const { effect } = run({ command: ["ls"] }, { container: () => ({ refuse }) });
    expect(failureOf(await Effect.runPromiseExit(effect))).toBe(refuse);
  });
});

describe("picking the pod and the container", () => {
  const ok = { container: () => ({ onFrame: shellRunning([], 0) }) };

  test("no running instances: says how to deploy", async () => {
    const { effect } = run({ command: ["ls"] }, ok, overviewOf());
    expect(failureOf(await Effect.runPromiseExit(effect))).toMatchObject({
      reason: "App app_1 has no running instances",
      hint: expect.stringMatching(/bunny apps deploy/),
    });
  });

  test("several pods and nobody to ask: names them, with --pod", async () => {
    const { effect } = run({ command: ["ls"] }, ok, overviewOf(pod("shop-1", "ready"), pod("shop-2", "ready")));
    expect(failureOf(await Effect.runPromiseExit(effect))).toMatchObject({
      message: "There's more than one pod to choose from. Pass --pod: shop-1, shop-2",
    });
  });

  test("at a terminal: pods picked from a list, ready ones first, then the container", async () => {
    const { effect, log } = run(
      { command: ["ls"] },
      { ...ok, interactive: true, picks: ["shop-2", "c_worker"] },
      overviewOf(pod("shop-1", "pending"), pod("shop-2", "ready", ["api", "worker"])),
    );
    const done = await Effect.runPromise(effect);
    expect(log.asked).toEqual([
      { message: "Pod", choices: ["shop-2", "shop-1"] },
      { message: "Container", choices: ["c_api", "c_worker"] },
    ]);
    expect(done).toMatchObject({ pod: "shop-2", container: { id: "c_worker", name: "worker" } });
  });

  test("--pod and --container by name; an unknown one names those running", async () => {
    const overview = overviewOf(pod("shop-1", "ready"), pod("shop-2", "ready", ["api", "worker"]));
    const picked = run({ command: ["ls"], pod: "shop-2", container: "worker" }, ok, overview);
    expect(await Effect.runPromise(picked.effect)).toMatchObject({ pod: "shop-2", container: { name: "worker" } });
    const unknown = run({ command: ["ls"], pod: "shop-9" }, ok, overview);
    expect(failureOf(await Effect.runPromiseExit(unknown.effect))).toMatchObject({
      message: "App app_1 has no pod shop-9. Running: shop-1, shop-2",
    });
  });

  test("the only pod, not ready yet, is used with a warning", async () => {
    const { effect, log } = run({ command: ["ls"] }, ok, overviewOf(pod("shop-1", "pending")));
    await Effect.runPromise(effect);
    expect(log.said).toEqual(["Pod shop-1 is pending, not ready yet."]);
  });
});

describe("apps console (a shell)", () => {
  test("bridges keystrokes (Ctrl-C included) and resizes until Ctrl-], then disconnects", async () => {
    const { effect, log } = run(
      {},
      {
        interactive: true,
        size: { cols: 120, rows: 40 },
        keys: ["ls\r", "\x03", "pwd\x1dignored"],
        container: () => ({ onOpen: () => ({ output: ["$ "] }), onFrame: () => ({ output: ["ok\r\n$ "] }) }),
      },
    );
    const done = await Effect.runPromise(effect);
    expect(log.opened[0]?.raw).toBe(true);
    expect(log.sent).toEqual(['{"type":"resize","cols":120,"rows":40}', "ls\r", "\x03", "pwd"]);
    expect(log.closed).toEqual([{ code: 1000, reason: "detached" }]);
    expect(log.said).toEqual(["Connected to api in shop-1. Press Ctrl-] to disconnect.", "Disconnected."]);
    expect(log.written.join("")).toBe("$ ok\r\n$ ok\r\n$ ");
    expect(done).toMatchObject({ exitCode: 0, ended: "detached" });
  });

  test("the remote shell exiting ends it normally", async () => {
    const { effect, log } = run(
      {},
      {
        interactive: true,
        keys: ["exit\r"],
        container: () => ({ onOpen: () => ({ output: ["$ "] }), onFrame: () => ({ close: { code: 1000 } }) }),
      },
    );
    expect(await Effect.runPromise(effect)).toMatchObject({ ended: "closed" });
    expect(log.said.at(-1)).toBe("Session ended.");
  });

  test("any other close is a failure", async () => {
    const { effect } = run(
      {},
      {
        interactive: true,
        container: () => ({ onOpen: () => ({ close: { code: 1011, reason: "pod deleted" } }) }),
      },
    );
    expect(failureOf(await Effect.runPromiseExit(effect))).toMatchObject({
      reason: "The session closed unexpectedly (1011: pod deleted)",
    });
  });

  test("without a terminal there's no shell, only a command", async () => {
    const { effect, calls } = run({}, { container: () => ({}) });
    expect(failureOf(await Effect.runPromiseExit(effect))).toMatchObject({
      reason: "apps console needs an interactive terminal for a shell",
      hint: "Run one command with `bunny apps console -- <command>`.",
    });
    expect(calls).toEqual([]);
  });
});

describe("the markers", () => {
  test("the echo of the typed line never matches: it holds \\036 as text, not the byte", () => {
    const marked = new MarkedOutput("abc");
    expect(marked.feed(markedLine(["ls"], "abc"))).toBe("");
    expect(marked.started).toBe(false);
    expect(marked.feed("\x1eBabc\x1eout\r")).toBe("out");
    expect(marked.feed("\n\x1eEabc:")).toBe("\n");
    expect(marked.feed("7\x1e")).toBe("");
    expect(marked.exitCode).toBe(7);
  });
});
