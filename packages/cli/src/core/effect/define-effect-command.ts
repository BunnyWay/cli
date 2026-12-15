import {
  describeCause,
  describeCauseWithStack,
  describeKnownCause,
} from "@bunny.net/effect-kit/api";
import {
  Cause,
  Data,
  Effect,
  Exit,
  type Layer,
  Option,
  type Scope,
} from "effect";
import type { Argv, CommandModule } from "yargs";
import { defineCommand } from "@/core/define-command.ts";
import { ApiError, UserError } from "@/core/errors.ts";
import { logger } from "@/core/logger.ts";
import type { GlobalArgs } from "@/core/types.ts";
import type { Browser } from "./browser.ts";
import type { Interactivity } from "./interactivity.ts";
import { Output } from "./output.ts";
import type { Prompt } from "./prompt.ts";

/** What every failure in an effect command's error channel is: a tagged error. */
export interface Tagged {
  readonly _tag: string;
}

/**
 * What the user sees for one failure. With a `status` it is presented as an
 * API error: the JSON error document carries `status`, `field` and
 * `validationErrors`, and a 401 or 403 gets the credential hint. Without
 * one it is a refusal of the command's own, with its message and its hint.
 * Either way the command exits 1, unless
 * `unexpected` is set.
 */
export interface ErrorPresentation {
  readonly message: string;
  readonly hint?: string;
  readonly status?: number;
  readonly field?: string;
  readonly validationErrors?: ReadonlyArray<{
    readonly field?: string;
    readonly message?: string;
  }>;
  /**
   * More about the failure, printed as a debug line under `--verbose` only.
   * Built by the kit's `describeCause`, never from a cause's own message.
   */
  readonly detail?: string;
  /**
   * Present the failure as an unexpected error: "An unexpected error
   * occurred." in text, `message` in the JSON error document, exit 2. For a
   * failure the old stack lets through as a thrown exception, so its exit
   * code does not change.
   */
  readonly unexpected?: true;
}

/**
 * One entry per failure tag. The type is total: a tag in `E` with no entry
 * does not compile, and an `E` that is not a union of tagged errors (an
 * `Error`, `unknown`) is refused by the bridge.
 */
export type ErrorTable<E extends Tagged> = {
  readonly [Tag in E["_tag"]]:
    | ErrorPresentation
    | ((error: Extract<E, { readonly _tag: Tag }>) => ErrorPresentation);
};

/** What `prepare` returns when the person declined a confirmation: the command prints "Cancelled." and exits 0. */
export const Declined: unique symbol = Symbol.for("@bunny.net/cli/Declined");
export type Declined = typeof Declined;

const isDeclined = <Input>(prepared: Input | Declined): prepared is Declined =>
  prepared === Declined;

interface CommandShape<A> {
  readonly command: string;
  readonly aliases?: readonly string[];
  readonly describe: string;
  readonly hidden?: boolean;
  readonly examples?: ReadonlyArray<readonly [string, string]>;
  readonly epilogue?: string;
  readonly builder?: (yargs: Argv) => Argv<A>;
}

interface Presented<Result> {
  /** The document `--output json` prints. */
  readonly json: (result: Result) => unknown;
  /** Pretty by default; `compact` prints one line. */
  readonly jsonStyle?: "pretty" | "compact";
  /** 1 to exit non-zero after printing the output in full, with no error document. */
  readonly exitCode?: (result: Result) => 0 | 1;
}

/** The services that reach the person at the terminal. A command stage may use them; a use case may not. */
export type TerminalService = Prompt | Output | Browser | Interactivity;

/** What a use case may require: everything the family provides except the terminal. */
export type Headless<R> = Exclude<R, TerminalService>;

/** A command that is one use case: flags in, the use case, the result out. */
export interface StagedCommand<
  A,
  Input,
  Result,
  EP extends Tagged,
  EU extends Tagged,
  EA extends Tagged,
  R,
  Missing extends Tagged,
> extends CommandShape<A>,
    Presented<Result> {
  /**
   * Turn flags into the use case's input. May prompt and may read; what it
   * validated goes into the input, so nothing is read twice.
   */
  readonly prepare: (
    args: A & GlobalArgs,
  ) => Effect.Effect<Input | Declined, EP, R>;
  /**
   * The use case. It cannot prompt, print or open a browser: an effect
   * that requires one of those services is not accepted here.
   */
  readonly program: (input: Input) => Effect.Effect<Result, EU, Headless<R>>;
  /** The text output. Not called under `--output json`. */
  readonly render: (
    result: Result,
    args: A & GlobalArgs,
  ) => Effect.Effect<void, never, Output>;
  /**
   * Runs after the output, in every format but JSON: a follow-up offer, or
   * what a person is told once the news is out (where a script is live,
   * read after the line that says it was published). Under JSON it does not
   * run, so nothing can follow the document.
   */
  readonly after?: (
    result: Result,
    prepared: Input,
    args: A & GlobalArgs,
  ) => Effect.Effect<void, EA, R>;
  /** The entries the family's table does not already hold. */
  readonly errors: ErrorTable<Missing>;
}

/** A command that interleaves prompts, output and several use cases. It prints its own text. */
export interface FlowCommand<
  A,
  Result,
  E extends Tagged,
  R,
  Missing extends Tagged,
> extends CommandShape<A>,
    Presented<Result> {
  readonly run: (args: A & GlobalArgs) => Effect.Effect<Result, E, R>;
  readonly errors: ErrorTable<Missing>;
}

/** The shape of any error table, whatever failures it is for. */
export type AnyTable = Readonly<
  Record<string, ErrorPresentation | ((error: never) => ErrorPresentation)>
>;

/** What a command family shares: the services its commands run on, and how its failures read. */
export interface EffectFamily<R, EL extends Tagged, Table extends AnyTable> {
  /** Called once per invocation. The layer is built once, and the whole command runs under it. */
  readonly layer: (args: GlobalArgs) => Layer.Layer<R | Output, EL>;
  /** The entries every command of the family shares. Start from `sharedErrors`. */
  readonly errors: Table;
  /**
   * How the keys of the documents the family prints under `--output json`
   * are written. Left out, a document is printed as built. An error
   * document is `defineCommand`'s either way, with its lower-case keys
   * (`error`, `hint`, `status`, `field`, `validationErrors`): errors read
   * the same across the CLI.
   */
  readonly documentKeys?: "pascal";
}

/** The failures of `E` the family's table has no entry for: what a command's own table must hold. */
export type Unmapped<E extends Tagged, Table> = Exclude<
  E,
  { readonly _tag: keyof Table }
>;

// The checks a mapped type cannot make. Each is written as a property no definition has: when it fails the command
// does not compile and the property's name is the message; when it passes the type is `unknown`.

/** Each entry of the family's table accepts the failure a command really has under that tag. */
export type FamilyTableFits<E extends Tagged, Table> =
  Pick<Table, E["_tag"] & keyof Table> extends ErrorTable<
    Extract<E, { readonly _tag: keyof Table }>
  >
    ? unknown
    : {
        readonly "an entry of the family's error table does not accept this command's failure of the same tag": never;
      };

/**
 * Every failure has a literal tag. `{ _tag: string }` would match every
 * entry and none, and the table could not be total. A template-literal tag
 * (`` `Not${string}` ``) is not caught; `Data.TaggedError` cannot make one.
 */
export type LiteralTags<E extends Tagged> = string extends E["_tag"]
  ? {
      readonly "a failure's _tag must be a literal, as Data.TaggedError gives it": never;
    }
  : unknown;

/**
 * A command's table holds its missing entries and nothing else. An entry
 * under a tag the family already maps would shadow the family's, unchecked,
 * so those keys are refused; and because this type has known keys, an
 * object literal with any other key (a misspelt tag) is refused as well.
 * The `_tag` key is there so the type has a known key even when the
 * family's table is empty. A table passed as a variable or built by a
 * spread is not an object literal: it may hold entries the command never
 * uses, though still none that shadows the family's.
 */
export type OnlyMissing<Table> = {
  readonly errors: { readonly [Tag in keyof Table | "_tag"]?: never };
};

/** The family's table names its tags: an index signature would claim every tag and check none. */
export type NamedEntries<Table> = string extends keyof Table
  ? {
      readonly errors: "the family's error table must name its tags, not be a Record<string, ...>";
    }
  : unknown;

type Checked<E extends Tagged, Table> = FamilyTableFits<E, Table> &
  LiteralTags<E> &
  OnlyMissing<Table>;

/** What `staged` takes: the command, and the checks on its error table. */
export type StagedDefinition<
  A,
  Input,
  Result,
  EP extends Tagged,
  EU extends Tagged,
  EA extends Tagged,
  R,
  EL extends Tagged,
  Table,
> = StagedCommand<
  A,
  Input,
  Result,
  EP,
  EU,
  EA,
  R | Output | Scope.Scope,
  Unmapped<EP | EU | EA | EL, Table>
> &
  Checked<EP | EU | EA | EL, Table>;

/** What `flow` takes: the command, and the checks on its error table. */
export type FlowDefinition<
  A,
  Result,
  E extends Tagged,
  R,
  EL extends Tagged,
  Table,
> = FlowCommand<
  A,
  Result,
  E,
  R | Output | Scope.Scope,
  Unmapped<E | EL, Table>
> &
  Checked<E | EL, Table>;

/** A command that takes no flag of its own. */
export type NoArguments = Record<never, never>;

/** What a family defines its commands with. */
export interface EffectCommands<R, EL extends Tagged, Table> {
  /** A command that is one use case. Call it with the argument type, then the definition. */
  readonly staged: <A = NoArguments>() => <
    Input,
    Result,
    EP extends Tagged = never,
    EU extends Tagged = never,
    EA extends Tagged = never,
  >(
    def: StagedDefinition<A, Input, Result, EP, EU, EA, R, EL, Table>,
  ) => CommandModule;
  /** A command that interleaves prompts, output and several use cases. */
  readonly flow: <A = NoArguments>() => <Result, E extends Tagged = never>(
    def: FlowDefinition<A, Result, E, R, EL, Table>,
  ) => CommandModule;
  /** A staged command with no parser attached, for the Effect root to run under any parser. */
  readonly native: <A = NoArguments>() => <
    Input,
    Result,
    EP extends Tagged = never,
    EU extends Tagged = never,
    EA extends Tagged = never,
  >(
    def: StagedDefinition<A, Input, Result, EP, EU, EA, R, EL, Table>,
  ) => NativeCommand<A>;
  /** A flow with no parser attached, for the Effect root to run under any parser. */
  readonly nativeFlow: <A = NoArguments>() => <
    Result,
    E extends Tagged = never,
  >(
    def: FlowDefinition<A, Result, E, R, EL, Table>,
  ) => NativeCommand<A>;
}

/** A failure already worded by its family's table, as the error `reportError` prints. */
export class WordedFailure extends Data.TaggedError("WordedFailure")<{
  readonly error: Error;
}> {}

/** A command the Effect root runs: what it is called, and its effect once the flags are parsed. */
export interface NativeCommand<A> {
  readonly command: string;
  readonly aliases?: readonly string[];
  readonly describe: string;
  readonly examples?: ReadonlyArray<readonly [string, string]>;
  readonly epilogue?: string;
  /** Exits with the code returned; every failure arrives worded, an interrupt stays an interrupt. */
  readonly run: (args: A & GlobalArgs) => Effect.Effect<0 | 1, WordedFailure>;
}

/**
 * How a failure reads in a table that has an entry for it. For a command
 * that reports a failure as part of its result and goes on.
 */
export const messageOf = <E extends Tagged>(
  table: ErrorTable<E>,
  failure: E,
): string => presentationOf(table, failure).message;

/**
 * What a failure looks like in a table that has an entry for it. For a
 * command that presents one failure inside another: the same sentence,
 * status and detail, with something of its own added.
 */
export const presentedBy = <E extends Tagged>(
  table: ErrorTable<E>,
  failure: E,
): ErrorPresentation => presentationOf(table, failure);

const presentationOf = (
  table: AnyTable,
  failure: Tagged,
): ErrorPresentation => {
  const entry = table[failure._tag];
  if (entry === undefined) {
    // Unreachable while the tables typecheck; a hole is a bug, and reads as one.
    throw new Error(`No error table entry for ${failure._tag}`);
  }
  return typeof entry === "function"
    ? (entry as (error: Tagged) => ErrorPresentation)(failure)
    : entry;
};

/** The error `defineCommand` already knows how to print, for one presentation. */
export const toThrown = (presentation: ErrorPresentation): Error => {
  if (presentation.unexpected) return new Error(presentation.message);
  if (presentation.status === undefined) {
    return new UserError(presentation.message, presentation.hint);
  }
  const error = new ApiError(
    presentation.message,
    presentation.status,
    presentation.field,
    presentation.validationErrors?.map((entry) => ({ ...entry })),
  );
  if (presentation.hint !== undefined) error.hint = presentation.hint;
  return error;
};

/**
 * A document with the first letter of every key in capitals, at every
 * depth. It is what `JSON.stringify` would print that is rewritten, not the
 * value handed in: a `Date` is its instant and an `Option` its JSON form
 * before any key is looked at, as they would be printed without this.
 * Values are untouched, a word that names a kind included. A document
 * must therefore not use data as a key: a variable's name would be
 * rewritten.
 */
export const pascalKeys = (value: unknown): unknown => {
  const printed = JSON.stringify(value);
  // Nothing `JSON.stringify` prints (`undefined`, a function): left as it is, for the caller to print the same nothing.
  return printed === undefined ? value : capitalised(JSON.parse(printed));
};

const capitalised = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(capitalised);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, held]) => [
      `${key.charAt(0).toUpperCase()}${key.slice(1)}`,
      capitalised(held),
    ]),
  );
};

/** What a family's `documentKeys` does to a document. */
type Keys = (document: unknown) => unknown;

/** One entry per style a family may ask for: a style added to the option and not here does not compile. */
const KEYS: Readonly<
  Record<
    NonNullable<EffectFamily<never, never, AnyTable>["documentKeys"]>,
    Keys
  >
> = { pascal: pascalKeys };

const UNEXPECTED = "An unexpected error occurred.";

/**
 * A defect as the error `defineCommand` prints.
 *
 * Under `--output json` the error's message is the document, printed on
 * stdout whether or not anyone asked for detail. So there it is
 * `describeKnownCause`, which holds no body and no message, when the defect
 * is a cause the kit knows the structure of, and the fixed sentence with
 * the error's name otherwise.
 *
 * In text mode `defineCommand` prints the fixed sentence itself and shows
 * the error only under `--verbose`: there the message is the kit's
 * best-effort description and the stack is the frames alone.
 */
const toDefect = (cause: Cause.Cause<unknown>, json: boolean): Error => {
  const defect = Option.getOrElse(Cause.dieOption(cause), () => cause);
  if (json) {
    // An error's name is whatever its class or its author set: shown only when it reads as a class name.
    const name =
      defect instanceof Error && /^[A-Za-z][A-Za-z0-9]{0,40}$/.test(defect.name)
        ? ` (${defect.name})`
        : "";
    return new Error(
      describeKnownCause(defect) ?? UNEXPECTED.replace(".", `${name}.`),
    );
  }
  const description = describeCauseWithStack(defect);
  const [message = "", ...frames] = description.split("\n");
  const error = new Error(message);
  error.stack = [`Error: ${message}`, ...frames].join("\n");
  return error;
};

const INTERRUPTED = 130;

/**
 * Run one command's effect to its end. A failure is thrown as the error
 * `defineCommand` prints; a defect is thrown as an unexpected error; an
 * interrupt exits 130 here and never reaches `defineCommand`.
 */
const run = async <E extends Tagged, R>(
  effect: Effect.Effect<0 | 1, E, R | Scope.Scope>,
  layer: Layer.Layer<R, Tagged>,
  table: AnyTable,
  mode: { readonly verbose: boolean; readonly json: boolean },
): Promise<void> => {
  const interrupt = new AbortController();
  const onSigint = () => {
    // A second Ctrl-C does not wait for the finalizers of the first.
    if (interrupt.signal.aborted) process.exit(INTERRUPTED);
    interrupt.abort();
  };
  process.on("SIGINT", onSigint);
  const exit = await Effect.runPromiseExit(
    // One scope for the whole command: what it acquires is released before the process exits, on Ctrl-C too.
    Effect.provide(Effect.scoped(effect), layer),
    { signal: interrupt.signal },
  ).finally(() => process.off("SIGINT", onSigint));

  if (Exit.isSuccess(exit)) {
    // Set, not exited: the output just printed stays the only output, and the process ends as it would on 0.
    if (exit.value === 1) process.exitCode = 1;
    return;
  }
  if (interrupt.signal.aborted || Cause.isInterruptedOnly(exit.cause)) {
    process.exit(INTERRUPTED);
  }
  const failure = Cause.failureOption(exit.cause);
  if (Option.isSome(failure)) {
    const presentation = presentationOf(table, failure.value);
    if (presentation.detail !== undefined) {
      logger.debug(presentation.detail, mode.verbose);
    }
    throw toThrown(presentation);
  }
  // Under JSON with `--verbose`, the best-effort description goes to stderr as a debug line, never into the document.
  if (mode.json) {
    logger.debug(
      describeCause(
        Option.getOrElse(Cause.dieOption(exit.cause), () => exit.cause),
      ),
      mode.verbose,
    );
  }
  throw toDefect(exit.cause, mode.json);
};

/** Provide a command's layer and scope, and word whatever fails, for a caller that owns the runtime. */
const worded = <E extends Tagged, R>(
  effect: Effect.Effect<0 | 1, E, R | Scope.Scope>,
  layer: Layer.Layer<R, Tagged>,
  table: AnyTable,
  mode: { readonly verbose: boolean; readonly json: boolean },
): Effect.Effect<0 | 1, WordedFailure> =>
  Effect.provide(Effect.scoped(effect), layer).pipe(
    Effect.catchAllCause((cause) => {
      if (Cause.isInterruptedOnly(cause)) return Effect.failCause(cause);
      const failure = Cause.failureOption(cause);
      if (Option.isSome(failure)) {
        const presentation = presentationOf(table, failure.value);
        if (presentation.detail !== undefined) {
          logger.debug(presentation.detail, mode.verbose);
        }
        return Effect.fail(
          new WordedFailure({ error: toThrown(presentation) }),
        );
      }
      return Effect.fail(
        new WordedFailure({ error: toDefect(cause, mode.json) }),
      );
    }),
  ) as Effect.Effect<0 | 1, WordedFailure>;

const print = <Result>(
  def: Presented<Result>,
  result: Result,
  keys: Keys,
): Effect.Effect<void, never, Output> =>
  Effect.flatMap(Output, (output) => {
    const document = keys(def.json(result));
    return output.log(
      def.jsonStyle === "compact"
        ? JSON.stringify(document)
        : JSON.stringify(document, null, 2),
    );
  });

/**
 * The bridge from a yargs command to an Effect program, for one command
 * family. It is built on `defineCommand`, unchanged, so help, flag
 * grouping and the way an error is printed are the CLI's, under
 * `--output json` too. One thing a family may set apart is `documentKeys`:
 * its documents are then printed with the keys the family asks for.
 *
 * A command's effects run in one scope, closed when the command ends, so
 * a stage may acquire what a later stage uses.
 *
 * `staged` and `flow` take the argument type first and the definition
 * second (`family.staged<Args>()({...})`), so the argument type is written
 * and everything else is inferred.
 */
export const effectCommands = <
  R,
  EL extends Tagged,
  const Table extends AnyTable,
>(
  family: EffectFamily<R, EL, Table> & NamedEntries<Table>,
): EffectCommands<R, EL, Table> => {
  const written: Keys =
    family.documentKeys === undefined
      ? (document) => document
      : KEYS[family.documentKeys];
  return {
    staged:
      <A = NoArguments>() =>
      <
        Input,
        Result,
        EP extends Tagged = never,
        EU extends Tagged = never,
        EA extends Tagged = never,
      >(
        def: StagedDefinition<A, Input, Result, EP, EU, EA, R, EL, Table>,
      ): CommandModule =>
        defineCommand<A>({
          command: def.command,
          aliases: def.aliases,
          describe: def.describe,
          hidden: def.hidden,
          examples: def.examples,
          epilogue: def.epilogue,
          builder: def.builder,
          handler: (args) =>
            run(
              Effect.gen(function* () {
                const prepared = yield* def.prepare(args);
                if (isDeclined(prepared)) {
                  const output = yield* Output;
                  yield* output.log("Cancelled.");
                  return 0;
                }
                const result = yield* def.program(prepared);
                if (args.output === "json") {
                  yield* print(def, result, written);
                } else {
                  yield* def.render(result, args);
                  if (def.after) yield* def.after(result, prepared, args);
                }
                return def.exitCode?.(result) ?? 0;
              }),
              family.layer(args),
              { ...family.errors, ...def.errors },
              { verbose: args.verbose, json: args.output === "json" },
            ),
        }),

    flow:
      <A = NoArguments>() =>
      <Result, E extends Tagged = never>(
        def: FlowDefinition<A, Result, E, R, EL, Table>,
      ): CommandModule =>
        defineCommand<A>({
          command: def.command,
          aliases: def.aliases,
          describe: def.describe,
          hidden: def.hidden,
          examples: def.examples,
          epilogue: def.epilogue,
          builder: def.builder,
          handler: (args) =>
            run(
              Effect.gen(function* () {
                const result = yield* def.run(args);
                if (args.output === "json") yield* print(def, result, written);
                return def.exitCode?.(result) ?? 0;
              }),
              family.layer(args),
              { ...family.errors, ...def.errors },
              { verbose: args.verbose, json: args.output === "json" },
            ),
        }),

    native:
      <A = NoArguments>() =>
      <
        Input,
        Result,
        EP extends Tagged = never,
        EU extends Tagged = never,
        EA extends Tagged = never,
      >(
        def: StagedDefinition<A, Input, Result, EP, EU, EA, R, EL, Table>,
      ): NativeCommand<A> => ({
        command: def.command,
        aliases: def.aliases,
        describe: def.describe,
        examples: def.examples,
        epilogue: def.epilogue,
        run: (args) =>
          worded(
            Effect.gen(function* () {
              const prepared = yield* def.prepare(args);
              if (isDeclined(prepared)) {
                const output = yield* Output;
                yield* output.log("Cancelled.");
                return 0 as const;
              }
              const result = yield* def.program(prepared);
              if (args.output === "json") {
                yield* print(def, result, written);
              } else {
                yield* def.render(result, args);
                if (def.after) yield* def.after(result, prepared, args);
              }
              return def.exitCode?.(result) ?? 0;
            }),
            family.layer(args),
            { ...family.errors, ...def.errors },
            { verbose: args.verbose, json: args.output === "json" },
          ),
      }),

    nativeFlow:
      <A = NoArguments>() =>
      <Result, E extends Tagged = never>(
        def: FlowDefinition<A, Result, E, R, EL, Table>,
      ): NativeCommand<A> => ({
        command: def.command,
        aliases: def.aliases,
        describe: def.describe,
        examples: def.examples,
        epilogue: def.epilogue,
        run: (args) =>
          worded(
            Effect.gen(function* () {
              const result = yield* def.run(args);
              if (args.output === "json") yield* print(def, result, written);
              return def.exitCode?.(result) ?? 0;
            }),
            family.layer(args),
            { ...family.errors, ...def.errors },
            { verbose: args.verbose, json: args.output === "json" },
          ),
      }),
  };
};

/**
 * A native command, mounted on yargs as well while its family is bridged,
 * so the family's help lists it and an old entry can still run it.
 */
export const toYargs = <A>(
  native: NativeCommand<A>,
  builder?: CommandShape<A>["builder"],
): CommandModule =>
  defineCommand<A>({
    command: native.command,
    aliases: native.aliases,
    describe: native.describe,
    examples: native.examples,
    epilogue: native.epilogue,
    builder,
    handler: async (args) => {
      const interrupt = new AbortController();
      const onSigint = () => {
        if (interrupt.signal.aborted) process.exit(INTERRUPTED);
        interrupt.abort();
      };
      process.on("SIGINT", onSigint);
      const exit = await Effect.runPromiseExit(native.run(args), {
        signal: interrupt.signal,
      }).finally(() => process.off("SIGINT", onSigint));
      if (Exit.isSuccess(exit)) {
        if (exit.value === 1) process.exitCode = 1;
        return;
      }
      const failure = Cause.failureOption(exit.cause);
      if (Option.isSome(failure)) throw failure.value.error;
      process.exit(INTERRUPTED);
    },
  });
