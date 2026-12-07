import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import { ownsPath } from "./asset.ts";
import {
  MARKER_LIMIT,
  MARKER_PATH,
  type MarkerStanding,
  markedScriptFrom,
  markerBytes,
  standingOf,
} from "./marker.ts";

/** Invented ids. */
const OURS = Option.getOrThrow(markedScriptFrom(1001));

const bytesOf = (content: string) => new TextEncoder().encode(content);

describe("markedScriptFrom", () => {
  test.each([1, 1001, Number.MAX_SAFE_INTEGER])("%p is a script's id", (id) => {
    expect(Option.map(markedScriptFrom(id), Number)).toEqual(Option.some(id));
  });

  test.each([
    0,
    -1,
    1.5,
    Number.MAX_SAFE_INTEGER + 1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ])("%p is not", (id) => {
    expect(markedScriptFrom(id)).toEqual(Option.none());
  });
});

describe("the marker", () => {
  test("is at one fixed path, under a dot name the sync does not own", () => {
    expect(`${MARKER_PATH}`).toBe(".bunny/assets.json");
    expect(ownsPath(MARKER_PATH)).toBe(false);
  });

  test("its bytes, whole: one line of JSON with the version and the script's id, and a newline", () => {
    expect(new TextDecoder().decode(markerBytes(OURS))).toBe(
      '{"version":1,"script":1001}\n',
    );
    expect([...markerBytes(OURS)]).toEqual([
      123, 34, 118, 101, 114, 115, 105, 111, 110, 34, 58, 49, 44, 34, 115, 99,
      114, 105, 112, 116, 34, 58, 49, 48, 48, 49, 125, 10,
    ]);
  });

  test("the largest id is written in digits, not in an exponent", () => {
    const largest = Option.getOrThrow(
      markedScriptFrom(Number.MAX_SAFE_INTEGER),
    );
    expect(new TextDecoder().decode(markerBytes(largest))).toBe(
      '{"version":1,"script":9007199254740991}\n',
    );
    expect(standingOf(Option.some(markerBytes(largest)), largest)).toBe("ours");
  });
});

describe("standingOf", () => {
  const rows: ReadonlyArray<
    readonly [what: string, content: string | Uint8Array, MarkerStanding]
  > = [
    ["the marker of this script, as written", markerBytes(OURS), "ours"],
    ["the same without its newline", '{"version":1,"script":1001}', "ours"],
    ["the same keys in the other order", '{"script":1001,"version":1}', "ours"],
    [
      "the same, set out over lines",
      '{\n  "version": 1,\n  "script": 1001\n}\n',
      "ours",
    ],
    [
      "the marker of another script",
      '{"version":1,"script":1002}\n',
      "another",
    ],
    ["another script, the smallest id", '{"version":1,"script":1}', "another"],
    [
      "another script, the largest id",
      '{"version":1,"script":9007199254740991}',
      "another",
    ],
    ["an empty file", "", "unreadable"],
    ["white space", " \n", "unreadable"],
    ["text that is not JSON", "version 1, script 1001", "unreadable"],
    ["JSON cut short", '{"version":1,"script":1001', "unreadable"],
    ["an empty object", "{}", "unreadable"],
    ["an array", "[1,1001]", "unreadable"],
    ["a number", "1001", "unreadable"],
    ["null", "null", "unreadable"],
    ["no version", '{"script":1001}', "unreadable"],
    ["no script", '{"version":1}', "unreadable"],
    ["another version", '{"version":2,"script":1001}', "unreadable"],
    ["a version in text", '{"version":"1","script":1001}', "unreadable"],
    ["a script in text", '{"version":1,"script":"1001"}', "unreadable"],
    ["a script of zero", '{"version":1,"script":0}', "unreadable"],
    ["a negative script", '{"version":1,"script":-1001}', "unreadable"],
    ["a script with a fraction", '{"version":1,"script":1001.5}', "unreadable"],
    [
      "a script past the safe integers",
      '{"version":1,"script":9007199254740993}',
      "unreadable",
    ],
    ["a script that is null", '{"version":1,"script":null}', "unreadable"],
    [
      "a key more",
      '{"version":1,"script":1001,"owner":"someone"}',
      "unreadable",
    ],
    [
      "a key more, named as the prototype is",
      '{"version":1,"script":1001,"__proto__":{}}',
      "unreadable",
    ],
    [
      "two keys, one of them another",
      '{"version":1,"scripts":1001}',
      "unreadable",
    ],
    [
      "bytes that are not UTF-8",
      new Uint8Array([123, 0xff, 0xfe, 125]),
      "unreadable",
    ],
    [
      "the marker of this script, padded past the limit",
      `{"version":1,"script":1001}${" ".repeat(MARKER_LIMIT)}`,
      "unreadable",
    ],
  ];

  test.each(rows)("%s", (_what, content, standing) => {
    const bytes = typeof content === "string" ? bytesOf(content) : content;
    expect(standingOf(Option.some(bytes), OURS)).toBe(standing);
  });

  test("nothing at the marker's path is unmarked", () => {
    expect(standingOf(Option.none(), OURS)).toBe("unmarked");
  });

  test("the limit is at the byte: a marker padded to it is read, and one byte more is not", () => {
    const marker = '{"version":1,"script":1001}';
    const padded = (length: number) =>
      bytesOf(marker + " ".repeat(length - marker.length));
    expect(padded(MARKER_LIMIT).length).toBe(4096);
    expect(standingOf(Option.some(padded(MARKER_LIMIT)), OURS)).toBe("ours");
    expect(standingOf(Option.some(padded(MARKER_LIMIT + 1)), OURS)).toBe(
      "unreadable",
    );
  });

  test("what is ours for one script is another's for the next", () => {
    const other = Option.getOrThrow(markedScriptFrom(1002));
    expect(standingOf(Option.some(markerBytes(OURS)), other)).toBe("another");
    expect(standingOf(Option.some(markerBytes(other)), other)).toBe("ours");
  });
});
