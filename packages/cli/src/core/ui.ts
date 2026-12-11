import * as clack from "@clack/prompts";
import ora, { type Ora } from "ora";
import promptsLib from "prompts";
import { bunny } from "./colors.ts";
import { UserError } from "./errors.ts";
import { logger } from "./logger.ts";

let stdinEnded = false;
let eofWarned = false;

// Destroying stdin stops the library's poll; the escape code re-shows the cursor in case a prompt already hid it.
function abortUnanswerablePrompt(reason: "not-a-terminal" | "ended"): null {
  process.stdin.destroy();
  if (!eofWarned) {
    eofWarned = true;
    process.stdout.write(process.stdout.isTTY ? "\x1b[?25h\n" : "\n");
    logger.warn(
      reason === "ended"
        ? "Can't prompt: stdin ended while waiting for an answer. Pass values as flags, or --force to skip confirmations."
        : "Can't prompt: stdin is not an interactive terminal. Pass values as flags, or --force to skip confirmations.",
    );
  }
  return null;
}

/** Whether a test has taken over the `prompts` library's answers, even with none left. */
export function promptsAreInjected(): boolean {
  return (
    (promptsLib as unknown as { _injected?: unknown[] })._injected !== undefined
  );
}

// Injected test answers resolve without touching stdin, so they are exempt from the terminal requirement.
function hasInjectedAnswers(): boolean {
  const injected = (promptsLib as unknown as { _injected?: unknown[] })
    ._injected;
  return (injected?.length ?? 0) > 0;
}

// Prompts require an interactive terminal: piped stdin is refused up front, and the EOF race below is a backstop for a terminal that hangs up mid-prompt, where the prompts library would otherwise busy-poll the dead stream at 100% CPU forever. The null result maps to "cancelled" at each call site.
async function promptOrEof<T extends object>(
  run: () => Promise<T>,
): Promise<T | null> {
  if (
    !hasInjectedAnswers() &&
    (!process.stdin.isTTY ||
      stdinEnded ||
      process.stdin.readableEnded ||
      process.stdin.destroyed)
  ) {
    return abortUnanswerablePrompt(
      process.stdin.isTTY ? "ended" : "not-a-terminal",
    );
  }
  let onEnd = () => {};
  const eof = new Promise<null>((resolve) => {
    onEnd = () => {
      stdinEnded = true;
      // Grace period so an answer already in the pipe settles before EOF wins the race; runs at most once per process.
      setTimeout(() => resolve(null), 250);
    };
    process.stdin.once("end", onEnd);
  });
  try {
    const result = await Promise.race([run(), eof]);
    return result === null ? abortUnanswerablePrompt("ended") : result;
  } finally {
    process.stdin.off("end", onEnd);
  }
}

/**
 * Terminal-safe drop-in for the `prompts` library; always use this instead of
 * importing `prompts` directly. Same call shape, but when stdin cannot answer
 * (not a terminal, closed, `< /dev/null`) it returns `{}` without prompting,
 * so missing answers surface as `undefined` exactly like a Ctrl-C cancel.
 */
export async function prompts<T extends string = string>(
  questions: promptsLib.PromptObject<T> | Array<promptsLib.PromptObject<T>>,
  options?: promptsLib.Options,
): Promise<promptsLib.Answers<T>> {
  const result = await promptOrEof(() => promptsLib(questions, options));
  return result ?? ({} as promptsLib.Answers<T>);
}

/**
 * Masked password input. Returns an empty string if the user cancels.
 *
 * For non-interactive/agent usage, commands should accept a flag
 * (e.g. `--api-key`) that bypasses this prompt entirely.
 */
export async function readPassword(message: string): Promise<string> {
  const result = await promptOrEof(() =>
    promptsLib({
      type: "password",
      name: "value",
      message,
    }),
  );
  return result?.value ?? "";
}

// Unanswerable gate confirmations must exit non-zero: agents and CI trust exit codes, and a 0 after "Cancelled." reads as success for work that never happened.
function stdinClosedError(): UserError {
  return new UserError(
    "Confirmation required, but stdin is not an interactive terminal.",
    "Re-run with --force to skip the confirmation.",
  );
}

/**
 * Confirmation prompt. Returns `false` if the user declines or cancels.
 *
 * Pass `opts.force` to skip the prompt and return `true` immediately.
 * All commands with confirmations should expose a `--force` flag
 * so agents and scripts can run non-interactively.
 *
 * When stdin closes before an answer (CI, `< /dev/null`), a gate confirmation
 * throws so the command exits non-zero. Pass `opts.optional` for offer-style
 * prompts where declining is a normal outcome and the command should continue.
 */
export async function confirm(
  message: string,
  opts?: { force?: boolean; initial?: boolean; optional?: boolean },
): Promise<boolean> {
  if (opts?.force) return true;
  const result = await promptOrEof(() =>
    promptsLib({
      type: "confirm",
      name: "confirmed",
      message,
      initial: opts?.initial ?? false,
    }),
  );
  if (result === null && !opts?.optional) throw stdinClosedError();
  return result?.confirmed ?? false;
}

/** Like confirm, but reports Ctrl-C as "cancel" instead of folding it into "no". */
export async function confirmOrCancel(
  message: string,
  opts?: { initial?: boolean },
): Promise<"yes" | "no" | "cancel"> {
  let cancelled = false;
  const result = await promptOrEof(() =>
    promptsLib(
      {
        type: "confirm",
        name: "confirmed",
        message,
        initial: opts?.initial ?? false,
      },
      {
        onCancel: () => {
          cancelled = true;
        },
      },
    ),
  );
  if (result === null || cancelled) return "cancel";
  return result.confirmed ? "yes" : "no";
}

export async function confirmTyped(
  expected: string,
  opts?: { force?: boolean },
): Promise<boolean> {
  if (opts?.force) return true;
  const result = await promptOrEof(() =>
    promptsLib({
      type: "text",
      name: "value",
      message: `Type "${expected}" to confirm:`,
    }),
  );
  if (result === null) throw stdinClosedError();
  return result.value === expected;
}

export function isInteractive(output?: string): boolean {
  return (
    output !== "json" &&
    Boolean(process.stdin.isTTY) &&
    Boolean(process.stdout.isTTY)
  );
}

// Guard a confirmation there's nobody to answer: an unguarded prompt blocks forever in CI and lands on stdout ahead of `--output json`, so unattended runs must pass --force.
export function requireConfirmable(
  output: string | undefined,
  opts: { force?: boolean; message: string; hint: string },
): void {
  if (opts.force || isInteractive(output)) return;
  throw new UserError(opts.message, opts.hint);
}

// Every started spinner, so a line written mid-spin can clear and redraw whichever is live.
const spinners = new Set<Ora>();

/** Creates an ora spinner. Automatically silenced in non-TTY environments. */
export function spinner(text: string) {
  const spin = ora({ text, isSilent: !process.stdout.isTTY });
  const start = spin.start.bind(spin);
  const stop = spin.stop.bind(spin);
  const persist = spin.stopAndPersist.bind(spin);
  // succeed/fail/warn/info end in stopAndPersist, which skips stop() when silent, so both are wrapped.
  spin.start = (startText?: string) => {
    spinners.add(spin);
    return start(startText);
  };
  spin.stop = () => {
    spinners.delete(spin);
    return stop();
  };
  spin.stopAndPersist = (options) => {
    spinners.delete(spin);
    return persist(options);
  };
  return spin;
}

/** How many spinners are started and not yet stopped; for tests. */
export function trackedSpinners(): number {
  return spinners.size + clackSteps;
}

/** Write above any live spinner (clear, write, redraw), so the line never lands on a half-drawn frame. */
export function aboveSpinners(write: () => void): void {
  const live = [...spinners].filter((s) => s.isSpinning);
  for (const s of live) s.clear();
  write();
  for (const s of live) s.render();
}

/** Run `fn` under a started spinner, stopping it whatever happens; `fn` may update `spin.text`. */
export async function withSpinner<T>(
  text: string,
  fn: (spin: ReturnType<typeof spinner>) => Promise<T>,
): Promise<T> {
  const spin = spinner(text);
  spin.start();
  try {
    return await fn(spin);
  } finally {
    spin.stop();
  }
}

/** Open a URL in the user's default browser. */
export function openBrowser(url: string) {
  const cmds: Record<string, string[]> = {
    darwin: ["open", url],
    linux: ["xdg-open", url],
    win32: ["rundll32", "url.dll,FileProtocolHandler", url],
  };

  const args = cmds[process.platform];
  if (args) {
    Bun.spawn(args, { stdio: ["ignore", "ignore", "ignore"] });
  }
}

/** What a Clack prompt came to: an answer, a cancel (Ctrl-C, Escape), or nobody there to answer. */
export type Asked<T> = { readonly answered: T } | "cancelled" | "unanswerable";

/** A choice offered by `ask.select` and `ask.multiselect`. */
export interface AskChoice<T> {
  readonly title: string;
  readonly value: T;
  readonly hint?: string;
  readonly selected?: boolean;
}

/** The questions `ask` puts, in the shape a test can answer without a terminal. */
export interface Ask {
  select<T>(question: {
    message: string;
    choices: ReadonlyArray<AskChoice<T>>;
    initial?: number;
  }): Promise<Asked<T>>;
  multiselect<T>(question: {
    message: string;
    choices: ReadonlyArray<AskChoice<T>>;
  }): Promise<Asked<ReadonlyArray<T>>>;
  text(question: {
    message: string;
    initial?: string;
    validate?: (value: string) => true | string;
  }): Promise<Asked<string>>;
  password(question: { message: string }): Promise<Asked<string>>;
  confirm(question: {
    message: string;
    initial?: boolean;
  }): Promise<Asked<boolean>>;
}

// Prompts render on stderr, so stdout stays the command's document.
const askOutput = { output: process.stderr };

async function asked<T>(
  run: () => Promise<T | symbol>,
): Promise<Asked<Exclude<T, symbol>>> {
  const result = await promptOrEof(async () => ({ value: await run() }));
  if (result === null) return "unanswerable";
  return clack.isCancel(result.value)
    ? "cancelled"
    : { answered: result.value as Exclude<T, symbol> };
}

// Clack only answers with an index it was offered, so a miss is a bug, and reads as one.
const chosen = <T>(choices: ReadonlyArray<AskChoice<T>>, index: number): T => {
  const choice = choices[index];
  if (choice === undefined) throw new Error(`No choice at index ${index}`);
  return choice.value;
};

const answerOf = <A, B>(result: Asked<A>, map: (value: A) => B): Asked<B> =>
  typeof result === "string" ? result : { answered: map(result.answered) };

// Clack is handed indexes, so a choice's value can be any object and comes back as the very one offered.
const options = <T>(choices: ReadonlyArray<AskChoice<T>>) =>
  choices.map((choice, value) => ({
    value,
    label: choice.title,
    ...(choice.hint === undefined ? {} : { hint: choice.hint }),
  }));

/** Clack prompts behind the same terminal and EOF guards as `prompts()`. */
export const ask: Ask = {
  select: async (question) =>
    answerOf(
      await asked(() =>
        clack.select<number>({
          ...askOutput,
          message: question.message,
          options: options(question.choices),
          ...(question.initial === undefined
            ? {}
            : { initialValue: question.initial }),
        }),
      ),
      (index) => chosen(question.choices, index),
    ),
  multiselect: async (question) =>
    answerOf(
      await asked(() =>
        clack.multiselect<number>({
          ...askOutput,
          message: question.message,
          required: false,
          options: options(question.choices),
          initialValues: question.choices.flatMap((choice, index) =>
            choice.selected ? [index] : [],
          ),
        }),
      ),
      (indexes) => indexes.map((index) => chosen(question.choices, index)),
    ),
  text: (question) => {
    const validate = question.validate;
    return asked(() =>
      clack.text({
        ...askOutput,
        message: question.message,
        ...(question.initial === undefined
          ? {}
          : { initialValue: question.initial }),
        ...(validate === undefined
          ? {}
          : {
              validate: (value) => {
                const verdict = validate(value ?? "");
                return verdict === true ? undefined : verdict;
              },
            }),
      }),
    );
  },
  password: (question) =>
    asked(() => clack.password({ ...askOutput, message: question.message })),
  confirm: (question) =>
    asked(() =>
      clack.confirm({
        ...askOutput,
        message: question.message,
        initialValue: question.initial ?? false,
      }),
    ),
};

/** Clack spinners started and not yet stopped, counted whether or not they draw. */
let clackSteps = 0;

/** A Clack spinner on stderr, silent when stdout is not a terminal; `stop()` clears it. */
export function clackSpinner(text: string) {
  const silent = !process.stdout.isTTY;
  // With stderr redirected there is nothing to animate: one `- text` line on start, as ora wrote.
  const plain = !silent && !process.stderr.isTTY;
  const spin =
    silent || plain
      ? undefined
      : clack.spinner({
          output: process.stderr,
          withGuide: false,
          styleFrame: (frame) => bunny(frame),
        });
  let current = text;
  let running = false;
  const step = {
    get text() {
      return current;
    },
    set text(value: string) {
      current = value;
      if (running) spin?.message(value);
    },
    start() {
      if (running) return step;
      running = true;
      clackSteps += 1;
      if (plain) process.stderr.write(`- ${current}\n`);
      spin?.start(current);
      // Clack reads Ctrl-C as a keypress in raw mode and exits 0; cooked mode makes it SIGINT, which the root interrupts on.
      if (spin && process.stdin.isTTY) process.stdin.setRawMode(false);
      return step;
    },
    stop() {
      if (!running) return step;
      running = false;
      clackSteps -= 1;
      spin?.clear();
      return step;
    },
  };
  return step;
}
