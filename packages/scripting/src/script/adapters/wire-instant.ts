import { Option, ParseResult, Schema } from "effect";

const FORM =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})?$/;

/** The API's date for "never": year 1. */
const NEVER = /^0001-/;

/**
 * An instant from a date as the API writes it. A date without a zone is
 * UTC (decided by the owner on 2026-11-14), whatever the machine's zone;
 * digits past the millisecond are cut. None for the API's zero date.
 */
export const instantFromWire = (
  text: string,
): Option.Option<Option.Option<Date>> => {
  const match = FORM.exec(text);
  if (match === null) return Option.none();
  if (NEVER.test(text)) return Option.some(Option.none());
  const [, date, time, fraction = "", zone = "Z"] = match;
  const instant = new Date(
    `${date}T${time}.${fraction.slice(0, 3).padEnd(3, "0")}${zone}`,
  );
  return Number.isNaN(instant.getTime())
    ? Option.none()
    : Option.some(Option.some(instant));
};

/**
 * A date field of an answer, read as text and not by the generated
 * schema, which parses a date without a zone in the machine's zone.
 * `null` and the zero date are both "no date".
 */
export const WireInstant = Schema.transformOrFail(
  Schema.NullOr(Schema.String),
  Schema.OptionFromSelf(Schema.ValidDateFromSelf),
  {
    strict: true,
    decode: (text, _options, ast) =>
      text === null
        ? ParseResult.succeed(Option.none())
        : Option.match(instantFromWire(text), {
            onNone: () =>
              ParseResult.fail(
                new ParseResult.Type(ast, text, "not a date the API writes"),
              ),
            onSome: ParseResult.succeed,
          }),
    encode: (instant) =>
      ParseResult.succeed(
        Option.match(instant, {
          onNone: () => null,
          onSome: (date) => date.toISOString(),
        }),
      ),
  },
);
