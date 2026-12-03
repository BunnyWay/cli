import { describe, expect, test } from "bun:test";
import { Option, Schema } from "effect";
import {
  byName,
  CREATABLE_KINDS,
  codeOfKind,
  isCreatable,
  kindWithCode,
  type ScriptKind,
  type ScriptKindCode,
  scriptIdFrom,
  VariableId,
} from "./script.ts";

describe("a script id", () => {
  test.each([1, 1001, Number.MAX_SAFE_INTEGER])("%p is one", (value) => {
    expect<number | null>(Option.getOrNull(scriptIdFrom(value))).toBe(value);
  });

  test.each([
    0,
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ])("%p is not one", (value) => {
    expect(Option.isNone(scriptIdFrom(value))).toBe(true);
  });
});

describe("a script kind", () => {
  const codes: ReadonlyArray<[ScriptKind, ScriptKindCode]> = [
    ["dns", 0],
    ["standalone", 1],
    ["middleware", 2],
  ];

  test.each(codes)("%s is stored as %d, and read back", (kind, code) => {
    expect<number>(codeOfKind(kind)).toBe(code);
    expect(kindWithCode(code)).toBe(kind);
  });

  test("this family creates standalone and middleware scripts, never a DNS one", () => {
    expect([...CREATABLE_KINDS].sort()).toEqual(["middleware", "standalone"]);
  });
});

test("the order by name is the one a person reads, not the one of character codes", () => {
  // By character code: Zeta, alpha, beta.
  const names = ["beta", "Zeta", "alpha"].map((name) => ({ name }));
  expect(names.sort(byName).map((script) => script.name)).toEqual([
    "alpha",
    "beta",
    "Zeta",
  ]);
});

test("a DNS script is not one this family creates", () => {
  expect(
    (["standalone", "middleware", "dns"] as const).filter(isCreatable),
  ).toEqual(["standalone", "middleware"]);
});

test("a variable's id is a whole number", () => {
  expect(Option.isSome(Schema.decodeOption(VariableId)(4001))).toBe(true);
  expect(Option.isNone(Schema.decodeOption(VariableId)(1.5))).toBe(true);
});
