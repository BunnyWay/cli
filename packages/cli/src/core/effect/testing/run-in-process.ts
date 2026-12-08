/** What one in-process run of a command printed and how it ended. */
export interface InProcessRun {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

class ExitSignal extends Error {
  constructor(readonly code: number) {
    super(`process.exit(${code})`);
  }
}

const text = (chunk: unknown): string =>
  typeof chunk === "string"
    ? chunk
    : chunk instanceof Uint8Array
      ? new TextDecoder().decode(chunk)
      : String(chunk);

const line = (values: ReadonlyArray<unknown>): string =>
  `${values
    .map((value) =>
      typeof value === "string" ? value : Bun.inspect(value, { colors: false }),
    )
    .join(" ")}\n`;

/**
 * Run a command in this process and collect what it writes and its exit
 * code, for a test that needs a scripted prompt. While `body` runs,
 * `process.exit` throws instead of exiting, stdout and stderr are captured,
 * and `process.exitCode` is put back afterwards, so a command that sets it
 * cannot fail the test run.
 */
export const runInProcess = async (
  body: () => Promise<unknown>,
): Promise<InProcessRun> => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const saved = {
    exit: process.exit,
    exitCode: process.exitCode,
    write: process.stdout.write,
    log: console.log,
    error: console.error,
  };
  const requested: number[] = [];
  process.exit = ((code?: number) => {
    requested.push(code ?? 0);
    throw new ExitSignal(code ?? 0);
  }) as typeof process.exit;
  process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
    stdout.push(text(chunk));
    const callback = rest.find((entry) => typeof entry === "function");
    if (typeof callback === "function") callback();
    return true;
  }) as typeof process.stdout.write;
  console.log = (...values: unknown[]) => void stdout.push(line(values));
  console.error = (...values: unknown[]) => void stderr.push(line(values));
  process.exitCode = 0;
  try {
    await body();
  } catch (thrown) {
    if (!(thrown instanceof ExitSignal)) throw thrown;
  } finally {
    process.exit = saved.exit;
    process.stdout.write = saved.write;
    console.log = saved.log;
    console.error = saved.error;
  }
  const set = process.exitCode;
  process.exitCode = saved.exitCode ?? 0;
  return {
    // The first exit asked for is the command's; anything after it is the unwinding.
    exitCode: requested[0] ?? (typeof set === "number" ? set : 0),
    stdout: stdout.join(""),
    stderr: stderr.join(""),
  };
};
