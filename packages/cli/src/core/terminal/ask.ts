import { Prompt } from "@effect/cli";
import { FileSystem, Path, Terminal } from "@effect/platform";
import { Effect, Layer, Redacted } from "effect";
import { logger } from "@/core/logger.ts";
import { processTerminal } from "./terminal.ts";

export interface Choice {
  readonly title: string;
  readonly value: unknown;
  readonly description?: string;
  readonly selected?: boolean;
}

/** One question, as plain data, so tests can answer it without a terminal. */
export type Question =
  | {
      readonly type: "select";
      readonly message: string;
      readonly choices: ReadonlyArray<Choice>;
      readonly initial?: number;
    }
  | {
      readonly type: "multiselect";
      readonly message: string;
      readonly choices: ReadonlyArray<Choice>;
    }
  | {
      readonly type: "text";
      readonly message: string;
      readonly initial?: string;
      readonly validate?: (value: string) => true | string;
    }
  | { readonly type: "password"; readonly message: string }
  | {
      readonly type: "confirm";
      readonly message: string;
      readonly initial?: boolean;
    };

/** An answer, a cancel (Ctrl-C, Ctrl-D, stdin closed), or nobody at a terminal to ask. */
export type Answer =
  | { readonly answered: unknown }
  | "cancelled"
  | "unanswerable";

type Answerer = (question: Question) => Promise<Answer>;

let answerer: Answerer | undefined;

/** Tests answer every question through this instead of a terminal; `undefined` restores the terminal. */
export const answerWith = (next: Answerer | undefined): void => {
  answerer = next;
};

/** Whether a question can be answered: a test is answering, or stdin and stderr are a terminal. */
export const canAsk = (): boolean =>
  answerer !== undefined ||
  Boolean(process.stdin.isTTY && process.stderr.isTTY);

const drawn = (question: Question): Prompt.Prompt<unknown> => {
  switch (question.type) {
    case "select":
      return Prompt.select({
        message: question.message,
        choices: question.choices.map((choice, index) => ({
          title: choice.title,
          value: index,
          ...(choice.description ? { description: choice.description } : {}),
        })),
      }).pipe(Prompt.map((index) => question.choices[index]?.value));
    case "multiselect":
      return Prompt.multiSelect({
        message: question.message,
        choices: question.choices.map((choice, index) => ({
          title: choice.title,
          value: index,
          ...(choice.selected ? { selected: true } : {}),
        })),
      }).pipe(
        Prompt.map((indexes) =>
          indexes.map((index) => question.choices[index]?.value),
        ),
      );
    case "text":
      return Prompt.text({
        message: question.message,
        ...(question.initial === undefined
          ? {}
          : { default: question.initial }),
        ...(question.validate
          ? {
              validate: (value: string) => {
                const verdict = question.validate?.(value) ?? true;
                return verdict === true
                  ? Effect.succeed(value)
                  : Effect.fail(verdict);
              },
            }
          : {}),
      });
    case "password":
      return Prompt.hidden({ message: question.message }).pipe(
        Prompt.map(Redacted.value),
      );
    case "confirm":
      return Prompt.confirm({
        message: question.message,
        initial: question.initial ?? false,
      });
  }
};

// Only the file prompts read files; none is used, so the file system is a stub.
const environment = Layer.mergeAll(
  Layer.succeed(Terminal.Terminal, processTerminal),
  Path.layer,
  FileSystem.layerNoop({}),
);

let warned = false;

const warnOnce = (message: string) => {
  if (warned) return;
  warned = true;
  process.stdout.write("\n");
  logger.warn(message);
};

/** Ask one question: answered by a test when one is answering, drawn on the terminal otherwise. */
export const ask = (question: Question): Promise<Answer> => {
  if (answerer) return answerer(question);
  if (!canAsk()) {
    warnOnce(
      "Can't prompt: stdin is not an interactive terminal. Pass values as flags, or --force to skip confirmations.",
    );
    return Promise.resolve("unanswerable");
  }
  return Effect.runPromise(
    Prompt.run(drawn(question)).pipe(
      Effect.map((answered): Answer => ({ answered })),
      Effect.catchTag("QuitException", () =>
        Effect.succeed<Answer>("cancelled"),
      ),
      Effect.provide(environment),
    ),
  );
};
