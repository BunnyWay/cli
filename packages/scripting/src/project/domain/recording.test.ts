import { describe, expect, test } from "bun:test";
import { Either, Option } from "effect";
import {
  type ListedZone,
  RecordedZoneId,
  type RecordZoneEntry,
  type RecordZoneId,
  recordableZoneName,
  recordedZoneIdFrom,
  type ZoneRecording,
  type ZoneRecordingRefusal,
  type ZonesIn,
  zoneRecordingChange,
} from "./recording.ts";

// The format here is the test's own and has nothing of `bunny.jsonc`: a text lists a zone by a line `zone=<id>:<name>`, either part left out, and takes an edit when it holds the word `takes`. The rule knows no format, only the functions it is handed.
const LINE = /^zone=(\d*):(.*)$/;
const zonesIn: ZonesIn = (text) =>
  text.split("\n").flatMap((line): ListedZone[] => {
    const found = LINE.exec(line);
    if (found === null) return [];
    return [
      {
        id:
          found[1] === ""
            ? Option.none()
            : recordedZoneIdFrom(Number(found[1])),
        name: found[2] === "" ? Option.none() : Option.some(found[2] ?? ""),
      },
    ];
  });
const entry: RecordZoneEntry = (text, zone) =>
  text.includes("takes")
    ? Option.some(
        `${text}\nzone=${zone.id}:${Option.getOrElse(zone.name, () => "")}`,
      )
    : Option.none();
const fill: RecordZoneId = (text, at, id) => {
  if (!text.includes("takes")) return Option.none();
  let seen = -1;
  return Option.some(
    text
      .split("\n")
      .map((line) => {
        if (!LINE.test(line)) return line;
        seen += 1;
        return seen === at.index ? `zone=${id}:${at.name}` : line;
      })
      .join("\n"),
  );
};

const ID = RecordedZoneId.make(4242);
const NAMED = { id: ID, name: Option.some("my-zone") };
const BARE = { id: ID, name: Option.none<string>() };
const CHANGED: ZoneRecordingRefusal = { kind: "changed" };

describe("zoneRecordingChange: a new entry", () => {
  const how: ZoneRecording = { kind: "entry", edit: entry, zonesIn };
  const rows: ReadonlyArray<
    readonly [
      string,
      string,
      typeof NAMED,
      Either.Either<string, ZoneRecordingRefusal>,
    ]
  > = [
    [
      "a text that lists none takes the zone, with its name",
      "takes",
      NAMED,
      Either.right("takes\nzone=4242:my-zone"),
    ],
    [
      "with no name, the id alone",
      "takes",
      BARE,
      Either.right("takes\nzone=4242:"),
    ],
    [
      "a list that now has an entry with an id: changed, and nothing is appended",
      "takes\nzone=7:other",
      NAMED,
      Either.left(CHANGED),
    ],
    [
      "a list that now has an entry with a name alone: changed",
      "takes\nzone=:other",
      NAMED,
      Either.left(CHANGED),
    ],
    [
      "a list that now has this very zone: changed, never has-id",
      "takes\nzone=4242:my-zone",
      NAMED,
      Either.left(CHANGED),
    ],
    [
      "a text the edit cannot place the zone in: changed",
      "refuses",
      NAMED,
      Either.left(CHANGED),
    ],
  ];
  test.each(rows)("%s", (_name, text, zone, expected) => {
    expect(zoneRecordingChange(how, zone)(text)).toEqual(expected);
  });

  test("an edit that throws, and a reader of the list that throws: changed, never a throw", () => {
    const thrown = () => {
      throw new Error("a defect of what was handed in");
    };
    expect(
      zoneRecordingChange(
        { kind: "entry", edit: thrown, zonesIn },
        NAMED,
      )("takes"),
    ).toEqual(Either.left(CHANGED));
    expect(
      zoneRecordingChange(
        { kind: "entry", edit: entry, zonesIn: thrown },
        NAMED,
      )("takes"),
    ).toEqual(Either.left(CHANGED));
  });

  test("the edit is not asked when the list has entries, whatever it would answer", () => {
    let asked = 0;
    const counting: RecordZoneEntry = (text, zone) => {
      asked += 1;
      return entry(text, zone);
    };
    zoneRecordingChange(
      { kind: "entry", edit: counting, zonesIn },
      NAMED,
    )("takes\nzone=7:");
    expect(asked).toBe(0);
    // Control: it is asked of a text that lists none.
    zoneRecordingChange(
      { kind: "entry", edit: counting, zonesIn },
      NAMED,
    )("takes");
    expect(asked).toBe(1);
  });
});

describe("zoneRecordingChange: an entry to fill", () => {
  const how = (index: number, name = "my-zone"): ZoneRecording => ({
    kind: "fill",
    index,
    name,
    edit: fill,
    zonesIn,
  });
  const rows: ReadonlyArray<
    readonly [
      string,
      string,
      number,
      Either.Either<string, ZoneRecordingRefusal>,
    ]
  > = [
    [
      "the entry holds the name read and no id: it takes the id",
      "takes\nzone=:my-zone",
      0,
      Either.right("takes\nzone=4242:my-zone"),
    ],
    [
      "the second entry is the one filled, and the first is as it was",
      "takes\nzone=7:first\nzone=:my-zone",
      1,
      Either.right("takes\nzone=7:first\nzone=4242:my-zone"),
    ],
    [
      "the entry has an id now: has-id, with the id found, and it is not overwritten",
      "takes\nzone=9:my-zone",
      0,
      Either.left({ kind: "has-id", found: RecordedZoneId.make(9) }),
    ],
    [
      "the entry has this very id now: has-id all the same",
      "takes\nzone=4242:my-zone",
      0,
      Either.left({ kind: "has-id", found: ID }),
    ],
    [
      "the entry holds another name now: changed",
      "takes\nzone=:other",
      0,
      Either.left(CHANGED),
    ],
    [
      "the entry holds another name and an id: changed, since it is not the entry that was read",
      "takes\nzone=9:other",
      0,
      Either.left(CHANGED),
    ],
    [
      "the entry holds no name now: changed",
      "takes\nzone=9:",
      0,
      Either.left(CHANGED),
    ],
    [
      "the name is at another index now: changed",
      "takes\nzone=7:first\nzone=:my-zone",
      0,
      Either.left(CHANGED),
    ],
    [
      "no entry at the index: changed",
      "takes\nzone=:my-zone",
      1,
      Either.left(CHANGED),
    ],
    ["the list is empty now: changed", "takes", 0, Either.left(CHANGED)],
    [
      "a text the edit cannot place the id in: changed",
      "refuses\nzone=:my-zone",
      0,
      Either.left(CHANGED),
    ],
  ];
  test.each(rows)("%s", (_name, text, index, expected) => {
    expect(zoneRecordingChange(how(index), NAMED)(text)).toEqual(expected);
  });

  test("the name handed in with the id is not what is compared or written: the entry keeps the name that was read", () => {
    expect(
      zoneRecordingChange(how(0), {
        id: ID,
        name: Option.some("what the API calls it"),
      })("takes\nzone=:my-zone"),
    ).toEqual(Either.right("takes\nzone=4242:my-zone"));
  });

  test("an edit that throws: changed, never a throw", () => {
    expect(
      zoneRecordingChange(
        {
          kind: "fill",
          index: 0,
          name: "my-zone",
          edit: () => {
            throw new Error("a defect of the edit");
          },
          zonesIn,
        },
        NAMED,
      )("takes\nzone=:my-zone"),
    ).toEqual(Either.left(CHANGED));
  });
});

describe("recordableZoneName: what of a zone's name is written into the file", () => {
  const code = (point: number) => String.fromCodePoint(point);
  test.each([
    ["a plain name", "my-script"],
    ["spaces, quotes and a backslash", 'a "b" \\ c'],
    ["text that is not ASCII", "café 日本"],
    ["exactly 60 characters", "a".repeat(60)],
    ["60 characters of two code units each", "😀".repeat(60)],
  ])("written as it is: %s", (_name, name) => {
    expect(recordableZoneName(name)).toEqual(Option.some(name));
  });

  test.each([
    ["an empty name", ""],
    ["61 characters", "a".repeat(61)],
    ["a line break", "a\nb"],
    ["a tab", "a\tb"],
    ["an escape character", `a${code(0x1b)}[2Kb`],
    ["a delete character", `a${code(0x7f)}b`],
    ["a zero-width space", `a${code(0x200b)}b`],
    ["a mark that overrides the direction of text", `a${code(0x202e)}b`],
    ["a line separator", `a${code(0x2028)}b`],
    ["a byte-order mark", `${code(0xfeff)}a`],
    ["a tag character", `a${code(0xe0041)}`],
  ])("not written: %s", (_name, name) => {
    expect(recordableZoneName(name)).toEqual(Option.none());
  });
});

describe("recordedZoneIdFrom", () => {
  test("a positive whole number is one; nothing else is", () => {
    expect(recordedZoneIdFrom(4242)).toEqual(Option.some(ID));
    for (const value of [0, -1, 1.5, Number.NaN, 2 ** 60]) {
      expect(recordedZoneIdFrom(value)).toEqual(Option.none());
    }
  });
});
