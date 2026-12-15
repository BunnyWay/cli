import { Effect, Layer, Redacted } from "effect";
import { logger } from "@/core/logger.ts";
import { confirm, confirmTyped, isInteractive, prompts } from "@/core/ui.ts";
import { Browser, browserLaunch } from "./browser.ts";
import { Interactivity } from "./interactivity.ts";
import { fromLegacy } from "./legacy.ts";
import { Output } from "./output.ts";
import {
  Prompt,
  type PromptChoice,
  type PromptOperation,
  type PromptService,
  PromptUnanswered,
} from "./prompt.ts";

const ANSWER = "value";

const unanswered = (operation: PromptOperation, message: string) =>
  new PromptUnanswered({ operation, message });

/** The choice the library answered with, by identity: nothing typed leaves the prompt unchecked. */
const choiceFor = <T>(
  choices: ReadonlyArray<PromptChoice<T>>,
  answer: unknown,
): PromptChoice<T> | undefined =>
  choices.find((choice) => Object.is(choice.value, answer));

const libraryChoices = <T>(choices: ReadonlyArray<PromptChoice<T>>) =>
  choices.map((choice) => ({
    title: choice.title,
    value: choice.value,
    ...(choice.description === undefined
      ? {}
      : { description: choice.description }),
    ...(choice.selected === undefined ? {} : { selected: choice.selected }),
  }));

/** `Prompt` over `core/ui.ts`, unchanged: its refusal without a terminal and the line it writes stay. */
export const livePrompt: PromptService = {
  select: (question) =>
    Effect.flatMap(
      Effect.promise(() =>
        prompts({
          type: "select",
          name: ANSWER,
          message: question.message,
          choices: libraryChoices(question.choices),
          ...(question.initial === undefined
            ? {}
            : { initial: question.initial }),
        }),
      ),
      (answers) => {
        const choice = choiceFor(question.choices, answers[ANSWER]);
        return choice === undefined
          ? Effect.fail(unanswered("select", question.message))
          : Effect.succeed(choice.value);
      },
    ),
  multiselect: (question) =>
    Effect.flatMap(
      Effect.promise(() =>
        prompts({
          type: "multiselect",
          name: ANSWER,
          message: question.message,
          choices: libraryChoices(question.choices),
          ...(question.hint === undefined ? {} : { hint: question.hint }),
          ...(question.instructions === undefined
            ? {}
            : { instructions: question.instructions }),
        }),
      ),
      (answers) => {
        const picked: unknown = answers[ANSWER];
        if (!Array.isArray(picked)) {
          return Effect.fail(unanswered("multiselect", question.message));
        }
        return Effect.succeed(
          picked.flatMap((answer: unknown) => {
            const choice = choiceFor(question.choices, answer);
            return choice === undefined ? [] : [choice.value];
          }),
        );
      },
    ),
  text: (question) =>
    Effect.flatMap(
      Effect.promise(() =>
        prompts({
          type: "text",
          name: ANSWER,
          message: question.message,
          ...(question.initial === undefined
            ? {}
            : { initial: question.initial }),
          ...(question.validate === undefined
            ? {}
            : { validate: question.validate }),
        }),
      ),
      (answers) => {
        const answer: unknown = answers[ANSWER];
        return typeof answer === "string"
          ? Effect.succeed(answer)
          : Effect.fail(unanswered("text", question.message));
      },
    ),
  password: (question) =>
    Effect.flatMap(
      Effect.promise(() =>
        prompts({ type: "password", name: ANSWER, message: question.message }),
      ),
      (answers) => {
        const answer: unknown = answers[ANSWER];
        return typeof answer === "string"
          ? Effect.succeed(Redacted.make(answer))
          : Effect.fail(unanswered("password", question.message));
      },
    ),
  confirm: (question) =>
    Effect.flatMap(
      Effect.promise(() =>
        prompts({
          type: "confirm",
          name: ANSWER,
          message: question.message,
          initial: question.initial ?? false,
        }),
      ),
      (answers) => {
        const answer: unknown = answers[ANSWER];
        return typeof answer === "boolean"
          ? Effect.succeed(answer)
          : Effect.fail(unanswered("confirm", question.message));
      },
    ),
  // `confirm` throws its own UserError when nobody can answer; that is the one failure of a gate.
  gate: (question) =>
    Effect.mapError(
      fromLegacy(() =>
        confirm(question.message, { initial: question.initial ?? false }),
      ),
      () => unanswered("gate", question.message),
    ),
  typedGate: (expected) =>
    Effect.mapError(
      fromLegacy(() => confirmTyped(expected)),
      () => unanswered("typed-gate", `Type "${expected}" to confirm:`),
    ),
  offer: (question) =>
    Effect.promise(() =>
      confirm(question.message, {
        initial: question.initial ?? false,
        optional: true,
      }),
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
