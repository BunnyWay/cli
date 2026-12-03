import { Effect } from "effect";
import type { OutputService } from "@/core/effect/output.ts";

export interface CapturedLine {
  readonly channel: keyof OutputService;
  readonly text: string;
}

export interface CapturedOutput {
  readonly output: OutputService;
  /** Every line, in the order written, with the channel it went to. */
  readonly lines: () => ReadonlyArray<CapturedLine>;
  /** What went to stdout: the `log` lines. */
  readonly stdout: () => ReadonlyArray<string>;
  /** What went to stderr, each line prefixed with its channel. */
  readonly stderr: () => ReadonlyArray<string>;
}

/** `Output` that prints nothing and keeps every line. */
export const capturedOutput = (): CapturedOutput => {
  const lines: CapturedLine[] = [];
  const to = (channel: keyof OutputService) => (text?: string) =>
    Effect.sync(() => void lines.push({ channel, text: text ?? "" }));
  return {
    lines: () => [...lines],
    stdout: () =>
      lines.filter((line) => line.channel === "log").map((line) => line.text),
    stderr: () =>
      lines
        .filter((line) => line.channel !== "log")
        .map((line) => `${line.channel}: ${line.text}`),
    output: {
      log: to("log"),
      info: to("info"),
      success: to("success"),
      warn: to("warn"),
      error: to("error"),
      dim: to("dim"),
      accent: to("accent"),
      debug: to("debug"),
    },
  };
};
