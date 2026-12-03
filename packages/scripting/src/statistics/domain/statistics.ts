import { Data, Either, type Option } from "effect";

/** How the API groups a report's buckets. */
export type Grouping = "day" | "hour";

/**
 * What to ask the statistics for. The server owns every default: with no
 * start and no end it reports on its own window (the last thirty days),
 * and with no grouping it groups by day.
 */
export interface StatisticsQuery {
  readonly from: Option.Option<Date>;
  readonly to: Option.Option<Date>;
  readonly grouping: Option.Option<Grouping>;
}

/** One step of a report's time axis. A chart that has no value for the step leaves it empty. */
export interface Bucket {
  /** The step as the API names it. It is a label: nothing here reads it as a date. */
  readonly time: string;
  readonly requests: Option.Option<number>;
  readonly averageCpuTimeMs: Option.Option<number>;
  readonly totalCpuTimeMs: Option.Option<number>;
}

/** What a script served and used over a window. */
export interface StatisticsReport {
  readonly totalRequests: number;
  readonly totalCpuTimeMs: number;
  readonly averageCpuTimeMs: number;
  /** The API's own name for it: what window the cost covers has not been established. */
  readonly totalMonthlyCost: number;
  /** In order of time. */
  readonly buckets: ReadonlyArray<Bucket>;
}

/** A start or an end that is not written in a form this family reads. */
export class InvalidStatisticsDate extends Data.TaggedError(
  "InvalidStatisticsDate",
)<{
  readonly given: string;
}> {}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:\d{2})?$/;

/**
 * The instant a start or an end names. Two forms and no other: a date
 * (`2026-05-01`), which is midnight UTC at the start of that day, and a
 * date with a time (`2026-05-01T10:00`, seconds, a fraction and a zone
 * optional), which is UTC unless it carries a zone. A date that does not
 * exist (30 February) is refused, not rolled over.
 */
export const statisticsInstant = (
  given: string,
): Either.Either<Date, InvalidStatisticsDate> => {
  const refused = Either.left(new InvalidStatisticsDate({ given }));
  const match = DATE.exec(given) ?? DATE_TIME.exec(given);
  if (match === null) return refused;
  const [, year, month, day, hour = "00", minute = "00", second = "00"] = match;
  const fraction = (match[7] ?? "").slice(0, 3).padEnd(3, "0");
  const zone = match[8] ?? "Z";
  const instant = new Date(
    `${year}-${month}-${day}T${hour}:${minute}:${second}.${fraction}${zone}`,
  );
  if (Number.isNaN(instant.getTime())) return refused;
  // The engine rolls 30 February over to March: the day written must be the day read back, in the zone written.
  const offset =
    zone === "Z"
      ? 0
      : (zone.startsWith("-") ? -1 : 1) *
        (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4, 6)));
  const written = new Date(instant.getTime() + offset * 60_000);
  return written.getUTCFullYear() === Number(year) &&
    written.getUTCMonth() + 1 === Number(month) &&
    written.getUTCDate() === Number(day)
    ? Either.right(instant)
    : refused;
};
