/** How a flag or positional is shown in help: the facts yargs printed, held without yargs. */
export interface Help {
  /** The long name, then its short alias if any. */
  readonly names: ReadonlyArray<string>;
  readonly describe: string;
  readonly type: "string" | "number" | "boolean";
  readonly choices?: ReadonlyArray<string>;
  readonly default?: string | number | boolean;
  readonly required?: true;
  /** A flag given more than once, or the last positional taking every word left, is a list. */
  readonly array?: true;
  /** Parsed but left out of help. */
  readonly hidden?: true;
  /** A list flag whose values keep their commas instead of splitting on them. */
  readonly whole?: true;
  /** A text flag that may be given bare: the value it takes then. */
  readonly bare?: string;
}

/** A flag or positional of one command, as plain data: every parser and the help are derived from it. */
export interface Spec<V> extends Help {
  readonly kind: "flag" | "positional";
  /** Never set: carries the parsed value's type, absent being `undefined` as on yargs. */
  readonly value?: V;
}

/** A command's own flags and positionals, keyed by the name its handler reads. */
export interface Specs {
  readonly positionals: Readonly<Record<string, Spec<unknown>>>;
  readonly flags: Readonly<Record<string, Spec<unknown>>>;
}

export type Values<T> = {
  readonly [K in keyof T]: T[K] extends Spec<infer V> ? V : never;
};

const names = (name: string, alias?: string) =>
  alias === undefined ? [name] : [name, alias];

interface FlagOptions {
  readonly alias?: string;
}

export const flag = {
  string: (
    name: string,
    describe: string,
    options: FlagOptions = {},
  ): Spec<string | undefined> => ({
    kind: "flag",
    names: names(name, options.alias),
    describe,
    type: "string",
  }),
  number: (
    name: string,
    describe: string,
    options: FlagOptions = {},
  ): Spec<number | undefined> => ({
    kind: "flag",
    names: names(name, options.alias),
    describe,
    type: "number",
  }),
  /** `--name` and `--no-name`; absent stays `undefined`, so a command can tell "not asked" from "no". */
  boolean: (
    name: string,
    describe: string,
    options: FlagOptions = {},
  ): Spec<boolean | undefined> => ({
    kind: "flag",
    names: names(name, options.alias),
    describe,
    type: "boolean",
  }),
};

export const list = {
  /** `--name a --name b` or `--name a,b`. */
  flag: (
    name: string,
    describe: string,
    options: FlagOptions = {},
  ): Spec<ReadonlyArray<string> | undefined> => ({
    kind: "flag",
    names: names(name, options.alias),
    describe,
    type: "string",
    array: true,
  }),
  /** Every positional word left; only the last positional may be one. */
  positional: (
    name: string,
    describe: string,
  ): Spec<ReadonlyArray<string> | undefined> => ({
    kind: "positional",
    names: [name],
    describe,
    type: "string",
    array: true,
  }),
};

export const positional = {
  number: (name: string, describe: string): Spec<number | undefined> => ({
    kind: "positional",
    names: [name],
    describe,
    type: "number",
  }),
  string: (name: string, describe: string): Spec<string | undefined> => ({
    kind: "positional",
    names: [name],
    describe,
    type: "string",
  }),
};
