import { describe, expect, test } from "bun:test";
import { Either } from "effect";
import { statisticsInstant } from "./statistics.ts";

const read = (given: string): string =>
  Either.match(statisticsInstant(given), {
    onLeft: (failure) => `refused ${failure.given}`,
    onRight: (instant) => instant.toISOString(),
  });

describe("statisticsInstant", () => {
  test.each([
    [
      "a date is midnight UTC at its start",
      "2026-05-01",
      "2026-05-01T00:00:00.000Z",
    ],
    [
      "a time without a zone is UTC",
      "2026-05-01T10:00",
      "2026-05-01T10:00:00.000Z",
    ],
    ["seconds are optional", "2026-05-01T10:00:30", "2026-05-01T10:00:30.000Z"],
    [
      "a fraction is cut to milliseconds",
      "2026-05-01T10:00:30.1239999",
      "2026-05-01T10:00:30.123Z",
    ],
    [
      "a short fraction is padded",
      "2026-05-01T10:00:30.5",
      "2026-05-01T10:00:30.500Z",
    ],
    ["Z is UTC", "2026-05-01T10:00Z", "2026-05-01T10:00:00.000Z"],
    [
      "an offset east is converted",
      "2026-05-01T10:00+02:00",
      "2026-05-01T08:00:00.000Z",
    ],
    [
      "an offset west is converted, across the day",
      "2026-05-01T23:30-05:00",
      "2026-05-02T04:30:00.000Z",
    ],
    [
      "an offset east of midnight is the day before in UTC",
      "2026-05-01T00:30+02:00",
      "2026-04-30T22:30:00.000Z",
    ],
    [
      "29 February exists in a leap year",
      "2028-02-29",
      "2028-02-29T00:00:00.000Z",
    ],
  ])("%s", (_name, given, instant) => {
    expect(read(given)).toBe(instant);
  });

  test.each([
    ["a date that does not exist is refused, not rolled over", "2026-02-30"],
    ["29 February outside a leap year", "2026-02-29"],
    ["month 13", "2026-13-01"],
    ["hour 24", "2026-05-01T24:00"],
    ["hour 25", "2026-05-01T25:00"],
    ["minute 60", "2026-05-01T10:60"],
    ["slashes", "2026/05/01"],
    ["words", "May 1 2026"],
    ["a space for the T", "2026-05-01 10:00"],
    ["a zone without a colon", "2026-05-01T10:00+0200"],
    ["a zone on a date alone", "2026-05-01Z"],
    ["a two-digit year", "26-05-01"],
    ["nothing", ""],
    ["a date with something after it", "2026-05-01 "],
    ["a number", "1746057600"],
  ])("refused: %s", (_name, given) => {
    expect(read(given)).toBe(`refused ${given}`);
  });

  test("the machine's zone does not matter: the same text is the same instant", () => {
    const zone = process.env.TZ;
    try {
      const seen = ["UTC", "America/New_York", "Asia/Kolkata"].map((tz) => {
        process.env.TZ = tz;
        return [read("2026-05-01"), read("2026-05-01T10:00")];
      });
      expect(new Set(seen.map((pair) => pair.join())).size).toBe(1);
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });
});
