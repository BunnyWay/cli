import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import { instantOf } from "./wire-instant.ts";

describe("instantOf", () => {
  test("a date is kept as it is", () => {
    const date = new Date("2026-03-04T05:06:07.891Z");
    expect(instantOf(date)).toEqual(Option.some(date));
  });

  test("the API's zero date is no date, whatever its time of day", () => {
    expect(instantOf(new Date("0001-01-01T00:00:00Z"))).toEqual(Option.none());
    expect(instantOf(new Date("0001-01-01T05:30:00Z"))).toEqual(Option.none());
  });

  test("the zero date is no date in any zone of the machine", () => {
    const zone = process.env.TZ;
    try {
      const seen = ["UTC", "America/New_York", "Asia/Kolkata"].map((tz) => {
        process.env.TZ = tz;
        return [
          Option.isNone(instantOf(new Date("0001-01-01T00:00:00Z"))),
          Option.isNone(instantOf(new Date("0001-12-31T23:59:59Z"))),
          // The zero date written with an offset east of Greenwich falls in year 0.
          Option.isNone(instantOf(new Date("0001-01-01T00:00:00+02:00"))),
          // The first instant of year 2 is year 1 on a clock west of Greenwich.
          Option.isNone(instantOf(new Date("0002-01-01T00:00:00Z"))),
        ];
      });
      expect(seen).toEqual(Array(3).fill([true, true, true, false]));
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });

  test("a field left out is no date", () => {
    expect(instantOf(undefined)).toEqual(Option.none());
  });

  test("year 2 is a date", () => {
    expect(Option.isSome(instantOf(new Date("0002-01-01T00:00:00Z")))).toBe(
      true,
    );
  });
});
