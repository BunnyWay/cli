import { describe, expect, test } from "bun:test";
import { Either, Option, Schema } from "effect";
import {
  byName,
  CREATABLE_KINDS,
  codeOfKind,
  isCreatable,
  kindWithCode,
  type LinkedPullZone,
  LinkedPullZoneId,
  linkedZoneOf,
  pullZoneNamed,
  pullZoneOf,
  ScriptId,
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

describe("the pull zone of a script", () => {
  const zone = (id: number, name: string): LinkedPullZone => ({
    id: LinkedPullZoneId.make(id),
    name,
    hostname: `${name}.b-cdn.test`,
  });
  const script = (...pullZones: LinkedPullZone[]) => ({
    id: ScriptId.make(42),
    pullZones,
  });
  const first = zone(11, "first");
  const second = zone(12, "second");

  test.each([
    ["no zone: none", [], Option.none()],
    ["one zone: that one", [first], Option.some(first)],
    [
      "several: the first, in the order answered",
      [second, first],
      Option.some(second),
    ],
    [
      "several: the first, where pullZoneOf answers none of them",
      [first, second],
      Option.some(first),
    ],
  ] as const)("the zone linked to a script just created, %s", (_name, zones, expected) => {
    expect(linkedZoneOf({ pullZones: zones })).toEqual(expected);
  });

  test("a script's only zone is the one, with nothing chosen", () => {
    expect(pullZoneOf(script(first), Option.none())).toEqual(
      Either.right(first),
    );
  });

  test("the zone chosen among several is the one, whichever it is", () => {
    expect(pullZoneOf(script(first, second), Option.some(12))).toEqual(
      Either.right(second),
    );
    expect(pullZoneOf(script(first, second), Option.some(11))).toEqual(
      Either.right(first),
    );
  });

  test("no zone and nothing chosen: NoLinkedPullZone, naming the script", () => {
    expect(
      Either.getOrThrow(Either.flip(pullZoneOf(script(), Option.none()))),
    ).toMatchObject({ _tag: "NoLinkedPullZone", script: 42 });
  });

  test("several zones and nothing chosen: AmbiguousPullZone, with each zone's id and name in order", () => {
    expect(
      Either.getOrThrow(
        Either.flip(pullZoneOf(script(second, first), Option.none())),
      ),
    ).toMatchObject({
      _tag: "AmbiguousPullZone",
      script: 42,
      zones: [
        { id: 12, name: "second" },
        { id: 11, name: "first" },
      ],
    });
  });

  for (const chosen of [13, 0, -11, 11.5, Number.NaN]) {
    test(`${chosen} chosen is not one of the script's zones: PullZoneNotLinked, with what was given`, () => {
      const refused = Either.getOrThrow(
        Either.flip(pullZoneOf(script(first, second), Option.some(chosen))),
      );
      expect(refused._tag).toBe("PullZoneNotLinked");
      expect(refused).toHaveProperty("script", ScriptId.make(42));
      expect(refused).toHaveProperty("chosen", chosen);
    });
  }

  test("a choice is checked before the count: a zone that is not the script's is said of a script with none, and of one with one", () => {
    for (const held of [script(), script(first)]) {
      expect(
        Either.getOrThrow(Either.flip(pullZoneOf(held, Option.some(99))))._tag,
      ).toBe("PullZoneNotLinked");
    }
  });
});

describe("a pull zone's name", () => {
  test("an empty name, like none, is no name: the API names the zone", () => {
    expect(pullZoneNamed(undefined)).toEqual({ name: Option.none() });
    expect(pullZoneNamed("")).toEqual({ name: Option.none() });
    expect(pullZoneNamed("custom-zone")).toEqual({
      name: Option.some("custom-zone"),
    });
  });
});
