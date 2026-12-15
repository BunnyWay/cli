/**
 * The two harnesses. Both run one scenario against a fresh fake API on a
 * loopback socket, in a fresh sandbox, and return what the run left behind.
 */
import { mock } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import * as realOs from "node:os";
import { join } from "node:path";
import { createFakeApi, type FakeApi } from "@bunny.net/scripting/testing";
import chalk from "chalk";
// The real library, captured before it is wrapped below. Imported directly, against the house rule for `src/`, because the harness stands in for it.
import promptsImport from "prompts";
import {
  type Answer,
  type Question as AskQuestion,
  answerWith,
} from "@/core/terminal/ask.ts";
import { installGuard } from "./guard.ts";
import {
  assertTemplatesMapped,
  createSandbox,
  type Sandbox,
  snapshotTree,
  TEST_KEYS,
} from "./sandbox.ts";
import { CANCEL, type Scenario } from "./scenario.ts";
import {
  type AskedPrompt,
  featureSnapshot,
  presentationSnapshot,
  type RunResult,
  type SnapshotHeader,
} from "./snapshot.ts";

const CLI_ENTRY = join(import.meta.dir, "..", "..", "..", "src", "index.ts");
const CLI_MODULE = join(import.meta.dir, "..", "..", "..", "src", "main.ts");
let runCounter = 0;
// Captured before any in-process run replaces `Bun.spawn`.
const spawnProcess = Bun.spawn;
const GUARD_PRELOAD = join(import.meta.dir, "guard-preload.ts");

const SPAWN_TIMEOUT_MS = 60_000;
const IN_PROCESS_TIMEOUT_MS = 10_000;

export interface ScenarioRun {
  feature: string;
  presentation: string;
  result: RunResult;
  fake: FakeApi;
}

interface Stage {
  fake: FakeApi;
  sandbox: Sandbox;
  args: string[];
  stop: () => void;
}

function stage(scenario: Scenario): Stage {
  // Modes of the files a command creates must not follow the machine's umask.
  process.umask(0o022);
  if (existsSync("/etc/bunnynet.json")) {
    throw new Error(
      "snapshot harness: /etc/bunnynet.json exists on this machine and the CLI would read it; the snapshots cannot run here.",
    );
  }
  const fake = createFakeApi({ validKeys: Object.values(TEST_KEYS) });
  scenario.api?.(fake);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => fake.handle(request),
  });
  const apiUrl = `http://127.0.0.1:${server.port}`;
  const sandbox = createSandbox(scenario, apiUrl);
  if (scenario.clones) assertTemplatesMapped(sandbox);
  // Keys are named by label in a scenario, so no snapshot ever holds one.
  const args = scenario.args.map((arg) =>
    arg
      .replaceAll("{SANDBOX}", sandbox.root)
      .replaceAll("{KEY:flag}", TEST_KEYS.flag)
      .replaceAll("{KEY:env}", TEST_KEYS.env)
      .replaceAll("{KEY:profile}", TEST_KEYS.profile),
  );
  return {
    fake,
    sandbox,
    args,
    stop: () => {
      server.stop(true);
      sandbox.cleanup();
    },
  };
}

function finish(
  scenario: Scenario,
  { fake, sandbox }: Stage,
  outcome: Pick<RunResult, "exitCode" | "stdout" | "stderr"> & {
    requestCount?: number;
    prompts?: AskedPrompt[];
  },
): ScenarioRun {
  const requests = fake.log.slice(0, outcome.requestCount);
  const unhandled = requests.filter((request) => !request.handled);
  if (unhandled.length > 0) {
    throw new Error(
      `Scenario ${scenario.id} reached routes the fake API does not serve: ${unhandled
        .map((request) => `${request.method} ${request.path}`)
        .join(", ")}`,
    );
  }
  const result: RunResult = {
    exitCode: outcome.exitCode,
    stdout: outcome.stdout,
    stderr: outcome.stderr,
    requests,
    guardLog: readFileSync(sandbox.guardLog, "utf-8"),
    // The opener's name follows the platform (`open`, `xdg-open`); the snapshot must not.
    processLog: readFileSync(sandbox.processLog, "utf-8").replace(
      /^(open|xdg-open) /gm,
      "<browser opener> ",
    ),
    prompts: outcome.prompts ?? [],
    files: snapshotTree(sandbox.work),
    outside: snapshotTree(join(sandbox.root, "outside")),
  };
  const header: SnapshotHeader = {
    id: scenario.id,
    harness: scenario.harness,
    argv: scenario.args,
    declared: scenario.declared ?? [],
    answers: scenario.answers,
    terminal: scenario.terminal,
  };
  return {
    feature: featureSnapshot(header, result, sandbox.normalise),
    presentation: presentationSnapshot(header, result, sandbox.normalise),
    result,
    fake,
  };
}

/** Options for a spawned run that are not part of a scenario. */
export interface SpawnOptions {
  /** Run this executable instead of `bun <source>`: a compiled binary takes no preload. */
  binary?: string;
}

/**
 * Start the CLI from source as a process with no terminal. The real Bun is
 * named by its absolute path, since PATH holds only the stubs.
 */
export async function runSpawned(
  scenario: Scenario,
  options: SpawnOptions = {},
): Promise<ScenarioRun> {
  const staged = stage(scenario);
  try {
    const command = options.binary
      ? [options.binary, ...staged.args]
      : [
          process.execPath,
          "--preload",
          GUARD_PRELOAD,
          CLI_ENTRY,
          ...staged.args,
        ];
    const child = spawnProcess(command, {
      cwd: staged.sandbox.cwd,
      env: staged.sandbox.env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const timer = setTimeout(() => child.kill(), SPAWN_TIMEOUT_MS);
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    clearTimeout(timer);
    if (child.signalCode) {
      throw new Error(
        `Scenario ${scenario.id} did not finish within ${SPAWN_TIMEOUT_MS} ms.\nstdout: ${stdout}\nstderr: ${stderr}`,
      );
    }
    return finish(scenario, staged, { exitCode, stdout, stderr });
  } finally {
    staged.stop();
  }
}

class ExitSignal extends Error {
  constructor(readonly code: number) {
    super(`process.exit(${code})`);
    this.name = "ExitSignal";
  }
}

function render(args: unknown[]): string {
  return args
    .map((arg) =>
      typeof arg === "string"
        ? arg
        : arg instanceof Error
          ? (arg.stack ?? arg.message)
          : Bun.inspect(arg),
    )
    .join(" ");
}

type Write = typeof process.stdout.write;

function capturingWrite(sink: (text: string) => void): Write {
  return ((chunk: unknown, encoding?: unknown, callback?: unknown) => {
    sink(
      typeof chunk === "string"
        ? chunk
        : Buffer.from(chunk as Uint8Array).toString(),
    );
    const done = typeof encoding === "function" ? encoding : callback;
    if (typeof done === "function") (done as () => void)();
    return true;
  }) as Write;
}

// ---------------------------------------------------------------------------
// What an in-process run cannot change by setting `process.env`, each measured:
//
// - The time zone follows the first change of `TZ` in a process and ignores
//   later ones. So it is pinned once, here, and never restored.
// - `os.homedir()` ignores a changed `HOME`: the CLI would read the
//   developer's real profile. So `node:os` is replaced by a copy whose
//   `homedir` follows `HOME`.
// - `Bun.spawn` gives a child the environment the process started with. So
//   it is replaced during a run (`sandboxedSpawn`).
// ---------------------------------------------------------------------------

export const PINNED_ZONE = "America/Los_Angeles";
process.env.TZ = PINNED_ZONE;

const os = { ...realOs };
const homedir = () => process.env.HOME ?? os.homedir();
mock.module("node:os", () => ({
  ...os,
  homedir,
  default: { ...os, homedir },
}));

// Copied before the module is replaced below: replacing it also rebinds the import above.
const realPrompts = promptsImport;

/** Answers and observations of the prompts of the run in progress. */
interface PromptSession {
  queue: unknown[];
  asked: AskedPrompt[];
  starved: boolean;
}
let session: PromptSession | undefined;

interface Question {
  type?: unknown;
  name?: unknown;
  message?: unknown;
  initial?: unknown;
  choices?: Array<{ title?: string; selected?: boolean; value?: unknown }>;
}

/** A choice's field under a shorthand's key: as written, or with its first letter in lower case. */
function field(value: object, key: string): unknown {
  const record = value as Record<string, unknown>;
  const lowered = `${key.slice(0, 1).toLowerCase()}${key.slice(1)}`;
  return key in record ? record[key] : record[lowered];
}

/**
 * Does every key of a scenario's answer match the value a choice carries?
 * `Id` names a choice's `Id` or its `id`: a picker on the old stack carries
 * the API's model and one on Effect carries the domain's, and a scenario's
 * answer, which is part of its feature snapshot, must not change when its
 * command moves from one to the other.
 */
function names(answer: unknown, value: unknown): boolean {
  if (answer === null || typeof answer !== "object") return answer === value;
  if (value === null || typeof value !== "object") return false;
  return Object.entries(answer).every(([key, entry]) =>
    Bun.deepEquals(field(value, key), entry),
  );
}

/**
 * A pick must be one of the choices offered, as at a real terminal. The
 * command receives the value the choice carries, not the scenario's shorthand.
 */
function offered(
  question: Question,
  answer: unknown,
  active: PromptSession,
): unknown {
  if (question.type !== "select" && question.type !== "multiselect") {
    return answer;
  }
  const values = (question.choices ?? []).map((choice) => choice.value);
  const find = (wanted: unknown): unknown => {
    const index = values.findIndex((value) => names(wanted, value));
    if (index === -1) {
      active.starved = true;
      throw new Error(
        `snapshot harness: the answer ${JSON.stringify(wanted)} is not among the choices of "${question.message}"`,
      );
    }
    return values[index];
  };
  return question.type === "multiselect"
    ? (answer as unknown[]).map(find)
    : find(answer);
}

/**
 * Stands in for the `prompts` library while a run is in progress: every
 * question is recorded, and answered from the scenario's answers. A question
 * with no answer left fails the scenario; the real library would read the
 * runner's stdin and resolve as a default or a cancel.
 */
function snapshotPrompts(
  questions: Question | Question[],
  options?: { onCancel?: (question: Question, answers: object) => unknown },
): Promise<Record<string, unknown>> {
  const active = session;
  if (!active) {
    return (realPrompts as unknown as typeof snapshotPrompts)(
      questions,
      options,
    );
  }
  const answers: Record<string, unknown> = {};
  for (const question of Array.isArray(questions) ? questions : [questions]) {
    active.asked.push({
      type: String(question.type),
      message: String(question.message),
      initial: question.initial,
      choices: question.choices?.map(
        (choice) => `${choice.selected ? "[x] " : ""}${choice.title ?? ""}`,
      ),
    });
    if (active.queue.length === 0) {
      active.starved = true;
      throw new Error(
        `snapshot harness: the prompt "${question.message}" opened with no answer`,
      );
    }
    const answer = active.queue.shift();
    if (answer === CANCEL) {
      options?.onCancel?.(question, answers);
      return Promise.resolve(answers);
    }
    answers[String(question.name)] = offered(question, answer, active);
  }
  return Promise.resolve(answers);
}
for (const key of Object.keys(realPrompts)) {
  if (key === "_injected") continue;
  Object.defineProperty(snapshotPrompts, key, {
    get: () => (realPrompts as unknown as Record<string, unknown>)[key],
  });
}
// `core/ui.ts` reads this to know that a prompt can be answered without a terminal.
Object.defineProperty(snapshotPrompts, "_injected", {
  get: () =>
    session
      ? session.queue
      : (realPrompts as unknown as { _injected?: unknown[] })._injected,
  set: (value: unknown[] | undefined) => {
    (realPrompts as unknown as { _injected?: unknown[] })._injected = value;
  },
});
mock.module("prompts", () => ({ default: snapshotPrompts }));

/** The same scenario answers, for questions asked through `core/terminal/ask.ts`. */
const answerFromScenario = async (question: AskQuestion): Promise<Answer> => {
  const answers = await snapshotPrompts({
    ...question,
    name: "value",
  } as unknown as Question);
  return "value" in answers ? { answered: answers.value } : "cancelled";
};

/**
 * `Bun.spawn` for the length of a run: the command is resolved against the
 * sandbox's PATH and must be one of its stubs, or it does not start. The
 * child gets the environment the CLI asked for, or the sandbox's when it
 * asked for none, as a real child would inherit the CLI's.
 */
export function sandboxedSpawn(
  sandbox: Sandbox,
  spawn: typeof Bun.spawn,
  children: Array<Promise<unknown>>,
): typeof Bun.spawn {
  return ((
    first: string[] | { cmd: string[]; env?: Record<string, string> },
    second?: { env?: Record<string, string> },
  ) => {
    const cmd = Array.isArray(first) ? first : first.cmd;
    const options = (Array.isArray(first) ? second : first) ?? {};
    const resolved = Bun.which(cmd[0] ?? "", { PATH: sandbox.env.PATH });
    if (!resolved?.startsWith(`${sandbox.root}/`)) {
      throw Object.assign(
        new Error(`snapshot harness: ${cmd[0]} is not a sandbox stub`),
        { code: "ENOENT" },
      );
    }
    const child = spawn([resolved, ...cmd.slice(1)], {
      ...options,
      env: options.env ?? { ...sandbox.env },
    } as Parameters<typeof Bun.spawn>[1]);
    // The CLI does not wait for the browser opener; the snapshot must.
    children.push(child.exited);
    return child;
  }) as typeof Bun.spawn;
}

/** Set when a run timed out: its command may still be running, so nothing in-process is trusted after it. */
let poisoned: string | undefined;

/**
 * Run the CLI's own parser in this process, with a stubbed terminal and
 * scripted prompt answers.
 *
 * Rules, each from a measured failure: every answer must be consumed and
 * every prompt answered; no scenario may rely on a refused prompt
 * (`core/ui.ts` warns once per process and destroys stdin); `process.exit` is
 * stubbed, and nothing the command does after calling it is recorded.
 */
export async function runInProcess(scenario: Scenario): Promise<ScenarioRun> {
  if (poisoned) {
    throw new Error(
      `snapshot harness: ${poisoned} timed out earlier and may still be running; no in-process scenario runs after it.`,
    );
  }
  if (new Date(2026, 0, 1).getTimezoneOffset() !== 480) {
    throw new Error(
      `snapshot harness: the time zone is not ${PINNED_ZONE}; something changed TZ in this process before the harness loaded.`,
    );
  }
  const staged = stage(scenario);
  const { sandbox } = staged;

  const saved = {
    env: { ...process.env },
    cwd: process.cwd(),
    stdinTty: process.stdin.isTTY,
    stdoutTty: process.stdout.isTTY,
    stdoutWrite: process.stdout.write,
    stderrWrite: process.stderr.write,
    log: console.log,
    error: console.error,
    exit: process.exit,
    spawn: Bun.spawn,
    chalkLevel: chalk.level,
  };

  let stdout = "";
  let stderr = "";
  let exited: { code: number; requestCount: number } | undefined;
  let timedOut = false;
  const live = () => exited === undefined;

  const children: Array<Promise<unknown>> = [];
  const guardLines: string[] = [];
  const removeGuard = installGuard((line) => guardLines.push(line));
  const prompts: PromptSession = {
    queue: [...(scenario.answers ?? [])],
    asked: [],
    starved: false,
  };

  try {
    for (const key of Object.keys(process.env)) {
      if (key !== "TZ") delete process.env[key];
    }
    Object.assign(process.env, sandbox.env, { TZ: PINNED_ZONE });
    process.chdir(sandbox.cwd);
    chalk.level = 0;
    process.stdin.isTTY = scenario.terminal === true;
    process.stdout.isTTY = scenario.terminal === true;
    process.exitCode = 0;
    session = prompts;
    answerWith(answerFromScenario);

    // Fail closed: the CLI must look for its profile inside the sandbox only.
    const { getConfigCandidates } = await import("@/config/paths.ts");
    const strays = getConfigCandidates().filter(
      (path) =>
        !path.startsWith(`${sandbox.root}/`) && path !== "/etc/bunnynet.json",
    );
    if (strays.length > 0) {
      throw new Error(
        `snapshot harness: the CLI would read a profile outside the sandbox (${strays.length} path(s)).`,
      );
    }

    process.stdout.write = capturingWrite((text) => {
      if (live()) stdout += text;
    });
    process.stderr.write = capturingWrite((text) => {
      if (live()) stderr += text;
    });
    console.log = (...args: unknown[]) => {
      if (live()) stdout += `${render(args)}\n`;
    };
    console.error = (...args: unknown[]) => {
      if (live()) stderr += `${render(args)}\n`;
    };
    (Bun as { spawn: unknown }).spawn = sandboxedSpawn(
      sandbox,
      saved.spawn,
      children,
    );
    process.exit = ((code?: number) => {
      exited ??= { code: code ?? 0, requestCount: staged.fake.log.length };
      throw new ExitSignal(code ?? 0);
    }) as typeof process.exit;

    // The root builds a fresh yargs router for every run; the query string
    // evaluates `main.ts` again, while the command modules it imports are
    // evaluated once per process, as in the real CLI.
    runCounter += 1;
    const { runCli } = (await import(
      `${CLI_MODULE}?snapshot-run=${runCounter}`
    )) as typeof import("@/main.ts");

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), IN_PROCESS_TIMEOUT_MS);
    });
    const parsed = (async () => {
      try {
        await runCli(staged.args);
      } catch (error) {
        if (!(error instanceof ExitSignal) && !exited) throw error;
      }
      return "done" as const;
    })();
    const outcome = await Promise.race([parsed, timeout]);
    clearTimeout(timer);
    if (outcome === "timeout") {
      timedOut = true;
      poisoned = scenario.id;
      throw new Error(
        `Scenario ${scenario.id} did not finish within ${IN_PROCESS_TIMEOUT_MS} ms.\nstdout: ${stdout}\nstderr: ${stderr}`,
      );
    }

    if (prompts.starved) {
      throw new Error(
        `Scenario ${scenario.id} opened a prompt it has no answer for, or answered one with a choice that was not offered: ${JSON.stringify(prompts.asked.at(-1))}`,
      );
    }
    if (prompts.queue.length > 0) {
      throw new Error(
        `Scenario ${scenario.id} left ${prompts.queue.length} answer(s) unused: ${JSON.stringify(prompts.queue)}\nstdout: ${stdout}\nstderr: ${stderr}`,
      );
    }
    if (scenario.terminal && stderr.includes("Can't prompt:")) {
      throw new Error(
        `Scenario ${scenario.id} had a prompt refused in-process; that path belongs in the spawned harness.`,
      );
    }

    await Promise.all(children);
    const exitCode = exited?.code ?? Number(process.exitCode ?? 0);
    await Bun.write(sandbox.guardLog, `${guardLines.join("\n")}\n`);
    return finish(scenario, staged, {
      exitCode,
      stdout,
      stderr,
      requestCount: exited?.requestCount,
      prompts: prompts.asked,
    });
  } finally {
    session = undefined;
    answerWith(undefined);
    // After a timeout the command may still be running: the guard stays on.
    if (!timedOut) removeGuard();
    process.stdout.write = saved.stdoutWrite;
    process.stderr.write = saved.stderrWrite;
    console.log = saved.log;
    console.error = saved.error;
    if (timedOut) {
      // The command is still running. It must not end the test run, nor start anything on the machine.
      process.exit = (() => {
        throw new ExitSignal(0);
      }) as typeof process.exit;
      (Bun as { spawn: unknown }).spawn = () => {
        throw new Error(
          "snapshot harness: a timed-out scenario tried to start a process",
        );
      };
    } else {
      process.exit = saved.exit;
      (Bun as { spawn: unknown }).spawn = saved.spawn;
    }
    process.exitCode = 0;
    process.stdin.isTTY = saved.stdinTty;
    process.stdout.isTTY = saved.stdoutTty;
    chalk.level = saved.chalkLevel;
    process.chdir(saved.cwd);
    // Likewise the machine's environment, with its real key, is not given back to a command that is still running.
    if (!timedOut) {
      for (const key of Object.keys(process.env)) {
        if (key !== "TZ") delete process.env[key];
      }
      Object.assign(process.env, saved.env, { TZ: PINNED_ZONE });
    }
    staged.stop();
  }
}

export function runScenario(scenario: Scenario): Promise<ScenarioRun> {
  return scenario.harness === "spawned"
    ? runSpawned(scenario)
    : runInProcess(scenario);
}
