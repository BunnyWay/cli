import { Cause, Effect, Exit, Option } from "effect";
import { renderHelp } from "@/core/cli-spec/help.ts";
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
  CommandLineRejected,
  type RootFailure,
  rootErrors,
} from "@/root/failures.ts";
import { type Family, families, familyName } from "@/root/families.ts";
import { GLOBAL_HELP } from "@/root/global-flags.ts";
import { type Invocation, readInvocation } from "@/root/globals.ts";
import { landing } from "@/root/landing.ts";
import type { NativeLeaf } from "@/root/native.ts";
import { reportError } from "@/root/report.ts";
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
    // A group with a default command hands it the words it does not know.
    if (!found && node.default) break;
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

/** One run of the CLI: the root walks the family's tree to a leaf and runs it. */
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
    if (!family) {
      const match = suggest(
        name,
        families.filter((entry) => !entry.hidden).map(familyName),
      );
      return yield* Effect.fail(
        new CommandLineRejected({
          command: "",
          message: `Unknown command: ${name}${match ? `. Did you mean "${match}"?` : ""}`,
        }),
      );
    }
    {
      const root = yield* Effect.promise(family.tree);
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
      if (family.preview && invocation.globals.output !== "json") {
        yield* output.info(
          `The \`bunny ${name}\` commands are in Public Preview and may change. Report feedback and bugs at https://github.com/BunnyWay/cli/issues`,
        );
        if (typeof family.preview === "string")
          yield* output.dim(family.preview);
      }
      return yield* found.leaf.run(where, found.args, invocation.globals);
    }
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
    reportError(failure.value.error, readInvocation(argv).globals);
  }
  throw Cause.squash(exit.cause);
};
