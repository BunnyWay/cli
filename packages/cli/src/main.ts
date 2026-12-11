import { Cause, Data, Effect, Exit, Option } from "effect";
import { reportError } from "@/core/define-command.ts";
import { WordedFailure } from "@/core/effect/define-effect-command.ts";
import { renderHelp } from "@/core/cli-spec/help.ts";
import { liveOutput } from "@/core/effect/live.ts";
import { logger } from "@/core/logger.ts";
import { suggest } from "@/core/suggest.ts";
import { GLOBAL_HELP } from "@/root/global-flags.ts";
import { CommandLineRejected, unknownFlags } from "@/root/leaf-flags.ts";
import { Output } from "@/core/effect/output.ts";
import { getLatestVersion } from "@/core/update-check.ts";
import { VERSION } from "@/core/version.ts";
import { families, familyName } from "@/root/families.ts";
import { type Invocation, readInvocation } from "@/root/globals.ts";
import { landing } from "@/root/landing.ts";

const OUTPUT_FORMATS = new Set(["text", "json", "table", "csv", "markdown"]);
const INTERRUPTED = 130;

/** Flags a native leaf does not take, refused before `@effect/cli` sees them, worded as yargs worded them. */
class UnknownFlags extends Data.TaggedError("UnknownFlags")<{
  readonly flags: ReadonlyArray<string>;
  readonly known: ReadonlyArray<string>;
}> {}

/** A thrown error from a family still on yargs, which has printed it unless it is a defect. */
class BridgedDefect extends Data.TaggedError("BridgedDefect")<{
  readonly cause: unknown;
}> {}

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
  const [name, sub] = invocation.positionals;
  const family = families.find((entry) => familyName(entry) === name);
  const load = sub === undefined ? undefined : family?.native?.[sub];
  if (
    !load ||
    !name ||
    !sub ||
    !OUTPUT_FORMATS.has(invocation.globals.output)
  ) {
    return undefined;
  }
  return { name, sub, load };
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
  }).pipe(Effect.provideService(Output, liveOutput));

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
    const error = failure.value;
    if (error instanceof WordedFailure) {
      reportError(error.error, readInvocation(argv).globals);
    }
    if (error instanceof UnknownFlags) {
      const { globals, positionals } = readInvocation(argv);
      const message = `Unknown argument${error.flags.length > 1 ? "s" : ""}: ${error.flags.join(", ")}`;
      const match = suggest(error.flags[0] ?? "", [...error.known]);
      const suggestion = match ? `Did you mean --${match}?` : undefined;
      const usage = `Run \`${["bunny", ...positionals.slice(0, 2), "--help"].join(" ")}\` for usage.`;
      if (globals.output === "json") {
        const hint = [suggestion, usage].filter(Boolean).join(" ");
        console.log(JSON.stringify({ error: message, hint }));
      } else {
        logger.error(message);
        if (suggestion) logger.dim(suggestion);
        logger.dim(usage);
      }
      process.exitCode = 1;
      return;
    }
    if (error instanceof CommandLineRejected) {
      const { globals, positionals } = readInvocation(argv);
      if (globals.output === "json") {
        const usage = `Run \`${["bunny", ...positionals.slice(0, 2), "--help"].join(" ")}\` for usage.`;
        console.log(JSON.stringify({ error: error.message, hint: usage }));
      }
      process.exitCode = 1;
      return;
    }
    // The yargs harness and tests stop a run by throwing from `process.exit`; let that through untouched.
    throw error.cause;
  }
  throw Cause.squash(exit.cause);
};
