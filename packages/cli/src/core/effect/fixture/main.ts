import { NotLoggedIn } from "@bunny.net/effect-kit/api";
import { Cause, Effect, Exit, Option, Redacted } from "effect";
import {
  presentedBy,
  toThrown,
  WordedFailure,
} from "@/core/effect/define-effect-command.ts";
import { edgeLayer } from "@/core/effect/layer.ts";
import {
  CommandLineRejected,
  type RootFailure,
  rootErrors,
} from "@/root/failures.ts";
import { readInvocation } from "@/root/globals.ts";
import type { NativeLeaf } from "@/root/native.ts";
import { reportError } from "@/root/report.ts";
import { child, type Group, group, isGroup } from "@/root/tree.ts";
import { widgetsGroup, type ZoneAccess } from "./widgets.ts";

const INTERRUPTED = 130;

/** Walk the tree along the command line to a leaf, as the root walks a family. */
const walk = async (root: Group, rest: ReadonlyArray<string>) => {
  const path: string[] = [];
  const used = new Set<number>();
  let node: Group | NativeLeaf = root;
  for (let index = 0; index < rest.length && "commands" in node; index++) {
    const word = rest[index] ?? "";
    if (word === "--") break;
    if (word.startsWith("-")) continue;
    const found = await child(node, word);
    if (!found) return { kind: "missing" as const, path, word };
    used.add(index);
    const [key, entry] = found;
    if (isGroup(entry)) {
      path.push(key);
      node = entry;
    } else {
      node = await entry();
    }
  }
  if ("commands" in node) return { kind: "missing" as const, path, word: "" };
  return {
    kind: "leaf" as const,
    leaf: node,
    path,
    args: rest.filter((_, index) => !used.has(index)),
  };
};

const program = (argv: ReadonlyArray<string>, root: Group) =>
  Effect.gen(function* () {
    const invocation = readInvocation(argv);
    const found = yield* Effect.promise(() => walk(root, invocation.rest));
    if (found.kind === "missing") {
      return yield* Effect.fail(
        new CommandLineRejected({
          command: found.path.join(" "),
          message: found.word
            ? `Unknown command: ${found.word}`
            : "Missing command.",
        }),
      );
    }
    return yield* found.leaf.run(
      found.path.join(" "),
      found.args,
      invocation.globals,
    );
  }).pipe(
    Effect.catchTags({
      UnknownFlags: (failure) => worded(argv, failure),
      CommandLineRejected: (failure) => worded(argv, failure),
    }),
  );

const worded = (argv: ReadonlyArray<string>, failure: RootFailure) =>
  Effect.fail(
    new WordedFailure({
      error: toThrown(presentedBy(rootErrors(readInvocation(argv)), failure)),
    }),
  );

/**
 * A test-only entry point: a tree of native leaves run as the root runs a
 * family, with the CLI's global options and nothing else. Run it as
 * `bun packages/cli/src/core/effect/fixture/main.ts widgets <command>`.
 * It is never imported by `cli.ts`, so it is not in the binary.
 */
export const runFixture = async (
  argv: ReadonlyArray<string>,
  root: Group,
): Promise<void> => {
  const interrupt = new AbortController();
  const onSigint = () => {
    // A second Ctrl-C does not wait for the finalizers of the first.
    if (interrupt.signal.aborted) process.exit(INTERRUPTED);
    interrupt.abort();
  };
  process.on("SIGINT", onSigint);
  const exit = await Effect.runPromiseExit(program(argv, root), {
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

/** The zone's credential and host, from the environment: not the account's key, and not its host. */
const zoneFromEnvironment: ZoneAccess = Effect.suspend(() => {
  const password = process.env.FIXTURE_ZONE_PASSWORD;
  const baseUrl = process.env.FIXTURE_ZONE_URL;
  return password && baseUrl
    ? Effect.succeed({ credential: Redacted.make(password), baseUrl })
    : Effect.fail(new NotLoggedIn());
});

if (import.meta.main) {
  await runFixture(
    process.argv.slice(2),
    group("fixture", {
      widgets: widgetsGroup({
        edge: edgeLayer,
        zoneAccess: zoneFromEnvironment,
      }),
    }),
  );
}
