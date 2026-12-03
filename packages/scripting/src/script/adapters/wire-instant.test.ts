import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import { instantFromWire } from "./wire-instant.ts";

const read = (text: string): string =>
  Option.match(instantFromWire(text), {
    onNone: () => "not a date",
    onSome: Option.match({
      onNone: () => "never",
      onSome: (instant) => instant.toISOString(),
    }),
  });

describe("instantFromWire", () => {
  test.each([
    ["no zone is UTC", "2026-03-04T05:06:07.891", "2026-03-04T05:06:07.891Z"],
    ["no zone, no fraction", "2026-03-04T05:06:07", "2026-03-04T05:06:07.000Z"],
    ["Z", "2026-03-04T05:06:07Z", "2026-03-04T05:06:07.000Z"],
    [
      "an offset is converted",
      "2026-03-04T05:06:07+02:00",
      "2026-03-04T03:06:07.000Z",
    ],
    [
      "seven digits are cut to milliseconds",
      "2026-01-02T03:04:05.1234567Z",
      "2026-01-02T03:04:05.123Z",
    ],
    [
      "one digit is tenths",
      "2026-03-03T23:45:10.5",
      "2026-03-03T23:45:10.500Z",
    ],
    ["the zero date is never", "0001-01-01T00:00:00", "never"],
    ["the zero date with a zone is never", "0001-01-01T00:00:00Z", "never"],
    ["a date alone is not what the API writes", "2026-03-04", "not a date"],
    ["words", "yesterday", "not a date"],
    ["month 13", "2026-13-04T05:06:07", "not a date"],
    ["nothing", "", "not a date"],
  ])("%s", (_name, text, expected) => {
    expect(read(text)).toBe(expected);
  });

  test("the machine's zone does not matter", () => {
    const zone = process.env.TZ;
    try {
      const seen = ["UTC", "America/New_York", "Asia/Kolkata"].map((tz) => {
        process.env.TZ = tz;
        return read("2026-03-04T05:06:07.891");
      });
      expect(seen).toEqual(Array(3).fill("2026-03-04T05:06:07.891Z"));
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });
});
