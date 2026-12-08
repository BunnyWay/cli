import { Data, Effect, Option } from "effect";

/** What the parser hands over for a flag that takes text: the text, `false` for its negation (`--no-domain`), or a list when it was given more than once. */
export type TextFlag = string | boolean | ReadonlyArray<string | boolean>;

/** A flag that takes one text was given more than once. Nothing was sent. */
export class FlagGivenTwice extends Data.TaggedError("FlagGivenTwice")<{
  readonly flag: string;
}> {}

/**
 * A text flag as the parser hands it over: its text; none when it is
 * absent or negated (`--no-domain` arrives as `false`); refused when it
 * was given more than once, which arrives as a list.
 */
export const textFlag = (
  flag: string,
  given: TextFlag | undefined,
): Effect.Effect<Option.Option<string>, FlagGivenTwice> =>
  Array.isArray(given)
    ? Effect.fail(new FlagGivenTwice({ flag }))
    : Effect.succeed(
        typeof given === "string" ? Option.some(given) : Option.none(),
      );

/** How the refusal reads, for a command's error table. */
export const flagGivenTwiceError = (failure: FlagGivenTwice) => ({
  message: `--${failure.flag} was given more than once.`,
  hint: "Pass it once.",
});
