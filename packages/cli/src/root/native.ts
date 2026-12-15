import { Effect } from "effect";
import type { HelpDoc } from "@/core/cli-spec/help.ts";
import { parseArgs } from "@/core/cli-spec/parse.ts";
import type { Specs, Values } from "@/core/cli-spec/spec.ts";
import type { WordedFailure } from "@/core/effect/define-effect-command.ts";
import type { GlobalArgs } from "@/core/types.ts";
import { CommandLineRejected, UnknownFlags } from "./failures.ts";
import { GLOBAL_HELP } from "./global-flags.ts";

/** A runnable command: its help and its run, both derived from one spec. */
export interface NativeLeaf {
  /** As help shows it, positionals included: `stats [id]`. */
  readonly command: string;
  readonly describe: string;
  readonly aliases?: ReadonlyArray<string>;
  /** Runnable, but left out of its group's help. */
  readonly hidden?: true;
  /** Its help; `path` is every word before the leaf (`dns zone`). */
  readonly help: (path: string) => HelpDoc;
  /** Parse `args`, the words after the leaf's own name, and run it; the root has read the globals. */
  readonly run: (
    path: string,
    args: ReadonlyArray<string>,
    globals: GlobalArgs,
  ) => Effect.Effect<void, WordedFailure | CommandLineRejected | UnknownFlags>;
}

export interface LeafSpec<P, F> {
  /** Positionals included: `stats [id]`. */
  readonly command: string;
  readonly describe: string;
  readonly aliases?: ReadonlyArray<string>;
  readonly hidden?: true;
  readonly examples?: ReadonlyArray<readonly [string, string]>;
  readonly epilogue?: string;
  readonly positionals: P;
  readonly flags: F;
}

/** A leaf from its spec and a handler: one definition gives its parser, its help and the flags it accepts. */
export const nativeLeaf = <
  const P extends Specs["positionals"],
  const F extends Specs["flags"],
>(
  spec: LeafSpec<P, F>,
  handler: (
    values: Values<P> & Values<F> & { readonly "--"?: ReadonlyArray<string> },
    globals: GlobalArgs,
  ) => Effect.Effect<unknown, WordedFailure>,
): NativeLeaf => {
  const name = spec.command.split(" ")[0] ?? spec.command;
  const visible = <T extends { hidden?: true }>(rows: ReadonlyArray<T>) =>
    rows.filter((row) => !row.hidden);
  return {
    command: spec.command,
    describe: spec.describe,
    ...(spec.aliases ? { aliases: spec.aliases } : {}),
    ...(spec.hidden ? { hidden: true as const } : {}),
    help: (path) => ({
      usage: ["bunny", path, spec.command].filter(Boolean).join(" "),
      describe: spec.describe,
      groups: [
        {
          title: "Positionals:",
          positional: true,
          rows: visible(Object.values(spec.positionals)),
        },
        { title: "Options:", rows: visible(Object.values(spec.flags)) },
        { title: "Global Options:", rows: GLOBAL_HELP },
      ],
      examples: spec.examples,
      epilogue: spec.epilogue,
    }),
    run: (path, args, globals) =>
      Effect.suspend(
        (): Effect.Effect<
          void,
          WordedFailure | CommandLineRejected | UnknownFlags
        > => {
          const command = [path, name].filter(Boolean).join(" ");
          const parsed = parseArgs(args, spec);
          if (!parsed.ok) {
            return parsed.kind === "unknown"
              ? Effect.fail(
                  new UnknownFlags({
                    command,
                    flags: parsed.flags,
                    known: [
                      ...parsed.known,
                      ...GLOBAL_HELP.map((help) => help.names[0] ?? ""),
                    ],
                  }),
                )
              : Effect.fail(
                  new CommandLineRejected({ command, message: parsed.message }),
                );
          }
          return Effect.flatMap(
            handler(parsed.values as never, globals),
            (code) =>
              Effect.sync(() => {
                if (code === 1) process.exitCode = 1;
              }),
          );
        },
      ),
  };
};

/** A family's Effect command (`native` or `nativeFlow`) as a leaf, with the flags and positionals it reads. */
export const toLeaf = <A>(
  command: {
    readonly command: string;
    readonly describe: string;
    readonly aliases?: ReadonlyArray<string>;
    readonly examples?: ReadonlyArray<readonly [string, string]>;
    readonly epilogue?: string;
    readonly run: (args: A & GlobalArgs) => Effect.Effect<0 | 1, WordedFailure>;
  },
  specs: Partial<Specs> & { readonly hidden?: true } = {},
): NativeLeaf =>
  nativeLeaf(
    {
      command: command.command,
      describe: command.describe,
      ...(command.aliases ? { aliases: command.aliases } : {}),
      ...(command.examples ? { examples: command.examples } : {}),
      ...(command.epilogue ? { epilogue: command.epilogue } : {}),
      ...(specs.hidden ? { hidden: true as const } : {}),
      positionals: specs.positionals ?? {},
      flags: specs.flags ?? {},
    },
    (values, globals) =>
      command.run({ ...globals, ...values } as unknown as A & GlobalArgs),
  );
