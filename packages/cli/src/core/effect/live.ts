import { Effect, Layer, Redacted } from "effect";
import { logger } from "@/core/logger.ts";
import type { Answer, Question } from "@/core/terminal/ask.ts";
import { isInteractive } from "@/core/terminal/interactive.ts";
import { Browser, browserLaunch } from "./browser.ts";
import { Interactivity } from "./interactivity.ts";
import { Output } from "./output.ts";
import {
  Prompt,
  type PromptChoice,
  type PromptOperation,
  type PromptService,
  PromptUnanswered,
} from "./prompt.ts";

// Loaded on the first question, so a run that asks nothing never imports the prompt library.
const ask = (question: Question): Promise<Answer> =>
  import("@/core/terminal/ask.ts").then((m) => m.ask(question));

const unanswered = (operation: PromptOperation, message: string) =>
  new PromptUnanswered({ operation, message });

/** The answer, or the prompt's failure: a cancel and nobody to ask both fail it, as the old prompts did. */
const asked = <T>(
  operation: PromptOperation,
  question: Question,
  read: (answered: unknown) => T | undefined,
) =>
  Effect.flatMap(
    Effect.promise(() => ask(question)),
    (answer): Effect.Effect<T, PromptUnanswered> => {
      const value =
        typeof answer === "object" ? read(answer.answered) : undefined;
      return value === undefined
        ? Effect.fail(unanswered(operation, question.message))
        : Effect.succeed(value);
    },
  );

const choices = <T>(list: ReadonlyArray<PromptChoice<T>>) =>
  list.map((choice) => ({
    title: choice.title,
    value: choice.value,
    ...(choice.description === undefined
      ? {}
      : { description: choice.description }),
    ...(choice.selected === undefined ? {} : { selected: choice.selected }),
  }));

const asBoolean = (value: unknown) =>
  typeof value === "boolean" ? value : undefined;
const asString = (value: unknown) =>
  typeof value === "string" ? value : undefined;

/** `Prompt` at the terminal, through `core/terminal/ask.ts`; tests answer the same questions there. */
export const livePrompt: PromptService = {
  select: (question) =>
    asked(
      "select",
      {
        type: "select",
        message: question.message,
        choices: choices(question.choices),
        ...(question.initial === undefined
          ? {}
          : { initial: question.initial }),
      },
      (value) =>
        question.choices.find((choice) => Object.is(choice.value, value))
          ?.value,
    ),
  multiselect: (question) =>
    asked(
      "multiselect",
      {
        type: "multiselect",
        message: question.message,
        choices: choices(question.choices),
      },
      (value) =>
        Array.isArray(value)
          ? value.flatMap((picked) =>
              question.choices
                .filter((choice) => Object.is(choice.value, picked))
                .map((choice) => choice.value),
            )
          : undefined,
    ),
  text: (question) =>
    asked(
      "text",
      {
        type: "text",
        message: question.message,
        ...(question.initial === undefined
          ? {}
          : { initial: question.initial }),
        ...(question.validate === undefined
          ? {}
          : { validate: question.validate }),
      },
      asString,
    ),
  password: (question) =>
    Effect.map(
      asked(
        "password",
        { type: "password", message: question.message },
        asString,
      ),
      Redacted.make,
    ),
  confirm: (question) =>
    asked(
      "confirm",
      {
        type: "confirm",
        message: question.message,
        initial: question.initial ?? false,
      },
      asBoolean,
    ),
  // A cancel is a no; only nobody there to answer fails a gate.
  gate: (question) =>
    Effect.flatMap(
      Effect.promise(() =>
        ask({
          type: "confirm",
          message: question.message,
          initial: question.initial ?? false,
        }),
      ),
      (answer) =>
        answer === "unanswerable"
          ? Effect.fail(unanswered("gate", question.message))
          : Effect.succeed(answer !== "cancelled" && answer.answered === true),
    ),
  typedGate: (expected) => {
    const message = `Type "${expected}" to confirm:`;
    return Effect.flatMap(
      Effect.promise(() => ask({ type: "text", message })),
      (answer) =>
        answer === "unanswerable"
          ? Effect.fail(unanswered("typed-gate", message))
          : Effect.succeed(
              answer !== "cancelled" && answer.answered === expected,
            ),
    );
  },
  offer: (question) =>
    Effect.map(
      Effect.promise(() =>
        ask({
          type: "confirm",
          message: question.message,
          initial: question.initial ?? false,
        }),
      ),
      (answer) => typeof answer === "object" && answer.answered === true,
    ),
};

export const liveOutput = Output.of({
  log: (text) => Effect.sync(() => void logger.log(text)),
  info: (text) => Effect.sync(() => logger.info(text)),
  success: (text) => Effect.sync(() => logger.success(text)),
  warn: (text) => Effect.sync(() => logger.warn(text)),
  error: (text) => Effect.sync(() => logger.error(text)),
  dim: (text) => Effect.sync(() => logger.dim(text)),
  accent: (text) => Effect.sync(() => logger.accent(text)),
  debug: (text) => Effect.sync(() => logger.debug(text, true)),
});

export const liveInteractivity = Interactivity.of({
  canPrompt: (output) => Effect.sync(() => isInteractive(output)),
  stdoutIsTerminal: (output) =>
    Effect.sync(() => output !== "json" && Boolean(process.stdout.isTTY)),
  stdinIsTerminal: () => Effect.sync(() => Boolean(process.stdin.isTTY)),
});

export const liveBrowser = Browser.of({
  open: (url) =>
    Effect.sync(() => {
      const launch = browserLaunch(process.platform, url, process.env);
      if (launch === undefined) return;
      Bun.spawn([...launch.command], {
        stdio: ["ignore", "ignore", "ignore"],
        env: launch.env,
      });
    }),
});

/** The terminal: prompts, output, the browser, and who is at the other end. */
export const terminalLayer: Layer.Layer<
  Prompt | Output | Browser | Interactivity
> = Layer.mergeAll(
  Layer.succeed(Prompt, livePrompt),
  Layer.succeed(Output, liveOutput),
  Layer.succeed(Browser, liveBrowser),
  Layer.succeed(Interactivity, liveInteractivity),
);
