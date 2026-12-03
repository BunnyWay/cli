import { Option } from "effect";

/** The API's date for "never" is the first instant of year 1; written with an offset east of Greenwich it falls in year 0. */
const NEVER_YEAR = 1;

/**
 * The instant of a date field of an answer, as the generated client read
 * it (a date without a zone is UTC there). The API's zero date and a field
 * left out are both "no date".
 */
export const instantOf = (date: Date | undefined): Option.Option<Date> =>
  date === undefined || date.getUTCFullYear() <= NEVER_YEAR
    ? Option.none()
    : Option.some(date);
