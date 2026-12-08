import { describe, expect, test } from "bun:test";
import {
  countLiteral,
  searchedFiles,
  searchLiterals,
} from "./literal-search.ts";

/** Stand-ins for a session's literals. None is real; the second is built to need URL-encoding. */
const KEY = ["fake", "key", "for", "the", "literal", "search"].join("-");
const VALUE = "fake value/with+signs&more";
const base64 = (text: string) => Buffer.from(text).toString("base64");

describe("a literal is found in each form", () => {
  test("plain", () => {
    expect(countLiteral(`AccessKey: ${KEY}\n`, KEY)).toBe(1);
    expect(countLiteral(`${KEY} and again ${KEY}`, KEY)).toBe(2);
  });

  test("plain, in another case", () => {
    expect(countLiteral(`host ${KEY.toUpperCase()}`, KEY)).toBe(1);
  });

  test("URL-encoded, with %20 and with +", () => {
    expect(encodeURIComponent(VALUE)).not.toBe(VALUE);
    expect(countLiteral(`?search=${encodeURIComponent(VALUE)}`, VALUE)).toBe(1);
    const form = new URLSearchParams({ search: VALUE }).toString();
    expect(form).toContain("+");
    expect(countLiteral(form, VALUE)).toBe(1);
  });

  test("base64, on its own", () => {
    expect(countLiteral(`"Code": "${base64(KEY)}"`, KEY)).toBe(1);
  });

  test("base64, inside a longer encoded text, at each of the three alignments", () => {
    for (const prefix of ["", "a", "ab", "abc", "abcd"]) {
      const encoded = base64(`${prefix}${KEY} and what follows`);
      expect(encoded).not.toContain(KEY);
      expect([prefix, countLiteral(encoded, KEY)]).toEqual([prefix, 1]);
    }
  });

  test("base64 in the URL-safe alphabet", () => {
    const literal = "fake???literal>>>with~~~odd???bytes>>>";
    const standard = base64(`x${literal}`);
    expect(/[+/]/.test(standard)).toBe(true);
    const urlSafe = standard.replaceAll("+", "-").replaceAll("/", "_");
    expect(countLiteral(urlSafe, literal)).toBe(1);
  });

  test("hex-encoded, in either case", () => {
    const encoded = Buffer.from(KEY, "utf8").toString("hex");
    expect(countLiteral(`digest ${encoded} end`, KEY)).toBe(1);
    expect(countLiteral(`digest ${encoded.toUpperCase()} end`, KEY)).toBe(1);
  });

  test("JSON-escaped, with the optional escaped slash and with a quote", () => {
    expect(countLiteral(VALUE.replaceAll("/", "\\/"), VALUE)).toBe(1);
    const quoted = 'fake "quoted" literal\ttab';
    const written = JSON.stringify({ Secret: quoted });
    expect(written).not.toContain(quoted);
    expect(countLiteral(written, quoted)).toBe(1);
  });

  test("URL-encoded twice", () => {
    const twice = encodeURIComponent(encodeURIComponent(VALUE));
    expect(twice).not.toContain(encodeURIComponent(VALUE));
    expect(countLiteral(`?next=${twice}`, VALUE)).toBe(1);
  });

  test("and not reversed", () => {
    expect(countLiteral([...KEY].reverse().join(""), KEY)).toBe(0);
  });

  test("and not in a text that does not hold it", () => {
    const other = KEY.replace("literal", "lateral");
    expect(countLiteral(`${other} ${base64(other)}`, KEY)).toBe(0);
  });
});

describe("the search over a list", () => {
  test("counts per literal, by position and length, across every text", () => {
    const counts = searchLiterals(
      [KEY, VALUE, "absent-literal"],
      [`one ${KEY}`, `two ${KEY} ${encodeURIComponent(VALUE)}`],
    );
    expect(counts).toEqual([
      { index: 1, length: KEY.length, count: 2, tooShort: false },
      { index: 2, length: VALUE.length, count: 1, tooShort: false },
      { index: 3, length: 14, count: 0, tooShort: false },
    ]);
  });

  test("does not pass a literal too short to search", () => {
    const [entry] = searchLiterals(["abc"], ["abc abc"]);
    expect(entry).toEqual({ index: 1, length: 3, count: 0, tooShort: true });
    const [searched] = searchLiterals(["abc"], ["abc abc"], 3);
    expect(searched).toEqual({
      index: 1,
      length: 3,
      count: 2,
      tooShort: false,
    });
  });
});

describe("where the search looks", () => {
  test("the snapshots, and the places a recorded value is written back by hand", () => {
    const files = searchedFiles();
    const holds = (part: string) => files.some((file) => file.includes(part));
    expect(holds("/snapshots/__snapshots__/")).toBe(true);
    expect(holds("/snapshots/targets/__snapshots__/")).toBe(true);
    expect(holds("/scripting/src/testing/fake-api/seed.ts")).toBe(true);
    expect(holds("/scripting/src/testing/fake-api/handler.ts")).toBe(true);
    expect(holds("/scripting/src/testing/account.ts")).toBe(true);
    expect(holds("/snapshots/scenarios/")).toBe(true);
  });
});
