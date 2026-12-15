import { stripVTControlCharacters } from "node:util";
import { Args, Command, HelpDoc, Options, ValidationError } from "@effect/cli";
import { FileSystem, Path, Terminal } from "@effect/platform";
import { Console, Effect, Layer, Option } from "effect";
import type { HelpDoc as CommandHelp } from "@/core/cli-spec/help.ts";
import type { Spec, Specs, Values } from "@/core/cli-spec/spec.ts";
import type { WordedFailure } from "@/core/effect/define-effect-command.ts";
import type { GlobalArgs } from "@/core/types.ts";
import { VERSION } from "@/core/version.ts";
import { CommandLineRejected } from "./failures.ts";
import { GLOBAL_HELP } from "./global-flags.ts";
import type { LeafFlags } from "./leaf-flags.ts";

/** Loaded by the root only for a native leaf, so yargs-only runs never import `@effect/cli`. */

/** A subcommand the Effect root parses with `@effect/cli` and runs in its own runtime, instead of yargs. */
export interface NativeLeaf extends LeafFlags {
  /** Its help, as `bunny <family> <leaf> --help` prints it; `family` is every word before the leaf (`dns zone`). */
  readonly help: (family: string) => CommandHelp;
  /** Parse the leaf's flags from `rest` and run it; the globals are read by the root and never parsed twice. */
  readonly run: (
    family: string,
    /** The word the leaf was called by, an alias included. */
    called: string,
    rest: ReadonlyArray<string>,
    globals: GlobalArgs,
  ) => Effect.Effect<void, WordedFailure | CommandLineRejected>;
}

/** Prompts go through `core/ui.ts`, so `@effect/cli`'s own terminal only needs to measure and print. */
const terminal = Terminal.Terminal.of({
  columns: Effect.sync(() => process.stdout.columns ?? 80),
  rows: Effect.sync(() => process.stdout.rows ?? 24),
  isTTY: Effect.sync(() => Boolean(process.stdout.isTTY)),
  readInput: Effect.dieMessage("@effect/cli prompts are not used by bunny"),
  readLine: Effect.dieMessage("@effect/cli prompts are not used by bunny"),
  display: (text) => Effect.sync(() => void process.stdout.write(text)),
});

const cliEnvironment = Layer.mergeAll(
  Layer.succeed(Terminal.Terminal, terminal),
  Path.layer,
  FileSystem.layerNoop({}),
);

// `@effect/cli` prints a rejected command line itself; the root words it instead, so its console says nothing.
const silentConsole = new Proxy({} as Console.Console, {
  get: (_, key) => {
    if (key === Console.TypeId) return Console.TypeId;
    if (key === "unsafe") return new Proxy({}, { get: () => () => {} });
    return key === "clear" || key === "groupEnd"
      ? Effect.void
      : () => Effect.void;
  },
});

interface LeafSpec<P, F> {
  /** As yargs wrote it, positionals included: `stats [id]`. */
  readonly command: string;
  readonly describe: string;
  readonly examples?: ReadonlyArray<readonly [string, string]>;
  readonly epilogue?: string;
  readonly positionals: P;
  readonly flags: F;
}

const optional = <V>(options: Options.Options<V>) =>
  Options.map(Options.optional(options), Option.getOrUndefined);

/** A number as yargs read one, refused with the wording `defineCommand` used. */
const asNumber = (text: string, label: string) => {
  const value = Number(text);
  return text.trim() !== "" && Number.isFinite(value)
    ? Effect.succeed(value)
    : Effect.fail(HelpDoc.p(`Invalid value for ${label}: expected a number.`));
};

/** The `@effect/cli` parser for one flag. */
const toOptions = (spec: Spec<unknown>): Options.Options<unknown> => {
  const [name = "", alias] = spec.names;
  const aliased = <V>(options: Options.Options<V>) =>
    alias === undefined ? options : Options.withAlias(options, alias);
  switch (spec.type) {
    case "string":
      return optional(aliased(Options.text(name)));
    case "number":
      return optional(
        Options.mapEffect(aliased(Options.text(name)), (text) =>
          Effect.mapError(
            asNumber(text, `--${name}`),
            ValidationError.invalidValue,
          ),
        ),
      );
    case "boolean":
      // `Options.boolean` reads absent as false, so the switch and its negation are read apart.
      return Options.map(
        Options.all([
          aliased(Options.boolean(name)),
          Options.boolean(`no-${name}`),
        ]),
        ([on, off]) => (on ? true : off ? false : undefined),
      );
  }
};

/** The `@effect/cli` parser for one positional; booleans are never positional. */
const toArgs = (spec: Spec<unknown>): Args.Args<unknown> => {
  const name = spec.names[0] ?? "";
  return spec.type === "number"
    ? Args.map(
        Args.optional(
          Args.mapEffect(Args.text({ name }), (text) => asNumber(text, name)),
        ),
        Option.getOrUndefined,
      )
    : Args.map(Args.optional(Args.text({ name })), Option.getOrUndefined);
};

/** A leaf from its spec: one definition gives its parser, its help and the flags it accepts. */
export const nativeLeaf = <
  const P extends Specs["positionals"],
  const F extends Specs["flags"],
>(
  spec: LeafSpec<P, F>,
  handler: (
    values: Values<P> & Values<F>,
    globals: GlobalArgs,
  ) => Effect.Effect<0 | 1, WordedFailure>,
): NativeLeaf => {
  const name = spec.command.split(" ")[0] ?? spec.command;
  const flagHelp = Object.values(spec.flags);
  const config = {
    ...Object.fromEntries(
      Object.entries(spec.positionals).map(([key, entry]) => [
        key,
        toArgs(entry),
      ]),
    ),
    ...Object.fromEntries(
      Object.entries(spec.flags).map(([key, entry]) => [key, toOptions(entry)]),
    ),
  };
  return {
    help: (family) => ({
      usage: `bunny ${family} ${spec.command}`,
      describe: spec.describe,
      groups: [
        {
          title: "Positionals:",
          positional: true,
          rows: Object.values(spec.positionals),
        },
        { title: "Options:", rows: flagHelp },
        { title: "Global Options:", rows: GLOBAL_HELP },
      ],
      examples: spec.examples,
      epilogue: spec.epilogue,
    }),
    flags: flagHelp.flatMap((help) => [
      ...help.names,
      ...(help.type === "boolean" ? [`no-${help.names[0]}`] : []),
    ]),
    run: (family, called, rest, globals) => {
      const command = Command.make(name, config, (values) =>
        Effect.flatMap(
          handler(values as Values<P> & Values<F>, globals),
          (code) =>
            Effect.sync(() => {
              if (code === 1) process.exitCode = 1;
            }),
        ),
      );
      const cli = Command.run(
        Command.make(family.split(" ")[0] ?? family).pipe(
          Command.withSubcommands([command]),
        ),
        { name: "bunny", version: VERSION },
      );
      // `@effect/cli` names the root command itself and has no aliases: drop the words before the leaf, call it by its name.
      const args = [...rest];
      for (const word of family.split(" ")) {
        const at = args.indexOf(word);
        if (at !== -1) args.splice(at, 1);
      }
      const leafAt = args.indexOf(called);
      if (leafAt !== -1) args[leafAt] = name;
      return cli(["bun", "bunny", ...args]).pipe(
        Effect.withConsole(silentConsole),
        Effect.provide(cliEnvironment),
        Effect.catchIf(
          (error) => error._tag !== "WordedFailure",
          (rejected) =>
            Effect.fail(
              new CommandLineRejected({
                command: `${family} ${called}`,
                message: stripVTControlCharacters(
                  HelpDoc.toAnsiText(
                    (rejected as { error: HelpDoc.HelpDoc }).error,
                  ),
                ).trim(),
              }),
            ),
        ),
      );
    },
  };
};
