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
import { getLatestVersion } from "@/core/update-check.ts";
import { VERSION } from "@/core/version.ts";
import {
  BridgedDefect,
  type RootFailure,
  rootErrors,
  UnknownFlags,
} from "@/root/failures.ts";
import { families, familyName } from "@/root/families.ts";
import { GLOBAL_HELP } from "@/root/global-flags.ts";
import { type Invocation, readInvocation } from "@/root/globals.ts";
import { landing } from "@/root/landing.ts";
import { unknownFlags } from "@/root/leaf-flags.ts";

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

/** The leaf the root runs itself, when the command line names one and its globals are valid. */
const nativeLeaf = (invocation: Invocation) => {
  const [name, ...words] = invocation.positionals;
  const family = families.find((entry) => familyName(entry) === name);
  if (
    !name ||
    !family?.native ||
    !OUTPUT_FORMATS.has(invocation.globals.output)
  ) {
    return undefined;
  }
  // The longest path the family runs natively that the command line starts with: `zone check-availability` before `zone`.
  const match = Object.keys(family.native)
    .map((key) => key.split(" "))
    .filter((path) => path.every((word, index) => words[index] === word))
    .sort((a, b) => b.length - a.length)[0];
  const load = match && family.native[match.join(" ")];
  if (!match || !load) return undefined;
  return {
    name: [name, ...match.slice(0, -1)].join(" "),
    sub: match.at(-1) ?? "",
    load,
  };
};

/** One run of the CLI: the root decides, then a native leaf or the yargs router does the work. */
const program = (argv: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const invocation = readInvocation(argv);
    if (invocation.version) return yield* version;
    if (invocation.rest.length === 0) {
      return yield* landing(families, process.stdout.columns ?? 0);
    }

    const native = nativeLeaf(invocation);
    if (native) {
      const leaf = yield* Effect.promise(native.load);
      if (invocation.help) {
        const output = yield* Output;
        return yield* output.log(renderHelp(leaf.help(native.name)));
      }
      const unknown = unknownFlags(leaf, invocation.rest);
      if (unknown.length > 0) {
        return yield* Effect.fail(
          new UnknownFlags({
            command: `${native.name} ${native.sub}`,
            flags: unknown,
            known: [
              ...leaf.flags,
              ...GLOBAL_HELP.map((help) => help.names[0] ?? ""),
            ],
          }),
        );
      }
      yield* leaf.run(
        native.name,
        native.sub,
        invocation.rest,
        invocation.globals,
      );
    } else {
      const { legacyRouter } = yield* Effect.promise(
        () => import("@/root/router.ts"),
      );
      yield* Effect.tryPromise({
        try: () => legacyRouter(argv).parseAsync(),
        catch: (cause) => new BridgedDefect({ cause }),
      });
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
    if (failure.value._tag === "WordedFailure") {
      reportError(failure.value.error, readInvocation(argv).globals);
    }
    // yargs has printed what it threw, and the harness stops a run by throwing from `process.exit`: rethrow it untouched.
    throw failure.value.cause;
  }
  throw Cause.squash(exit.cause);
};
