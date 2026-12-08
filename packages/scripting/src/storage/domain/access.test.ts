import { describe, expect, test } from "bun:test";
import { Either, Option, Redacted } from "effect";
import {
  type RegionCode,
  regionCodeFrom,
  type ZoneName,
  zoneNameFrom,
  zonePasswordFrom,
} from "./access.ts";
import type { SegmentRefusal } from "./asset-path.ts";

describe("zoneNameFrom", () => {
  test.each([
    "assets",
    "my-zone",
    "My Zone",
    "a.b",
  ])("%p is a zone's name", (text) => {
    expect(zoneNameFrom(text)).toEqual(Either.right(text as ZoneName));
  });

  const refused: ReadonlyArray<readonly [string, SegmentRefusal]> = [
    ["", "empty"],
    [".", "dot"],
    ["..", "dot"],
    ["a/b", "separator"],
    ["../other", "separator"],
    ["a\\b", "separator"],
    ["a\nb", "invisible-character"],
    [`zone${String.fromCodePoint(0x200b)}`, "invisible-character"],
  ];

  test.each(refused)("%p is refused: %s", (text, reason) => {
    expect(zoneNameFrom(text)).toEqual(Either.left(reason));
  });
});

describe("regionCodeFrom", () => {
  test.each([
    ["DE", "de"],
    ["de", "de"],
    ["SYD", "syd"],
    [" ny ", "ny"],
    ["\tLa\n", "la"],
    ["zz", "zz"],
  ])("%p is the code %p", (text, code) => {
    expect(regionCodeFrom(text)).toEqual(Option.some(code as RegionCode));
  });

  test.each([
    "",
    " ",
    "d",
    "deee",
    "d e",
    "d1",
    "de/",
    "../",
    "dé",
    "de.storage",
    "__proto__",
  ])("%p is no region code", (text) => {
    expect(regionCodeFrom(text)).toEqual(Option.none());
  });
});

describe("zonePasswordFrom", () => {
  test("keeps the password redacted: printing or serialising it shows nothing of it", () => {
    const password = zonePasswordFrom(Redacted.make("zone-password-canary"));
    expect(Redacted.value(password)).toBe("zone-password-canary");
    expect(`${String(password)}${JSON.stringify({ password })}`).not.toContain(
      "canary",
    );
  });
});
