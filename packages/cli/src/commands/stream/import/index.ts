import type { NativeLeaf } from "@/root/native.ts";
import { streamImportListLeaf } from "./list.ts";
import { IMPORT_RUN_FLAGS, streamImportRunLeaf } from "./run.ts";
import { streamImportStatusLeaf } from "./status.ts";

const SUBCOMMANDS: Readonly<Record<string, NativeLeaf>> = {
  list: streamImportListLeaf,
  status: streamImportStatusLeaf,
};

/** Flags that take the next word as their value: the root's own, then the run's. */
const VALUED = new Set([
  "profile",
  "p",
  "output",
  "o",
  "api-key",
  ...Object.values(IMPORT_RUN_FLAGS)
    .filter((spec) => spec.type !== "boolean")
    .flatMap((spec) => spec.names),
]);

/** Where the first word that is neither a flag nor a flag's value sits, or -1. */
export const subcommandIndex = (args: ReadonlyArray<string>): number => {
  for (let index = 0; index < args.length; index++) {
    const word = args[index] ?? "";
    if (word === "--") return -1;
    if (word.startsWith("-") && word !== "-") {
      const name = word.replace(/^--?/, "");
      if (!name.includes("=") && VALUED.has(name)) index++;
      continue;
    }
    return index;
  }
  return -1;
};

/** The subcommand a command line names after `import`, if any. */
const named = (
  args: ReadonlyArray<string>,
): { leaf: NativeLeaf; rest: ReadonlyArray<string> } | undefined => {
  const at = subcommandIndex(args);
  const leaf = at === -1 ? undefined : SUBCOMMANDS[args[at] ?? ""];
  return leaf
    ? { leaf, rest: [...args.slice(0, at), ...args.slice(at + 1)] }
    : undefined;
};

// Help gets no arguments, so it reads the process's own to tell `import status --help` from `import --help`.
const helpSubcommand = () => {
  const argv = process.argv.slice(2);
  const at = argv.indexOf("import");
  return at === -1 ? undefined : named(argv.slice(at + 1));
};

/**
 * `bunny stream import`: one leaf, so a flag's value after `import` is never
 * taken for a subcommand. It runs the import, or `list` / `status` when the
 * first plain word names one.
 */
export const streamImportLeaf: NativeLeaf = {
  ...streamImportRunLeaf,
  describe:
    "Import videos into a Stream library from Vimeo, S3, Wistia, Mux, Cloudflare Stream, JW Player, or Brightcove.",
  help: (path) => {
    const sub = helpSubcommand();
    if (sub) return sub.leaf.help(`${path} import`);
    return {
      ...streamImportRunLeaf.help(path),
      commands: Object.entries(SUBCOMMANDS).map(
        ([name, leaf]) => [name, leaf.describe] as const,
      ),
    };
  },
  run: (path, args, globals) => {
    const sub = named(args);
    return sub
      ? sub.leaf.run(`${path} import`, sub.rest, globals)
      : streamImportRunLeaf.run(path, args, globals);
  },
};
