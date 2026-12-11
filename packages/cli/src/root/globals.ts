import type { GlobalArgs, OutputFormat } from "@/core/types.ts";

/** What the root reads from a command line before any family is loaded. */
export interface Invocation {
  readonly globals: GlobalArgs;
  /** The words that are not flags, in order: the family, then its subcommands. */
  readonly positionals: ReadonlyArray<string>;
  /** The command line without the global flags, for a parser that does not know them. */
  readonly rest: ReadonlyArray<string>;
  readonly help: boolean;
  readonly version: boolean;
}

const VALUED: Readonly<Record<string, "profile" | "output" | "apiKey">> = {
  "--profile": "profile",
  "-p": "profile",
  "--output": "output",
  "-o": "output",
  "--api-key": "apiKey",
};

/** Read the global flags wherever they stand, as yargs does with `global: true`; the output format is checked by whoever uses it. */
export const readInvocation = (argv: ReadonlyArray<string>): Invocation => {
  const values: { profile: string; output: string; apiKey?: string } = {
    profile: "default",
    output: "text",
  };
  const positionals: string[] = [];
  const rest: string[] = [];
  let verbose = false;
  let help = false;
  let version = false;
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] ?? "";
    if (token === "--") {
      rest.push(...argv.slice(i));
      break;
    }
    const [flag = token, inline] = token.startsWith("--")
      ? (token.split(/=(.*)/s) as [string, string | undefined])
      : [token, undefined];
    const key = VALUED[flag];
    if (key) {
      const value = inline ?? argv[++i];
      if (value !== undefined) values[key] = value;
      continue;
    }
    if (token === "--verbose" || (token === "-v" && argv.length > 1)) {
      verbose = true;
      continue;
    }
    if (token === "--help" || token === "-h") help = true;
    if (
      token === "--version" ||
      token === "-V" ||
      (token === "-v" && argv.length === 1)
    ) {
      version = true;
    }
    if (!token.startsWith("-")) positionals.push(token);
    rest.push(token);
  }
  return {
    globals: { ...values, output: values.output as OutputFormat, verbose },
    positionals,
    rest,
    help,
    version,
  };
};
