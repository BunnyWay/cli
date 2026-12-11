import { Data } from "effect";
import type { ErrorTable } from "@/core/effect/define-effect-command.ts";
import { suggest } from "@/core/suggest.ts";
import type { Invocation } from "./globals.ts";

/** Flags a native leaf does not take, refused before its parser sees them. */
export class UnknownFlags extends Data.TaggedError("UnknownFlags")<{
  readonly flags: ReadonlyArray<string>;
  /** Every flag name the leaf and the globals take, for the suggestion. */
  readonly known: ReadonlyArray<string>;
}> {}

/** The leaf's parser refused the command line, with its own sentence. */
export class CommandLineRejected extends Data.TaggedError(
  "CommandLineRejected",
)<{
  readonly message: string;
}> {}

/** A family still on yargs threw; yargs has printed it unless it is a defect. */
export class BridgedDefect extends Data.TaggedError("BridgedDefect")<{
  readonly cause: unknown;
}> {}

/** What the root refuses itself, each presented by `rootErrors`. */
export type RootFailure = UnknownFlags | CommandLineRejected;

const usage = (invocation: Invocation): string =>
  `Run \`${["bunny", ...invocation.positionals.slice(0, 2), "--help"].join(" ")}\` for usage.`;

/** One entry per root failure; the hint's lines join with a space in a JSON document, as yargs joined them. */
export const rootErrors = (invocation: Invocation): ErrorTable<RootFailure> => {
  const lines = (...hint: ReadonlyArray<string | undefined>) =>
    hint
      .filter((line) => line !== undefined)
      .join(invocation.globals.output === "json" ? " " : "\n");
  return {
    UnknownFlags: ({ flags, known }) => {
      const match = suggest(flags[0] ?? "", [...known]);
      return {
        message: `Unknown argument${flags.length > 1 ? "s" : ""}: ${flags.join(", ")}`,
        hint: lines(
          match ? `Did you mean --${match}?` : undefined,
          usage(invocation),
        ),
      };
    },
    CommandLineRejected: ({ message }) => ({
      message,
      hint: usage(invocation),
    }),
  };
};
