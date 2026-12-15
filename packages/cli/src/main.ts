import { Cause, Effect, Exit, Option } from "effect";
import { renderHelp } from "@/core/cli-spec/help.ts";
import { reportError } from "@/core/define-command.ts";
import {
  presentedBy,
  toThrown,
  WordedFailure,
} from "@/core/effect/define-effect-command.ts";
import { liveOutput } from "@/core/effect/live.ts";
import { Output } from "@/core/effect/output.ts";
import { suggest } from "@/core/suggest.ts";
import { getLatestVersion } from "@/core/update-check.ts";
import { VERSION } from "@/core/version.ts";
import {
  BridgedDefect,
  CommandLineRejected,
  type RootFailure,
  rootErrors,
} from "@/root/failures.ts";
import { type Family, families, familyName } from "@/root/families.ts";
import { GLOBAL_HELP } from "@/root/global-flags.ts";
import { type Invocation, readInvocation } from "@/root/globals.ts";
import { landing } from "@/root/landing.ts";
import type { NativeLeaf } from "@/root/native.ts";
import { child, type Group, isGroup, listing } from "@/root/tree.ts";

const OUTPUT_FORMATS = new Set(["text", "json", "table", "csv", "markdown"]);
const INTERRUPTED = 130;

const version = Effect.gen(function* () {
  const output = yield* Output;
  yield* output.log(`${VERSION} ${process.platform}-${process.arch}`);
  const latest = yield* Effect.promise(() => getLatestVersion());
  if (latest && latest !== VERSION) {
    yield* output.log(
      `\nUpdate available: ${VERSION} → ${latest}\nRun: npm install -g @bunny.net/cli`,
    );
  }
});

/** The leaf the root runs itself in a family still on yargs, when the command line names one. */
const bridgedLeaf = (family: Family, invocation: Invocation) => {
  const words = invocation.positionals.slice(1);
  // The longest path the family runs natively that the command line starts with: `zone check-availability` before `zone`.
  const match = Object.keys(family.native ?? {})
    .map((key) => key.split(" "))
    .filter((path) => path.every((word, index) => words[index] === word))
    .sort((a, b) => b.length - a.length)[0];
  const load = match && family.native?.[match.join(" ")];
  return match && load
    ? { path: [familyName(family), ...match.slice(0, -1)], words: match, load }
    : undefined;
};

/** Walk a family's tree along the command line: a leaf to run, or the group to explain. */
const walk = async (
  root: Group | NativeLeaf,
  name: string,
  rest: ReadonlyArray<string>,
) => {
  const path = [name];
  const used = new Set([rest.indexOf(name)]);
  let node: Group | NativeLeaf = root;
  for (
    let index = rest.indexOf(name) + 1;
    index < rest.length && "commands" in node;
    index++
  ) {
    const word = rest[index] ?? "";
    if (word === "--") break;
    if (word.startsWith("-")) continue;
    const found = await child(node, word);
    if (!found) return { kind: "unknown" as const, group: node, path, word };
    used.add(index);
    const [key, entry] = found;
    if (isGroup(entry)) {
      path.push(key);
      node = entry;
    } else {
      node = await entry();
    }
  }
  const args = rest.filter((_, index) => !used.has(index));
  if ("commands" in node) {
    return node.default
      ? { kind: "leaf" as const, leaf: await node.default(), path, args }
      : { kind: "group" as const, group: node, path };
  }
  return {
    kind: "leaf" as const,
    leaf: node,
    path: node === root ? [] : path,
    args,
  };
};

const groupHelp = (node: Group, path: ReadonlyArray<string>) =>
  Effect.promise(async () =>
    renderHelp({
      usage: `bunny ${path.join(" ")}`,
      describe: node.describe,
      commands: await listing(node),
      groups: [{ title: "Global Options:", rows: GLOBAL_HELP }],
      examples: node.examples,
      epilogue: node.epilogue,
    }),
  );

/** One run of the CLI: the root walks to a leaf and runs it; a family still on yargs goes to the router. */
const program = (argv: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const invocation = readInvocation(argv);
    if (invocation.version) return yield* version;
    if (invocation.rest.length === 0) {
      return yield* landing(families, process.stdout.columns ?? 0);
    }
    const output = yield* Output;
    const name = invocation.positionals[0] ?? "";
    if (!name && invocation.help) {
      return yield* output.log(
        renderHelp({
          usage: "bunny <command> [options]",
          commands: families
            .filter((entry) => !entry.hidden)
            .map((entry) => [entry.command, entry.describe] as const),
          groups: [{ title: "Global Options:", rows: GLOBAL_HELP }],
        }).replace(
          /^bunny <command> \[options\]\n\n/,
          "bunny <command> [options]\n\n",
        ),
      );
    }
    const family = families.find((entry) => familyName(entry) === name);
    const tree = family?.tree;

    if (family && name && tree) {
      const root = yield* Effect.promise(tree);
      const found = yield* Effect.promise(() =>
        walk(root, name, invocation.rest),
      );
      if (found.kind === "unknown") {
        const known = Object.keys(found.group.commands);
        const match = suggest(found.word, known);
        return yield* Effect.fail(
          new CommandLineRejected({
            command: found.path.join(" "),
            message: `Unknown command: ${found.word}${match ? `. Did you mean "${match}"?` : ""}`,
          }),
        );
      }
      if (found.kind === "group")
        return yield* output.log(yield* groupHelp(found.group, found.path));
      const where = found.path.join(" ");
      if (invocation.help)
        return yield* output.log(renderHelp(found.leaf.help(where)));
      if (!OUTPUT_FORMATS.has(invocation.globals.output)) {
        return yield* Effect.fail(
          new CommandLineRejected({
            command: `${where} ${found.leaf.command.split(" ")[0]}`.trim(),
            message: `Invalid values:\n  Argument: output, Given: "${invocation.globals.output}", Choices: "text", "json", "table", "csv", "markdown"`,
          }),
        );
      }
      return yield* found.leaf.run(
        where,
        found.args,
        invocation.globals,
      );
    }

    const bridged =
      family && OUTPUT_FORMATS.has(invocation.globals.output)
        ? bridgedLeaf(family, invocation)
        : undefined;
    if (bridged) {
      const leaf = yield* Effect.promise(bridged.load);
      const where = bridged.path.join(" ");
      if (invocation.help)
        return yield* output.log(renderHelp(leaf.help(where)));
      const path = [name, ...bridged.words];
      const args = [...invocation.rest];
      for (const word of path) {
        const at = args.indexOf(word);
        if (at !== -1) args.splice(at, 1);
      }
      return yield* leaf.run(where, args, invocation.globals);
    }

    const { legacyRouter } = yield* Effect.promise(
      () => import("@/root/router.ts"),
    );
    yield* Effect.tryPromise({
      try: () => legacyRouter(argv).parseAsync(),
      catch: (cause) => new BridgedDefect({ cause }),
    });
  }).pipe(
    Effect.catchTags({
      UnknownFlags: (failure) => worded(argv, failure),
      CommandLineRejected: (failure) => worded(argv, failure),
    }),
    Effect.provideService(Output, liveOutput),
  );

/** A root failure as the error every command prints, worded by `rootErrors`. */
const worded = (argv: ReadonlyArray<string>, failure: RootFailure) =>
  Effect.fail(
    new WordedFailure({
      error: toThrown(presentedBy(rootErrors(readInvocation(argv)), failure)),
    }),
  );

/** Run the CLI on a command line without the runtime and script, and leave the exit code on the process. */
export const runCli = async (argv: ReadonlyArray<string>): Promise<void> => {
  const interrupt = new AbortController();
  const onSigint = () => {
    // A second Ctrl-C does not wait for the finalizers of the first.
    if (interrupt.signal.aborted) process.exit(INTERRUPTED);
    interrupt.abort();
  };
  process.on("SIGINT", onSigint);
  const exit = await Effect.runPromiseExit(program(argv), {
    signal: interrupt.signal,
  }).finally(() => process.off("SIGINT", onSigint));
  if (Exit.isSuccess(exit)) return;
  if (Cause.isInterruptedOnly(exit.cause)) process.exit(INTERRUPTED);

  const failure = Cause.failureOption(exit.cause);
  if (Option.isSome(failure)) {
    if (failure.value._tag === "WordedFailure") {
      reportError(failure.value.error, readInvocation(argv).globals);
    }
    // yargs has printed what it threw, and the harness stops a run by throwing from `process.exit`: rethrow it untouched.
    throw failure.value.cause;
  }
  throw Cause.squash(exit.cause);
};
