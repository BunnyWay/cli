import { Effect, Layer, Redacted } from "effect";
import { logger } from "@/core/logger.ts";
import {
  type Ask,
  type Asked,
  ask,
  confirm,
  confirmTyped,
  isInteractive,
  prompts,
  promptsAreInjected,
} from "@/core/ui.ts";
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

/** `Prompt` over the `prompts` library in `core/ui.ts`, which is what injected test answers reach. */
export const injectedPrompt: PromptService = {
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

/** The answer, or the failure of an operation that needs one. */
const required = <T>(
  operation: PromptOperation,
  message: string,
  result: Asked<T>,
): Effect.Effect<T, PromptUnanswered> =>
  typeof result === "string"
    ? Effect.fail(unanswered(operation, message))
    : Effect.succeed(result.answered);

/** `Prompt` drawn by Clack; a gate reads a cancel as no, and only nobody there to answer fails it. */
export const clackPrompt = (questions: Ask): PromptService => ({
  select: (question) =>
    Effect.flatMap(
      Effect.promise(() =>
        questions.select({
          message: question.message,
          choices: question.choices.map(toAsk),
          ...(question.initial === undefined
            ? {}
            : { initial: question.initial }),
        }),
      ),
      (result) => required("select", question.message, result),
    ),
  multiselect: (question) =>
    Effect.flatMap(
      Effect.promise(() =>
        questions.multiselect({
          message: question.message,
          choices: question.choices.map(toAsk),
        }),
      ),
      (result) => required("multiselect", question.message, result),
    ),
  text: (question) =>
    Effect.flatMap(
      Effect.promise(() =>
        questions.text({
          message: question.message,
          ...(question.initial === undefined
            ? {}
            : { initial: question.initial }),
          ...(question.validate === undefined
            ? {}
            : { validate: question.validate }),
        }),
      ),
      (result) => required("text", question.message, result),
    ),
  password: (question) =>
    Effect.flatMap(
      Effect.promise(() => questions.password({ message: question.message })),
      (result) =>
        Effect.map(
          required("password", question.message, result),
          Redacted.make,
        ),
    ),
  confirm: (question) =>
    Effect.flatMap(
      Effect.promise(() => questions.confirm(question)),
      (result) => required("confirm", question.message, result),
    ),
  gate: (question) =>
    Effect.flatMap(
      Effect.promise(() => questions.confirm(question)),
      (result) =>
        result === "cancelled"
          ? Effect.succeed(false)
          : required("gate", question.message, result),
    ),
  typedGate: (expected) => {
    const message = `Type "${expected}" to confirm:`;
    return Effect.flatMap(
      Effect.promise(() => questions.text({ message })),
      (result) =>
        result === "cancelled"
          ? Effect.succeed(false)
          : Effect.map(
              required("typed-gate", message, result),
              (typed) => typed === expected,
            ),
    );
  },
  offer: (question) =>
    Effect.map(
      Effect.promise(() => questions.confirm(question)),
      (result) => (typeof result === "string" ? false : result.answered),
    ),
});

const toAsk = <T>(choice: PromptChoice<T>) => ({
  title: choice.title,
  value: choice.value,
  ...(choice.description === undefined ? {} : { hint: choice.description }),
  ...(choice.selected === undefined ? {} : { selected: choice.selected }),
});

const drawn = clackPrompt(ask);

// Injected answers belong to the `prompts` library, so a run a test answers goes there and every other run is drawn by Clack.
const answering = (): PromptService =>
  promptsAreInjected() ? injectedPrompt : drawn;

/** `Prompt` at the terminal: Clack, or the `prompts` library while a test injects answers. */
export const livePrompt: PromptService = {
  select: (question) => Effect.suspend(() => answering().select(question)),
  multiselect: (question) =>
    Effect.suspend(() => answering().multiselect(question)),
  text: (question) => Effect.suspend(() => answering().text(question)),
  password: (question) => Effect.suspend(() => answering().password(question)),
  confirm: (question) => Effect.suspend(() => answering().confirm(question)),
  gate: (question) => Effect.suspend(() => answering().gate(question)),
  typedGate: (expected) =>
    Effect.suspend(() => answering().typedGate(expected)),
  offer: (question) => Effect.suspend(() => answering().offer(question)),
};

/** The terminal: prompts, output, the browser, and who is at the other end. */
export const terminalLayer: Layer.Layer<
  Prompt | Output | Browser | Interactivity
> = Layer.mergeAll(
  Layer.succeed(Prompt, livePrompt),
  Layer.succeed(Output, liveOutput),
  Layer.succeed(Browser, liveBrowser),
  Layer.succeed(Interactivity, liveInteractivity),
);
