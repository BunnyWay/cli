import { describe, expect, test } from "bun:test";
import { Either, Option } from "effect";
import {
  type AssetPath,
  type AssetSegment,
  assetPathFrom,
  assetPathIn,
  assetSegmentFrom,
  byPath,
  type SegmentRefusal,
  SHOWN_NAME_LENGTH,
  segmentsOf,
  shownName,
} from "./asset-path.ts";
import { isInvisible } from "./invisible.ts";

const point = (code: number) => String.fromCodePoint(code);

describe("assetPathFrom", () => {
  test.each([
    "index.html",
    "a/b/c.txt",
    "a b.txt",
    "100%.txt",
    "a+b.txt",
    "a#b.txt",
    "a?b.txt",
    "café.txt",
    "日本語/ファイル.txt",
    ".env",
    ".well-known/security.txt",
    "..a",
    "a..",
    "a.",
    "...",
    "~",
    "C:",
    "a:b",
    "a*b",
  ])("%p is an asset's path, kept as it is", (text) => {
    expect(assetPathFrom(text)).toEqual(Either.right(text as AssetPath));
  });

  const refused: ReadonlyArray<readonly [string, SegmentRefusal]> = [
    ["", "empty"],
    ["/", "empty"],
    ["a/", "empty"],
    ["/a", "empty"],
    ["a//b", "empty"],
    [".", "dot"],
    ["..", "dot"],
    ["a/../b", "dot"],
    ["a/./b", "dot"],
    ["./a", "dot"],
    ["a/..", "dot"],
    ["a\\b", "separator"],
    ["a/b\\c/d", "separator"],
    ["a\nb", "invisible-character"],
    ["a\tb", "invisible-character"],
    [`a${point(0x00)}`, "invisible-character"],
    [`a${point(0x7f)}`, "invisible-character"],
    [`a${point(0x202e)}b`, "invisible-character"],
    [`a/${point(0x200b)}/b`, "invisible-character"],
    [`a${point(0xfeff)}`, "invisible-character"],
    [`a${point(0xe0041)}`, "invisible-character"],
  ];

  test.each(refused)("%p is refused: %s", (text, reason) => {
    expect(assetPathFrom(text)).toEqual(Either.left(reason));
  });

  test("the first segment that is refused is the reason", () => {
    expect(assetPathFrom("a/../b//c")).toEqual(Either.left("dot"));
    expect(assetPathFrom("a//../b")).toEqual(Either.left("empty"));
  });
});

describe("assetSegmentFrom", () => {
  test.each([
    "index.html",
    ".env",
    "a b",
    "...",
  ])("%p is one segment", (name) => {
    expect(assetSegmentFrom(name)).toEqual(Either.right(name as AssetSegment));
  });

  const refused: ReadonlyArray<readonly [string, SegmentRefusal]> = [
    ["", "empty"],
    [".", "dot"],
    ["..", "dot"],
    ["a/b", "separator"],
    ["/", "separator"],
    ["a\\b", "separator"],
    ["a\rb", "invisible-character"],
  ];

  test.each(refused)("%p is refused: %s", (name, reason) => {
    expect(assetSegmentFrom(name)).toEqual(Either.left(reason));
  });
});

describe("paths from segments, and back", () => {
  const segment = (name: string) => Either.getOrThrow(assetSegmentFrom(name));
  const path = (text: string) => Either.getOrThrow(assetPathFrom(text));

  test("a name at the root is its own path; below a directory it follows a slash", () => {
    expect(assetPathIn(Option.none(), segment("a"))).toBe(path("a"));
    expect(assetPathIn(Option.some(path("a/b")), segment("c.txt"))).toBe(
      path("a/b/c.txt"),
    );
  });

  test("a path's segments are its names in order", () => {
    expect(segmentsOf(path("a/b/c.txt"))).toEqual([
      segment("a"),
      segment("b"),
      segment("c.txt"),
    ]);
    expect(segmentsOf(path("a"))).toEqual([segment("a")]);
  });
});

describe("byPath", () => {
  test("orders by code unit: capitals before small letters, and no locale", () => {
    expect(["b", "a/b", "B", "a", "a.b", "é", "z", "a b"].sort(byPath)).toEqual(
      ["B", "a", "a b", "a.b", "a/b", "b", "z", "é"],
    );
    expect(byPath("a", "a")).toBe(0);
  });
});

describe("shownName", () => {
  test.each([
    ["index.html", '"index.html"'],
    ["", '""'],
    ['a"b', '"a\\"b"'],
    ["a\\b", '"a\\\\b"'],
    ["a\nb", '"a\\nb"'],
    [`a${point(0x1b)}[31m`, '"a\\u001b[31m"'],
    [`a${point(0x202e)}b`, '"a\\u{202e}b"'],
    [`a${point(0x200b)}`, '"a\\u{200b}"'],
    [`${point(0x7f)}`, '"\\u{7f}"'],
    [`${point(0xe0041)}`, '"\\u{e0041}"'],
    ["a/b", '"a/b"'],
  ])("%p is shown as %s", (name, shown) => {
    expect(`${shownName(name)}`).toBe(shown);
  });

  test("a name longer than the bound is cut, by character and not by code unit", () => {
    const long = "😀".repeat(SHOWN_NAME_LENGTH + 5);
    const shown = shownName(long);
    expect(`${shown}`).toBe(`"${"😀".repeat(SHOWN_NAME_LENGTH)}…"`);
    expect(`${shownName("a".repeat(SHOWN_NAME_LENGTH))}`).toBe(
      `"${"a".repeat(SHOWN_NAME_LENGTH)}"`,
    );
  });

  test("nothing that is shown holds a character that is not seen", () => {
    const every = Array.from({ length: 0x3000 }, (_, code) => point(code));
    let escaped = 0;
    for (let at = 0; at < every.length; at += SHOWN_NAME_LENGTH) {
      const shown = shownName(every.slice(at, at + SHOWN_NAME_LENGTH).join(""));
      expect([...shown].filter(isInvisible)).toEqual([]);
      if (shown.includes("\\u")) escaped += 1;
    }
    // The control: the names did hold such characters, and they were written out.
    expect(escaped).toBeGreaterThan(3);
  });
});
