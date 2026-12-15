import { Cause, type Context, Effect, Exit, Option, Redacted } from "effect";
import type { Clients } from "@/catalogue/clients.ts";
import type { CatalogueInputError } from "@/catalogue/operation.ts";
import type { SharedFailure } from "@/core/effect/api-failures.ts";
import { type LegacyFailure, legacyFailureFrom } from "@/core/effect/legacy.ts";
import { livePrompt } from "@/core/effect/live.ts";
import {
  Prompt,
  type PromptChoice,
  type PromptService,
  type PromptUnanswered,
} from "@/core/effect/prompt.ts";
import { UserError } from "@/core/errors.ts";
import { type Spinner, spin } from "@/core/terminal/spinner.ts";

/** The typed failures an effect run from the promise code below may end in. */
export type BridgedFailure = SharedFailure | CatalogueInputError;

/** A typed failure carried through promise code, put back in the error channel by `withLegacy`. */
class Escaped extends Error {
  constructor(readonly failure: BridgedFailure) {
    super(failure._tag);
  }
}

let prompt: PromptService = livePrompt;
let clients: Context.Context<Clients> | undefined;

/**
 * Run promise code from the workflows (deploy, the walkthrough, docker
 * logins) under this command's `Prompt` and API clients. A typed failure
 * it ran into comes back typed; a thrown `UserError` becomes a `LegacyFailure`.
 */
export const withLegacy = <A>(
  run: () => Promise<A>,
): Effect.Effect<A, BridgedFailure, Prompt | Clients> =>
  Effect.gen(function* () {
    const commandPrompt = yield* Prompt;
    const context = yield* Effect.context<Clients>();
    const previous = { prompt, clients };
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => {
        prompt = commandPrompt;
        clients = context;
      }),
      () =>
        Effect.tryPromise({ try: run, catch: (thrown) => thrown }).pipe(
          Effect.catchAll((thrown) => {
            if (thrown instanceof Escaped) return Effect.fail(thrown.failure);
            return Option.match(legacyFailureFrom(thrown), {
              onSome: (failure) => Effect.fail(failure),
              onNone: () => Effect.die(thrown),
            });
          }),
        ),
      () =>
        Effect.sync(() => {
          prompt = previous.prompt;
          clients = previous.clients;
        }),
    );
  });

/** Run an API effect from promise code inside `withLegacy`; its failure is rethrown for `withLegacy` to restore. */
export const runEffect = async <A>(
  effect: Effect.Effect<A, BridgedFailure, Clients>,
): Promise<A> => {
  if (!clients)
    throw new Error("runEffect is only available inside withLegacy.");
  const exit = await Effect.runPromiseExit(Effect.provide(effect, clients));
  if (Exit.isSuccess(exit)) return exit.value;
  const failure = Cause.failureOption(exit.cause);
  if (Option.isSome(failure)) throw new Escaped(failure.value);
  throw Cause.squash(exit.cause);
};

/** The status of an API refusal an API effect ended in, for code that handles one status itself. */
export const rejectedStatus = (thrown: unknown): number | undefined =>
  thrown instanceof Escaped && thrown.failure._tag === "ApiRejected"
    ? thrown.failure.status
    : undefined;

/** The API's own message for a refusal, when `thrown` is one. */
export const rejectedMessage = (thrown: unknown): string | undefined =>
  thrown instanceof Escaped && thrown.failure._tag === "ApiRejected"
    ? thrown.failure.message
    : undefined;

// No answer (a cancel, or nobody at a terminal) is `undefined`, as a cancelled prompt always was here.
const answer = async <T>(
  effect: Effect.Effect<T, PromptUnanswered>,
): Promise<T | undefined> => {
  const exit = await Effect.runPromiseExit(effect);
  return Exit.isSuccess(exit) ? exit.value : undefined;
};

/** Questions for promise code, through the command's `Prompt`. */
export const ask = {
  select: <T>(
    message: string,
    choices: ReadonlyArray<PromptChoice<T>>,
    initial?: number,
  ) =>
    answer(
      prompt.select({
        message,
        choices,
        ...(initial === undefined ? {} : { initial }),
      }),
    ),
  multiselect: <T>(message: string, choices: ReadonlyArray<PromptChoice<T>>) =>
    answer(prompt.multiselect({ message, choices })),
  text: (
    message: string,
    options: {
      readonly initial?: string;
      readonly validate?: (value: string) => true | string;
    } = {},
  ) => answer(prompt.text({ message, ...options })),
  number: async (message: string, initial: number) => {
    const typed = await answer(
      prompt.text({
        message,
        initial: String(initial),
        validate: (value) =>
          value.trim() !== "" && Number.isFinite(Number(value))
            ? true
            : "Enter a number.",
      }),
    );
    return typed === undefined ? undefined : Number(typed);
  },
  password: async (message: string) => {
    const typed = await answer(prompt.password({ message }));
    return typed === undefined ? undefined : Redacted.value(typed);
  },
  /** Yes or no; `undefined` when unanswered. */
  confirm: (message: string, initial = false) =>
    answer(prompt.confirm({ message, initial })),
  /** A confirmation guarding an action: nobody there to answer is an error, so the command exits non-zero. */
  gate: async (message: string): Promise<boolean> => {
    const exit = await Effect.runPromiseExit(prompt.gate({ message }));
    if (Exit.isSuccess(exit)) return exit.value;
    throw new UserError(
      "Confirmation required, but stdin is not an interactive terminal.",
      "Re-run with --force to skip the confirmation.",
    );
  },
};

/** A spinner for promise code: the one `Progress` draws, silent when stdout is not a terminal. */
export const spinner = (label: string): Spinner => spin(label);

/** Run `work` under a spinner, stopping it however `work` ends. */
export const spinning = async <A>(
  label: string,
  work: () => Promise<A>,
): Promise<A> => {
  const running = spin(label);
  try {
    return await work();
  } finally {
    running.stop();
  }
};

/** Install a prompt for tests of the promise code; returns the restore. */
export const installPrompt = (next: PromptService): (() => void) => {
  const previous = prompt;
  prompt = next;
  return () => {
    prompt = previous;
  };
};
