import { describe, expect, test } from "bun:test";
import { Either, Option } from "effect";
import { type CreatableKind, ScriptId } from "../../script/domain/script.ts";
import {
  configured,
  type FormatWhy,
  PROJECT_FORMAT,
} from "../../testing/project-format.ts";
import { type ConfiguredName, configuredNameFrom } from "./deploy-target.ts";
import type { LinkRefusal } from "./link.ts";
import {
  type CreatedKeysIn,
  type CreationFacts,
  type CreationPlan,
  type CreationRecordRefusal,
  type CreationRefusal,
  type CreationWritten,
  creationFileText,
  creationRecord,
  creationRecordChange,
  type ExistingFacts,
  type ExistingRecordRefusal,
  existingRecord,
  type FileHere,
  type FileHereRead,
  type KindGiven,
  keptFate,
  type LinkThatCounts,
  type ListedZone,
  type ProjectChangeRefusal,
  type ProjectFacts,
  type ProjectRefusal,
  projectKind,
  projectRecord,
  projectRecordChange,
  type RecordCreated,
  RecordedZoneId,
  type RecordZoneEntry,
  type RecordZoneId,
  recordableZoneName,
  recordedZoneIdFrom,
  refusalAtWrite,
  type TemplateRecords,
  type VersionHere,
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

describe("creationRecord: whether and how create records here", () => {
  // The caller's own reason and its own handle on the file: the rule carries both and reads neither.
  type Why = "unreadable" | "blank" | "not-json" | "section";
  type File = "the file here";
  const FILE: File = "the file here";
  const named = (name: string): ConfiguredName =>
    Either.getOrThrow(configuredNameFrom(name));
  const SEVEN = ScriptId.make(7);

  const ABSENT: FileHere<Why, File> = { kind: "absent" };
  const BROKEN: FileHere<Why, File> = { kind: "unusable", why: "not-json" };
  const INVALID: FileHere<Why, File> = {
    kind: "section-invalid",
    why: "section",
  };
  const noSection = (version: VersionHere): FileHere<Why, File> => ({
    kind: "no-section",
    file: FILE,
    version,
  });
  const section = (
    given: {
      readonly id?: number;
      readonly name?: string;
      readonly type?: CreatableKind;
      readonly listed?: ReadonlyArray<unknown>;
    } = {},
  ): FileHere<Why, File> => ({
    kind: "section",
    file: FILE,
    id: Option.map(Option.fromNullable(given.id), ScriptId.make),
    name: Option.map(Option.fromNullable(given.name), named),
    type: Option.fromNullable(given.type),
    listed: given.listed ?? [],
  });

  const NO_LINK: LinkThatCounts = { kind: "none" };
  const UNPLAIN: LinkRefusal = { kind: "not-plain", why: "link" };
  const UNREADABLE: LinkThatCounts = { kind: "unusable", reason: UNPLAIN };
  const link = (text: string, beside = true): LinkThatCounts => ({
    kind: "read",
    text,
    beside,
  });
  const TO_SEVEN = link(`{"id":7,"name":"other","scriptType":1}`);
  const KIND_ONLY = link(`{"scriptType":2}`);

  const facts = (
    file: FileHere<Why, File>,
    counted: LinkThatCounts = NO_LINK,
    given: { readonly name?: string; readonly kind?: CreatableKind } = {},
  ): CreationFacts<Why, File> => ({
    file,
    link: counted,
    given: {
      name: Option.fromNullable(given.name),
      kind: Option.fromNullable(given.kind),
    },
    directoryName: "the-directory",
  });
  const refused = (reason: CreationRefusal<Why>) => Either.left(reason);
  /** A writable answer, compared apart from the function it carries for a list that has entries. */
  const plan = (answer: ReturnType<typeof creationRecord<Why, File>>) => {
    const { linked, ...rest } = Either.getOrThrow(answer);
    return { ...rest, linked: linked.kind };
  };
  const DEFAULTS = {
    name: { value: "the-directory", from: "directory" },
    kind: Option.none(),
    keys: { name: true, type: true },
    kept: { name: Option.none(), type: Option.none() },
    linked: "record",
    linkBeside: false,
  } as const;

  describe("each row, true alone", () => {
    test("the file here cannot say whether it has a section: unusable, with the caller's reason", () => {
      for (const why of ["unreadable", "blank", "not-json"] as const) {
        expect(creationRecord(facts({ kind: "unusable", why }))).toEqual(
          refused({ kind: "unusable", why }),
        );
      }
    });

    test("the link that counts cannot be read: link-unusable, with its reason", () => {
      expect(creationRecord(facts(ABSENT, UNREADABLE))).toEqual(
        refused({ kind: "link-unusable", reason: UNPLAIN }),
      );
      const code: LinkRefusal = { kind: "unavailable", code: "EISDIR" };
      expect(
        creationRecord(facts(ABSENT, { kind: "unusable", reason: code })),
      ).toEqual(refused({ kind: "link-unusable", reason: code }));
    });

    test("the link that counts names a script: linked-elsewhere, with the id and nothing else of the link", () => {
      expect(creationRecord(facts(ABSENT, TO_SEVEN))).toEqual(
        refused({ kind: "linked-elsewhere", id: SEVEN }),
      );
      // An id written as text of digits is that script, as every other command reads it.
      expect(creationRecord(facts(ABSENT, link(`{"id":"1003"}`)))).toEqual(
        refused({ kind: "linked-elsewhere", id: ScriptId.make(1003) }),
      );
    });

    test("a section that does not decode: unusable, with the caller's reason", () => {
      expect(creationRecord(facts(INVALID))).toEqual(
        refused({ kind: "unusable", why: "section" }),
      );
    });

    test("a section with an id: names-a-script", () => {
      expect(creationRecord(facts(section({ id: 7 })))).toEqual(
        refused({ kind: "names-a-script", id: SEVEN }),
      );
    });

    const versions: ReadonlyArray<
      readonly [string, VersionHere, Option.Option<unknown>]
    > = [
      ["missing", "missing", Option.none()],
      ["unknown text", { unknown: "1999-01-01" }, Option.some("1999-01-01")],
      ["a number", { unknown: 2 }, Option.some(2)],
      ["null", { unknown: null }, Option.some(null)],
    ];
    test.each(
      versions,
    )("no section and a version that is %s: version, with what was found", (_name, version, found) => {
      expect(creationRecord(facts(noSection(version)))).toEqual(
        refused({ kind: "version", found }),
      );
    });

    test("no section and a known version: add-section, on the file handed in", () => {
      expect(plan(creationRecord(facts(noSection("known"))))).toEqual({
        target: { row: "add-section", file: FILE },
        ...DEFAULTS,
      });
    });

    test("a section with no id: fill-section, on the file handed in", () => {
      expect(plan(creationRecord(facts(section())))).toEqual({
        target: { row: "fill-section", file: FILE },
        ...DEFAULTS,
      });
    });

    test("no file here: new-file", () => {
      expect(plan(creationRecord(facts(ABSENT)))).toEqual({
        target: { row: "new-file" },
        ...DEFAULTS,
      });
    });
  });

  describe("two rows true at once: the first of the table answers", () => {
    const rows: ReadonlyArray<
      readonly [
        string,
        FileHere<Why, File>,
        LinkThatCounts,
        CreationRefusal<Why>,
      ]
    > = [
      [
        "a file that cannot say and a link that cannot be read: the file's own row, and no link is looked at",
        BROKEN,
        UNREADABLE,
        { kind: "unusable", why: "not-json" },
      ],
      [
        "a file that cannot say and a link that names a script",
        BROKEN,
        TO_SEVEN,
        { kind: "unusable", why: "not-json" },
      ],
      [
        "a link that cannot be read beside a section that does not decode",
        INVALID,
        UNREADABLE,
        { kind: "link-unusable", reason: UNPLAIN },
      ],
      [
        "a link that cannot be read beside a section with an id",
        section({ id: 9 }),
        UNREADABLE,
        { kind: "link-unusable", reason: UNPLAIN },
      ],
      [
        "a link that cannot be read and no usable version",
        noSection("missing"),
        UNREADABLE,
        { kind: "link-unusable", reason: UNPLAIN },
      ],
      [
        "a link that names a script beside a section that does not decode",
        INVALID,
        TO_SEVEN,
        { kind: "linked-elsewhere", id: SEVEN },
      ],
      [
        "a link that names a script beside a section with an id: the link's script, not the section's",
        section({ id: 9 }),
        TO_SEVEN,
        { kind: "linked-elsewhere", id: SEVEN },
      ],
      [
        "a link that names a script and no usable version",
        noSection({ unknown: "x" }),
        TO_SEVEN,
        { kind: "linked-elsewhere", id: SEVEN },
      ],
      [
        "a link that names a script beside a file that could take a section",
        noSection("known"),
        TO_SEVEN,
        { kind: "linked-elsewhere", id: SEVEN },
      ],
      [
        "a link that names a script beside a section that could be filled",
        section(),
        TO_SEVEN,
        { kind: "linked-elsewhere", id: SEVEN },
      ],
      [
        "a link that names a script and no file here",
        ABSENT,
        TO_SEVEN,
        { kind: "linked-elsewhere", id: SEVEN },
      ],
      [
        "a section that does not decode is said before anything of its keys",
        INVALID,
        KIND_ONLY,
        { kind: "unusable", why: "section" },
      ],
    ];
    test.each(rows)("%s", (_name, file, counted, expected) => {
      expect(creationRecord(facts(file, counted))).toEqual(refused(expected));
      // Whatever the flags give: a refusal is the directory's.
      expect(
        creationRecord(
          facts(file, counted, { name: "given", kind: "middleware" }),
        ),
      ).toEqual(refused(expected));
    });
  });

  describe("a link that names no script refuses nothing", () => {
    test.each([
      ["the kind alone, as init writes it", `{"scriptType":1}`],
      ["not JSON", "not json"],
      ["null", "null"],
      ["a list", "[]"],
      ["an empty object", "{}"],
      ["an id that is no script's", `{"id":"abc"}`],
      // A limit, recorded: this form of an id is not one `linkedScriptId` takes, so the link reads as naming no script, and is removed after the write.
      ["an id of digits with a leading zero", `{"id":"007"}`],
      ["an id of 0", `{"id":0}`],
    ])("%s", (_name, text) => {
      for (const file of [ABSENT, noSection("known"), section()]) {
        expect(Either.isRight(creationRecord(facts(file, link(text))))).toBe(
          true,
        );
      }
    });
  });

  describe("the kind to create, as a full cross: the flag, then the section's type, then the kind the link remembers", () => {
    // flag, section's type, link's kind -> the kind and what gave it.
    const F = "standalone";
    const S = "middleware";
    const rows: ReadonlyArray<
      readonly [
        flag: CreatableKind | undefined,
        section: CreatableKind | undefined,
        link: 1 | 2 | undefined,
        expected: CreationPlan<File>["kind"],
      ]
    > = [
      [F, S, 1, Option.some({ value: "standalone", from: "given" })],
      [F, S, undefined, Option.some({ value: "standalone", from: "given" })],
      [F, undefined, 2, Option.some({ value: "standalone", from: "given" })],
      [
        F,
        undefined,
        undefined,
        Option.some({ value: "standalone", from: "given" }),
      ],
      [undefined, S, 1, Option.some({ value: "middleware", from: "section" })],
      [
        undefined,
        S,
        undefined,
        Option.some({ value: "middleware", from: "section" }),
      ],
      [
        undefined,
        undefined,
        2,
        Option.some({ value: "middleware", from: "link" }),
      ],
      [
        undefined,
        undefined,
        1,
        Option.some({ value: "standalone", from: "link" }),
      ],
      [undefined, undefined, undefined, Option.none()],
    ];
    test.each(
      rows,
    )("flag %p, section %p, link %p", (flag, type, remembered, expected) => {
      const counted =
        remembered === undefined
          ? NO_LINK
          : link(`{"scriptType":${remembered}}`);
      const given = flag === undefined ? {} : { kind: flag };
      const answer = creationRecord(
        facts(section(type === undefined ? {} : { type }), counted, given),
      );
      expect(Either.getOrThrow(answer).kind).toEqual(expected);
    });

    test.each([
      ["a file with no section", noSection("known")],
      ["no file", ABSENT],
    ])("%s has no type of its own: the flag, then the link's kind", (_name, file) => {
      const kindOf = (counted: LinkThatCounts, kind?: CreatableKind) =>
        Either.getOrThrow(
          creationRecord(
            facts(file, counted, kind === undefined ? {} : { kind }),
          ),
        ).kind;
      expect(kindOf(KIND_ONLY, "standalone")).toEqual(
        Option.some({ value: "standalone", from: "given" }),
      );
      expect(kindOf(KIND_ONLY)).toEqual(
        Option.some({ value: "middleware", from: "link" }),
      );
      expect(kindOf(NO_LINK)).toEqual(Option.none());
    });

    test("a link's kind the API has no creatable script for is no kind", () => {
      for (const text of [
        `{"scriptType":0}`,
        `{"scriptType":"1"}`,
        `{"scriptType":3}`,
      ]) {
        expect(
          Either.getOrThrow(creationRecord(facts(ABSENT, link(text)))).kind,
        ).toEqual(Option.none());
      }
    });
  });

  describe("the name to create under, as a full cross: the flag, then the section's name, then the directory's", () => {
    const rows: ReadonlyArray<
      readonly [
        flag: string | undefined,
        section: string | undefined,
        expected: CreationPlan<File>["name"],
      ]
    > = [
      ["flagged", "sectioned", { value: "flagged", from: "given" }],
      ["flagged", undefined, { value: "flagged", from: "given" }],
      [undefined, "sectioned", { value: "sectioned", from: "section" }],
      [undefined, undefined, { value: "the-directory", from: "directory" }],
    ];
    test.each(rows)("flag %p, section %p", (flag, name, expected) => {
      const answer = creationRecord(
        facts(
          section(name === undefined ? {} : { name }),
          NO_LINK,
          flag === undefined ? {} : { name: flag },
        ),
      );
      expect(Either.getOrThrow(answer).name).toEqual(expected);
    });

    test("a file with no section and no file have no name of their own: the flag, then the directory's", () => {
      for (const file of [noSection("known"), ABSENT]) {
        const nameOf = (name?: string) =>
          Either.getOrThrow(
            creationRecord(
              facts(file, NO_LINK, name === undefined ? {} : { name }),
            ),
          ).name;
        expect(nameOf("flagged")).toEqual({ value: "flagged", from: "given" });
        expect(nameOf()).toEqual({ value: "the-directory", from: "directory" });
      }
    });

    test("the link's name is never the script's: a link that names no script and holds a name gives none", () => {
      expect(
        Either.getOrThrow(
          creationRecord(facts(ABSENT, link(`{"name":"from-the-link"}`))),
        ).name,
      ).toEqual({ value: "the-directory", from: "directory" });
    });
  });

  describe("the keys to write: what the section has is kept", () => {
    const rows: ReadonlyArray<
      readonly [string | undefined, CreatableKind | undefined]
    > = [
      [undefined, undefined],
      ["theirs", undefined],
      [undefined, "middleware"],
      ["theirs", "middleware"],
    ];
    test.each(rows)("a section with name %p and type %p", (name, type) => {
      const answer = Either.getOrThrow(
        creationRecord(
          facts(
            section({
              ...(name === undefined ? {} : { name }),
              ...(type === undefined ? {} : { type }),
            }),
            NO_LINK,
            // The flags decide what is created, never what is written over.
            { name: "flagged", kind: "standalone" },
          ),
        ),
      );
      expect(answer.keys).toEqual({
        name: name === undefined,
        type: type === undefined,
      });
      expect(answer.kept).toEqual({
        name: Option.map(Option.fromNullable(name), named),
        type: Option.fromNullable(type),
      });
    });
  });

  describe("the linked zone: zonesOfRun's answer for a run that creates", () => {
    test("a list that is absent or empty: record", () => {
      for (const file of [
        ABSENT,
        noSection("known"),
        section(),
        section({ listed: [] }),
      ]) {
        expect(Either.getOrThrow(creationRecord(facts(file))).linked).toEqual({
          kind: "record",
        });
      }
    });

    test("a list that has entries: leave, and what is said of the zone once the creation has answered", () => {
      const { linked } = Either.getOrThrow(
        creationRecord(facts(section({ listed: [{ id: 4 }] }))),
      );
      if (linked.kind !== "leave") throw new Error(linked.kind);
      expect(linked.after(Option.some("zone"))).toEqual({
        kind: "left-alone",
        zone: "zone",
      });
      expect(linked.after(Option.none())).toEqual({ kind: "nothing" });
    });
  });
});

describe("existingRecord: whether and how link records an existing script here", () => {
  // The caller's own reason and its own handle on the file: the rule carries both and reads neither.
  type Why = "unreadable" | "blank" | "not-json" | "section";
  type File = "the file here";
  const FILE: File = "the file here";
  const named = (name: string): ConfiguredName =>
    Either.getOrThrow(configuredNameFrom(name));
  const SEVEN = ScriptId.make(7);
  const EIGHT = ScriptId.make(8);

  const ABSENT: FileHereRead<Why, File> = { kind: "absent" };
  const noSection = (version: VersionHere): FileHereRead<Why, File> => ({
    kind: "no-section",
    file: FILE,
    version,
  });
  const section = (
    given: {
      readonly id?: number;
      readonly name?: string;
      readonly type?: CreatableKind;
    } = {},
  ): FileHereRead<Why, File> => ({
    kind: "section",
    file: FILE,
    id: Option.map(Option.fromNullable(given.id), ScriptId.make),
    name: Option.map(Option.fromNullable(given.name), named),
    type: Option.fromNullable(given.type),
    listed: [],
  });
  const facts = (
    file: FileHereRead<Why, File>,
    given: Option.Option<ScriptId>,
  ): ExistingFacts<Why, File> => ({ file, given });
  const refused = (reason: ExistingRecordRefusal<Why>) => Either.left(reason);
  const BOTH = { name: true, type: true };
  const NOTHING_KEPT = { name: Option.none(), type: Option.none() };

  test("one row per kind of file here, with no id given, the same id and another", () => {
    const files: ReadonlyArray<readonly [string, FileHereRead<Why, File>]> = [
      ["unusable", { kind: "unusable", why: "blank" }],
      ["section-invalid", { kind: "section-invalid", why: "section" }],
      ["section with id 7", section({ id: 7 })],
      ["section with no id", section()],
      ["no section, version missing", noSection("missing")],
      ["no section, version unknown", noSection({ unknown: "2999-01-01" })],
      ["no section, version known", noSection("known")],
      ["absent", ABSENT],
    ];
    const givens = [
      ["none given", Option.none()],
      ["7 given", Option.some(SEVEN)],
      ["8 given", Option.some(EIGHT)],
    ] as const;
    const table = files.flatMap(([file, here]) =>
      givens.map(([given, id]) => [
        file,
        given,
        existingRecord(facts(here, id)),
      ]),
    );
    const fill = Either.right({
      target: { row: "fill-section", file: FILE },
      keys: BOTH,
      kept: NOTHING_KEPT,
    });
    const add = Either.right({
      target: { row: "add-section", file: FILE },
      keys: BOTH,
      kept: NOTHING_KEPT,
    });
    const fresh = Either.right({
      target: { row: "new-file" },
      keys: BOTH,
      kept: NOTHING_KEPT,
    });
    const blank = refused({ kind: "unusable", why: "blank" });
    const invalid = refused({ kind: "unusable", why: "section" });
    const namesSeven = refused({ kind: "names-a-script", id: SEVEN });
    const missing = refused({ kind: "version", found: Option.none() });
    const unknown = refused({
      kind: "version",
      found: Option.some("2999-01-01"),
    });
    expect<unknown>(table).toEqual([
      ["unusable", "none given", blank],
      ["unusable", "7 given", blank],
      ["unusable", "8 given", blank],
      ["section-invalid", "none given", invalid],
      ["section-invalid", "7 given", invalid],
      ["section-invalid", "8 given", invalid],
      ["section with id 7", "none given", namesSeven],
      [
        "section with id 7",
        "7 given",
        Either.right({
          target: { row: "already", file: FILE, id: SEVEN },
          keys: BOTH,
          kept: NOTHING_KEPT,
        }),
      ],
      ["section with id 7", "8 given", namesSeven],
      ["section with no id", "none given", fill],
      ["section with no id", "7 given", fill],
      ["section with no id", "8 given", fill],
      ["no section, version missing", "none given", missing],
      ["no section, version missing", "7 given", missing],
      ["no section, version missing", "8 given", missing],
      ["no section, version unknown", "none given", unknown],
      ["no section, version unknown", "7 given", unknown],
      ["no section, version unknown", "8 given", unknown],
      ["no section, version known", "none given", add],
      ["no section, version known", "7 given", add],
      ["no section, version known", "8 given", add],
      ["absent", "none given", fresh],
      ["absent", "7 given", fresh],
      ["absent", "8 given", fresh],
    ]);
  });

  test("a section with an id and none given is refused, never already", () => {
    for (const id of [7, 8]) {
      expect(existingRecord(facts(section({ id }), Option.none()))).toEqual(
        refused({ kind: "names-a-script", id: ScriptId.make(id) }),
      );
    }
  });

  test("keys and kept for a section with no id, with neither, a name, a type, both", () => {
    const rows = [
      [{}, { name: true, type: true }, NOTHING_KEPT],
      [
        { name: "site" },
        { name: false, type: true },
        { name: Option.some(named("site")), type: Option.none() },
      ],
      [
        { type: "middleware" as const },
        { name: true, type: false },
        { name: Option.none(), type: Option.some("middleware") },
      ],
      [
        { name: "site", type: "middleware" as const },
        { name: false, type: false },
        {
          name: Option.some(named("site")),
          type: Option.some("middleware"),
        },
      ],
    ] as const;
    for (const [held, keys, kept] of rows) {
      expect<unknown>(
        existingRecord(facts(section(held), Option.some(SEVEN))),
      ).toEqual(
        Either.right({
          target: { row: "fill-section", file: FILE },
          keys,
          kept,
        }),
      );
    }
  });

  test("when two rows are true, the earlier one answers", () => {
    // A section with an id that is the one given, and that names a type: already, the type kept, nothing refused for the id.
    expect(
      existingRecord(
        facts(section({ id: 7, type: "standalone" }), Option.some(SEVEN)),
      ),
    ).toEqual(
      Either.right({
        target: { row: "already", file: FILE, id: SEVEN },
        keys: { name: true, type: false },
        kept: { name: Option.none(), type: Option.some("standalone") },
      }),
    );
    // A section that does not decode is unusable, whatever id is given: the id it may hold is not known.
    expect(
      existingRecord(
        facts({ kind: "section-invalid", why: "section" }, Option.some(SEVEN)),
      ),
    ).toEqual(refused({ kind: "unusable", why: "section" }));
    // A section naming a script is refused before anything of the version beside it is asked: it is a section, never a missing version.
    expect(
      existingRecord(facts(section({ id: 8 }), Option.some(SEVEN))),
    ).toEqual(refused({ kind: "names-a-script", id: EIGHT }));
  });
});

describe("keptFate: a key the section may keep", () => {
  test("kept and the same; kept and another; absent", () => {
    expect(keptFate(Option.some("site"), "site")).toEqual(
      Option.some({ kind: "kept", value: "site", differs: false }),
    );
    expect(keptFate(Option.some("site"), "shop")).toEqual(
      Option.some({ kind: "kept", value: "site", differs: true }),
    );
    expect(keptFate(Option.none<string>(), "shop")).toEqual(Option.none());
  });
});

describe("creationRecordChange: the one write to a file that exists", () => {
  // The format here is the test's own and has nothing of `bunny.jsonc`: a text has a section when it holds a line `[scripts]`, a key is a line `key=value` (a zone is `zone=<id>:<name>`), and it takes an edit when it holds the word `takes`. The rule knows no format, only the two functions it is handed.
  const keysIn: CreatedKeysIn = (text) => {
    const lines = text.split("\n");
    if (!lines.includes("[scripts]")) return Option.none();
    const id = lines.find((line) => line.startsWith("id="));
    return Option.some({
      id: Option.map(Option.fromNullable(id), (line) =>
        ScriptId.make(Number(line.slice(3))),
      ),
      name: lines.some((line) => line.startsWith("name=")),
      type: lines.some((line) => line.startsWith("type=")),
      zones: lines.filter((line) => line.startsWith("zone=")).length,
    });
  };
  const keyLines = (written: CreationWritten): string[] => [
    `id=${written.id}`,
    ...Option.toArray(Option.map(written.name, (name) => `name=${name}`)),
    ...Option.toArray(Option.map(written.type, (type) => `type=${type}`)),
    ...Option.toArray(
      Option.map(
        written.zone,
        (zone) => `zone=${zone.id}:${Option.getOrElse(zone.name, () => "")}`,
      ),
    ),
  ];
  const edit: RecordCreated = (text, written) =>
    Option.match(text, {
      onNone: () =>
        Option.some(["new", "[scripts]", ...keyLines(written)].join("\n")),
      onSome: (held) =>
        held.includes("takes")
          ? Option.some(
              [
                held,
                ...(held.split("\n").includes("[scripts]")
                  ? []
                  : ["[scripts]"]),
                ...keyLines(written),
              ].join("\n"),
            )
          : Option.none(),
    });
  const how = { edit, keysIn };
  const ID = ScriptId.make(12345);
  const FULL: CreationWritten = {
    id: ID,
    name: Option.some("my-script"),
    type: Option.some("standalone"),
    zone: Option.some({
      id: RecordedZoneId.make(678),
      name: Option.some("my-zone"),
    }),
  };
  const ID_ALONE: CreationWritten = {
    id: ID,
    name: Option.none(),
    type: Option.none(),
    zone: Option.none(),
  };
  /** The text was left as it is, with what the reader said of its list: how many zones it lists, or nothing when the reader found no section or threw. */
  const changed = (
    zones?: number,
  ): Either.Either<string, CreationRecordRefusal> =>
    Either.left({ kind: "changed", zones: Option.fromNullable(zones) });
  const FULL_LINES =
    "id=12345\nname=my-script\ntype=standalone\nzone=678:my-zone";

  describe("a section to add", () => {
    const change = (written: CreationWritten) =>
      creationRecordChange({ row: "add-section", written }, how);
    const rows: ReadonlyArray<
      readonly [
        string,
        string,
        CreationWritten,
        ReturnType<ReturnType<typeof change>>,
      ]
    > = [
      [
        "a text with no section takes it, with exactly the keys written",
        "takes",
        FULL,
        Either.right(`takes\n[scripts]\n${FULL_LINES}`),
      ],
      [
        "the id alone",
        "takes",
        ID_ALONE,
        Either.right("takes\n[scripts]\nid=12345"),
      ],
      [
        "a section appeared, naming no script",
        "takes\n[scripts]",
        FULL,
        changed(0),
      ],
      [
        "a section appeared, naming a script",
        "takes\n[scripts]\nid=9",
        FULL,
        Either.left({ kind: "has-id", found: ScriptId.make(9) }),
      ],
      [
        "a section appeared, naming this very script: not overwritten either",
        "takes\n[scripts]\nid=12345",
        FULL,
        Either.left({ kind: "has-id", found: ID }),
      ],
      ["a text the edit cannot place a section in", "refuses", FULL, changed()],
    ];
    test.each(rows)("%s", (_name, text, written, expected) => {
      expect(change(written)(text)).toEqual(expected);
    });
  });

  describe("a section to fill", () => {
    const change = (written: CreationWritten) =>
      creationRecordChange({ row: "fill-section", written }, how);
    const NO_NAME: CreationWritten = { ...FULL, name: Option.none() };
    const NO_TYPE: CreationWritten = { ...FULL, type: Option.none() };
    const NO_ZONE: CreationWritten = { ...FULL, zone: Option.none() };
    const rows: ReadonlyArray<
      readonly [
        string,
        string,
        CreationWritten,
        ReturnType<ReturnType<typeof change>>,
      ]
    > = [
      [
        "a section that names no script takes exactly the keys written",
        "takes\n[scripts]",
        FULL,
        Either.right(`takes\n[scripts]\n${FULL_LINES}`),
      ],
      [
        "the id alone",
        "takes\n[scripts]",
        ID_ALONE,
        Either.right("takes\n[scripts]\nid=12345"),
      ],
      [
        "the text names a script by now",
        "takes\n[scripts]\nid=9",
        FULL,
        Either.left({ kind: "has-id", found: ScriptId.make(9) }),
      ],
      [
        "the text names this very script by now: not overwritten either",
        "takes\n[scripts]\nid=12345",
        ID_ALONE,
        Either.left({ kind: "has-id", found: ID }),
      ],
      ["the section is gone", "takes", FULL, changed()],
      [
        "it gained a name, and a name was to be written",
        "takes\n[scripts]\nname=theirs",
        FULL,
        changed(0),
      ],
      [
        "control: it has a name, and none was to be written",
        "takes\n[scripts]\nname=theirs",
        NO_NAME,
        Either.right(
          "takes\n[scripts]\nname=theirs\nid=12345\ntype=standalone\nzone=678:my-zone",
        ),
      ],
      [
        "it gained a type, and a type was to be written",
        "takes\n[scripts]\ntype=middleware",
        FULL,
        changed(0),
      ],
      [
        "control: it has a type, and none was to be written",
        "takes\n[scripts]\ntype=middleware",
        NO_TYPE,
        Either.right(
          "takes\n[scripts]\ntype=middleware\nid=12345\nname=my-script\nzone=678:my-zone",
        ),
      ],
      [
        "its list has an entry by now, and a zone was to be written: the refusal says the list has one",
        "takes\n[scripts]\nzone=4:",
        FULL,
        changed(1),
      ],
      [
        "control: its list has entries, and no zone was to be written",
        "takes\n[scripts]\nzone=4:",
        NO_ZONE,
        Either.right(
          "takes\n[scripts]\nzone=4:\nid=12345\nname=my-script\ntype=standalone",
        ),
      ],
      [
        "a text the edit cannot place the keys in",
        "refuses\n[scripts]",
        FULL,
        changed(0),
      ],
    ];
    test.each(rows)("%s", (_name, text, written, expected) => {
      expect(change(written)(text)).toEqual(expected);
    });
  });

  describe("never throws: a rewrite runs it where a throw would be a defect, once the script exists", () => {
    const boom = () => {
      throw new Error("a defect of what was handed in");
    };
    test.each([
      "add-section",
      "fill-section",
    ] as const)("%s: an edit that throws, and a reader that throws, are a text that does not take the keys", (row) => {
      const text = row === "add-section" ? "takes" : "takes\n[scripts]";
      expect(
        creationRecordChange(
          { row, written: FULL },
          { edit: boom, keysIn },
        )(text),
        // What the reader said before the edit threw is still in the answer.
      ).toEqual(row === "add-section" ? changed() : changed(0));
      expect(
        creationRecordChange(
          { row, written: FULL },
          { edit, keysIn: boom },
        )(text),
      ).toEqual(changed());
      // Control: with what does not throw, the same text takes them.
      expect(
        Either.isRight(creationRecordChange({ row, written: FULL }, how)(text)),
      ).toBe(true);
    });

    test("a file made new: the edit's text, or nothing when it gives none or throws", () => {
      expect(creationFileText(ID_ALONE, how)).toEqual(
        Option.some("new\n[scripts]\nid=12345"),
      );
      expect(creationFileText(FULL, { edit: () => Option.none() })).toEqual(
        Option.none(),
      );
      expect(creationFileText(FULL, { edit: boom })).toEqual(Option.none());
    });
  });
});

describe("creationRecord: init's form", () => {
  test("a file that is a link or over the bound is refused before anything else, the link's rows included", () => {
    for (const why of ["link", "too-long"] as const) {
      expect(
        creationRecord({
          file: { kind: "not-plain", why },
          link: { kind: "read", text: `{"id":9}`, beside: true },
          given: { name: Option.some("my-script"), kind: Option.none() },
          directoryName: "my-script",
        }),
      ).toEqual(Either.left({ kind: "not-plain", why }));
    }
  });
});

describe("projectKind: the kind of a new project", () => {
  const S = "standalone" as const;
  const M = "middleware" as const;
  const unread = { read: false } as const;
  const read = (type?: CreatableKind) =>
    ({ read: true, type: Option.fromNullable(type) }) as const;
  // Every origin crossed with the section's `type`: absent, equal, different, and not read.
  const rows: ReadonlyArray<
    readonly [
      string,
      KindGiven,
      ReturnType<typeof read> | typeof unread,
      CreatableKind,
      boolean,
    ]
  > = [
    ["catalogue, no type", { origin: "catalogue", kind: S }, read(), S, false],
    [
      "catalogue, the same type",
      { origin: "catalogue", kind: S },
      read(S),
      S,
      true,
    ],
    [
      "catalogue, another type",
      { origin: "catalogue", kind: S },
      read(M),
      S,
      false,
    ],
    ["catalogue, not read", { origin: "catalogue", kind: M }, unread, M, false],
    [
      "--type, no type",
      { origin: "custom", kind: Option.some(M) },
      read(),
      M,
      false,
    ],
    [
      "--type, the same",
      { origin: "custom", kind: Option.some(M) },
      read(M),
      M,
      true,
    ],
    [
      "--type, another",
      { origin: "custom", kind: Option.some(S) },
      read(M),
      S,
      false,
    ],
    [
      "--type, not read",
      { origin: "custom", kind: Option.some(M) },
      unread,
      M,
      false,
    ],
    [
      "no --type, no type: standalone",
      { origin: "custom", kind: Option.none() },
      read(),
      S,
      false,
    ],
    [
      "no --type, the section's",
      { origin: "custom", kind: Option.none() },
      read(M),
      M,
      true,
    ],
    [
      "no --type, not read: standalone, and not named",
      { origin: "custom", kind: Option.none() },
      unread,
      S,
      false,
    ],
  ];
  test.each(rows)("%s", (_name, given, section, chosen, names) => {
    expect(projectKind(given, section)).toEqual({ chosen, names });
  });
});

describe("projectRecord: the rule of step 7, once", () => {
  const CATALOGUE: KindGiven = { origin: "catalogue", kind: "standalone" };
  const facts = (
    file: ProjectFacts["file"],
    rest: Partial<Omit<ProjectFacts, "file">> = {},
  ): ProjectFacts => ({
    file,
    link: { kind: "none" },
    given: CATALOGUE,
    directoryName: "demo",
    ...rest,
  });
  const text = (...lines: ReadonlyArray<string>) =>
    ({ kind: "text", text: lines.join("\n") }) as const;
  const RECORDS = [
    "[scripts]",
    "id=5",
    "zone=7",
    "binding=z",
    "type=standalone",
  ];
  const refusal = (answer: ReturnType<typeof projectRecord<FormatWhy>>) =>
    Either.getOrThrowWith(Either.flip(answer), () => new Error("not refused"));
  const plan = (answer: ReturnType<typeof projectRecord<FormatWhy>>) =>
    Either.getOrThrowWith(answer, () => new Error("refused"));
  const shape = (refused: ProjectRefusal<FormatWhy>) => ({
    reason: refused.reason.kind,
    yes: Option.isSome(refused.strip),
    held: Option.isSome(refused.held),
    nameStays: refused.nameStays,
  });

  // The literal table: each row, the answer, whether the removals are written first, and whether `held` is known.
  const ROWS: ReadonlyArray<
    readonly [string, ProjectFacts, ReturnType<typeof shape>]
  > = [
    [
      "a symbolic link",
      facts({ kind: "not-plain", why: "link" }),
      {
        reason: "not-plain",
        yes: false,
        held: false,
        nameStays: Option.none(),
      },
    ],
    [
      "over 1 MiB",
      facts({ kind: "not-plain", why: "too-long" }),
      {
        reason: "not-plain",
        yes: false,
        held: false,
        nameStays: Option.none(),
      },
    ],
    [
      "unreadable",
      facts({ kind: "unreadable", code: "EACCES" }),
      { reason: "unusable", yes: false, held: false, nameStays: Option.none() },
    ],
    [
      "cannot say",
      facts(text("broken")),
      { reason: "unusable", yes: false, held: false, nameStays: Option.none() },
    ],
    [
      "scripts not an object",
      facts(text("[scripts]", "not-object")),
      {
        reason: "unusable",
        yes: false,
        held: true,
        nameStays: Option.some(false),
      },
    ],
    [
      "a key twice, an account key held",
      facts(text(...RECORDS, "twice")),
      {
        reason: "records-held",
        yes: false,
        held: true,
        nameStays: Option.some(false),
      },
    ],
    [
      "scripts twice, an account key held",
      facts(text(...RECORDS, "scripts-twice")),
      {
        reason: "records-held",
        yes: false,
        held: true,
        nameStays: Option.some(false),
      },
    ],
    [
      "a key twice, none held, beside a name",
      facts(text("[scripts]", "name=template", "twice")),
      {
        reason: "unusable",
        yes: false,
        held: true,
        nameStays: Option.some(true),
      },
    ],
    [
      "a comment beside an account key, a differing name",
      facts(text(...RECORDS, "name=template", "comment")),
      {
        reason: "records-held",
        yes: false,
        held: true,
        nameStays: Option.some(true),
      },
    ],
    [
      "too deep to walk",
      facts(text(...RECORDS, "deep")),
      {
        reason: "records-held",
        yes: false,
        held: false,
        nameStays: Option.none(),
      },
    ],
    [
      "a defect: the strip answers nothing, an account key held",
      facts(text(...RECORDS, "strip-refuses")),
      {
        reason: "records-not-taken",
        yes: false,
        held: true,
        nameStays: Option.some(false),
      },
    ],
    [
      "a defect: the strip answers nothing, none held",
      facts(text("[scripts]", "strip-refuses")),
      {
        reason: "unchangeable",
        yes: false,
        held: true,
        nameStays: Option.some(false),
      },
    ],
    [
      "the link beside cannot be read",
      facts(text(...RECORDS), {
        link: {
          kind: "unusable",
          reason: { kind: "unavailable", code: "EACCES" },
        },
      }),
      {
        reason: "link-unusable",
        yes: true,
        held: true,
        nameStays: Option.some(false),
      },
    ],
    [
      "the link beside names a script",
      facts(text(...RECORDS), { link: { kind: "read", text: `{"id":9}` } }),
      {
        reason: "linked-elsewhere",
        yes: true,
        held: true,
        nameStays: Option.some(false),
      },
    ],
    [
      "no file, the link beside cannot be read: no file to hold another name",
      facts(
        { kind: "absent" },
        {
          link: {
            kind: "unusable",
            reason: { kind: "unavailable", code: "EACCES" },
          },
        },
      ),
      {
        reason: "link-unusable",
        yes: false,
        held: false,
        nameStays: Option.some(false),
      },
    ],
    [
      "no file, the link beside names a script: no file to hold another name",
      facts({ kind: "absent" }, { link: { kind: "read", text: `{"id":9}` } }),
      {
        reason: "linked-elsewhere",
        yes: false,
        held: false,
        nameStays: Option.some(false),
      },
    ],
    [
      "a comment beside the template's name",
      facts(text(...RECORDS, "name=template", "noted-name")),
      {
        reason: "name-held",
        yes: true,
        held: true,
        nameStays: Option.some(true),
      },
    ],
    [
      "the stripped section does not decode",
      facts(text(...RECORDS, "invalid")),
      {
        reason: "unusable",
        yes: true,
        held: true,
        nameStays: Option.some(false),
      },
    ],
    [
      "no section, no version: the empty set",
      facts(text("version=missing")),
      {
        reason: "version",
        yes: false,
        held: true,
        nameStays: Option.some(false),
      },
    ],
    [
      "no section, an unknown version",
      facts(text("version=2099-01-01")),
      {
        reason: "version",
        yes: false,
        held: true,
        nameStays: Option.some(false),
      },
    ],
  ];
  test.each(ROWS)("refused: %s", (_name, given, expected) => {
    expect(shape(refusal(projectRecord(given, PROJECT_FORMAT)))).toEqual(
      expected,
    );
  });

  test("two answers true at once: the first row answers (a link and a comment: records-held, nothing written; a duplicate and a link: records-held)", () => {
    const link = { kind: "read", text: `{"id":9}` } as const;
    expect(
      refusal(
        projectRecord(
          facts(text(...RECORDS, "comment"), { link }),
          PROJECT_FORMAT,
        ),
      ).reason.kind,
    ).toBe("records-held");
    expect(
      refusal(
        projectRecord(
          facts(text(...RECORDS, "twice"), { link }),
          PROJECT_FORMAT,
        ),
      ).reason.kind,
    ).toBe("records-held");
    // A link and a stripped section that does not decode: the link's row, and the removals are written first.
    expect(
      shape(
        refusal(
          projectRecord(
            facts(text(...RECORDS, "invalid"), { link }),
            PROJECT_FORMAT,
          ),
        ),
      ),
    ).toMatchObject({ reason: "linked-elsewhere", yes: true });
  });

  test("the planned removals name what the strip takes out, the name only when it goes", () => {
    const answer = plan(
      projectRecord(facts(text(...RECORDS, "name=template")), PROJECT_FORMAT),
    );
    expect(answer.row).toBe("fill-section");
    expect(answer.removals).toEqual({
      ids: [5],
      zoneLists: 1,
      zones: 1,
      bindings: ["z"],
      name: Option.some("template"),
    });
    expect(answer.name).toEqual({
      kind: "replaced",
      value: configured("demo"),
      old: "template",
    });
    expect(answer.type).toEqual({
      kind: "kept",
      value: "standalone",
      differs: false,
    });
    expect(answer.record).toEqual({
      name: Option.some(configured("demo")),
      type: Option.none(),
    });
  });

  test("add-section, fill-section and new-file write the name and the type", () => {
    for (const [file, row] of [
      [text("app"), "add-section"],
      [{ kind: "absent" } as const, "new-file"],
      [text("[scripts]"), "fill-section"],
    ] as const) {
      const answer = plan(projectRecord(facts(file), PROJECT_FORMAT));
      expect([row, answer.row, answer.record]).toEqual([
        row,
        row,
        {
          name: Option.some(configured("demo")),
          type: Option.some("standalone"),
        },
      ]);
    }
  });

  test("the name: kept when equal, removed when the directory's cannot be held, left out when there was none", () => {
    expect(
      plan(projectRecord(facts(text("[scripts]", "name=demo")), PROJECT_FORMAT))
        .name,
    ).toEqual({
      kind: "kept",
      value: configured("demo"),
    });
    const invisible = "de​mo";
    expect(
      plan(
        projectRecord(
          facts(text("[scripts]", "name=template"), {
            directoryName: invisible,
          }),
          PROJECT_FORMAT,
        ),
      ).name,
    ).toEqual({ kind: "removed", old: "template", asked: invisible });
    expect(
      plan(
        projectRecord(
          facts({ kind: "absent" }, { directoryName: invisible }),
          PROJECT_FORMAT,
        ),
      ).name,
    ).toEqual({ kind: "left-out", asked: invisible });
  });

  test("a template's name that already is the directory's, with a comment beside it: recorded, the name kept and not refused", () => {
    const answer = plan(
      projectRecord(
        facts(text(...RECORDS, "name=demo", "noted-name")),
        PROJECT_FORMAT,
      ),
    );
    expect(answer.row).toBe("fill-section");
    expect(answer.name).toEqual({ kind: "kept", value: configured("demo") });
    expect(answer.keep).toEqual({ name: Option.some(configured("demo")) });
    expect(answer.removals.name).toEqual(Option.none());
  });

  test("the plan's kind is the kind as the file will say it once written; kindAsFound as it says it before", () => {
    const kinds = (file: ProjectFacts["file"]) => {
      const answer = plan(projectRecord(facts(file), PROJECT_FORMAT));
      return { kind: answer.kind, kindAsFound: answer.kindAsFound };
    };
    // A section with no type: the type is written, so the file names the kind.
    expect(kinds(text("[scripts]"))).toEqual({
      kind: { chosen: "standalone", names: true },
      kindAsFound: { chosen: "standalone", names: false },
    });
    // No file, and no section: likewise.
    expect(kinds({ kind: "absent" })).toEqual({
      kind: { chosen: "standalone", names: true },
      kindAsFound: { chosen: "standalone", names: false },
    });
    expect(kinds(text("app"))).toEqual({
      kind: { chosen: "standalone", names: true },
      kindAsFound: { chosen: "standalone", names: false },
    });
    // A type kept that is the kind: named before and after.
    expect(kinds(text("[scripts]", "type=standalone"))).toEqual({
      kind: { chosen: "standalone", names: true },
      kindAsFound: { chosen: "standalone", names: true },
    });
    // A type kept that is another kind: named neither before nor after.
    expect(kinds(text("[scripts]", "type=middleware"))).toEqual({
      kind: { chosen: "standalone", names: false },
      kindAsFound: { chosen: "standalone", names: false },
    });
  });

  test("the type the template wrote is kept, and differs from the chosen kind or not", () => {
    expect(
      plan(
        projectRecord(
          facts(text("[scripts]", "type=middleware")),
          PROJECT_FORMAT,
        ),
      ).type,
    ).toEqual({ kind: "kept", value: "middleware", differs: true });
  });

  test("a type-only link beside a fill-section that plans nothing: linkBeside, though nothing is to be written", () => {
    const answer = plan(
      projectRecord(
        facts(text("[scripts]", "name=demo", "type=standalone"), {
          link: { kind: "read", text: `{"scriptType":1}` },
        }),
        PROJECT_FORMAT,
      ),
    );
    expect(answer.linkBeside).toBe(true);
    expect(answer.record).toEqual({ name: Option.none(), type: Option.none() });
    expect(answer.removals.ids).toEqual([]);
  });

  test("the kind carried when no fact was gathered: a custom repository without --type is standalone, and not named", () => {
    const custom: KindGiven = { origin: "custom", kind: Option.none() };
    expect(
      refusal(
        projectRecord(
          facts({ kind: "not-plain", why: "link" }, { given: custom }),
          PROJECT_FORMAT,
        ),
      ).projectKind,
    ).toEqual({ chosen: "standalone", names: false });
    // With a section that says middleware, read: its kind, named.
    expect(
      plan(
        projectRecord(
          facts(text("[scripts]", "type=middleware"), { given: custom }),
          PROJECT_FORMAT,
        ),
      ).kind,
    ).toEqual({ chosen: "middleware", names: true });
  });

  test("a reader that throws is the defect row, never a throw", () => {
    const answer = projectRecord(facts(text("[scripts]")), {
      ...PROJECT_FORMAT,
      recordsIn: () => {
        throw new TypeError("a defect");
      },
    });
    expect(refusal(answer).reason).toEqual({
      kind: "unchangeable",
      defect: { kind: "threw", name: "TypeError" },
    });
  });
});

describe("projectRecordChange: the one write of step 7", () => {
  const change = (removalsOnly = false) =>
    projectRecordChange(
      {
        keep: { name: Option.some("demo") },
        record: {
          name: Option.some(configured("demo")),
          type: Option.some("standalone"),
        },
        removalsOnly,
      },
      PROJECT_FORMAT,
    );

  test("the removals, then the insertion, on the text as it is at the write", () => {
    expect(change()("[scripts]\nid=6\nname=template")).toEqual(
      Either.right("[scripts]\nname=demo\ntype=standalone"),
    );
    expect(change(true)("[scripts]\nid=6\nname=template")).toEqual(
      Either.right("[scripts]"),
    );
  });

  test("what the text at the write holds is what `seen` is told: an id written since the gather", () => {
    const seen: unknown[] = [];
    projectRecordChange(
      {
        keep: { name: Option.none() },
        record: { name: Option.none(), type: Option.none() },
        removalsOnly: true,
      },
      PROJECT_FORMAT,
      (held) => seen.push(Option.map(held, (records) => records.ids)),
    )("[scripts]\nid=6");
    expect(seen).toEqual([Option.some([6])]);
  });

  test("a removal refused at the write: records-held, with what blocks it at the write", () => {
    const answer = change()("[scripts]\nid=6\ncomment");
    expect(answer).toMatchObject(Either.left({ kind: "records-held" }));
  });

  test("an insertion refused: insertion", () => {
    expect(change()("[scripts]\nid=6\nno-room")).toEqual(
      Either.left({ kind: "insertion" }),
    );
  });

  test("it never throws: a RangeError is too-deep, a TypeError the defect, claiming nothing about why", () => {
    expect(change()("[scripts]\ndeep-throw")).toEqual(
      Either.left({ kind: "too-deep" }),
    );
    const answer = projectRecordChange(
      {
        keep: { name: Option.none() },
        record: { name: Option.none(), type: Option.none() },
        removalsOnly: false,
      },
      {
        ...PROJECT_FORMAT,
        strip: () => {
          throw new TypeError("a defect");
        },
      },
    )("[scripts]\nid=6");
    expect(answer).toMatchObject(
      Either.left({
        kind: "defect",
        defect: { kind: "threw", name: "TypeError" },
      }),
    );
  });

  test("its post-condition is held by a forged edit that leaves one occurrence, and one that leaves another spelling, both seen by the reader", () => {
    for (const left of ["id=6", "zone=7"]) {
      const forged = projectRecordChange(
        {
          keep: { name: Option.none() },
          record: { name: Option.none(), type: Option.none() },
          removalsOnly: true,
        },
        { ...PROJECT_FORMAT, strip: (text) => Option.some(`${text}\n${left}`) },
      );
      expect(forged("[scripts]")).toEqual(Either.left({ kind: "changed" }));
    }
    // By the reader's half alone: a binding, which this format's decoder does not read, as the real decoder does not read an escaped key in a section that does not decode.
    const readerOnly = projectRecordChange(
      {
        keep: { name: Option.none() },
        record: { name: Option.none(), type: Option.none() },
        removalsOnly: true,
      },
      { ...PROJECT_FORMAT, strip: (text) => Option.some(`${text}\nbinding=z`) },
    );
    expect(readerOnly("[scripts]")).toEqual(Either.left({ kind: "changed" }));
    // By the reader's zone lists alone: a pull zone left that the decoder does not see.
    const zonesOnly = projectRecordChange(
      {
        keep: { name: Option.none() },
        record: { name: Option.none(), type: Option.none() },
        removalsOnly: true,
      },
      {
        ...PROJECT_FORMAT,
        strip: (text) => Option.some(`${text}\nzone=7`),
        recordsDecoded: () => false,
      },
    );
    expect(zonesOnly("[scripts]")).toEqual(Either.left({ kind: "changed" }));
    // And by the decoder's half alone: a reader that sees nothing, a decoder that sees a record.
    const decoderOnly = projectRecordChange(
      {
        keep: { name: Option.none() },
        record: { name: Option.none(), type: Option.none() },
        removalsOnly: true,
      },
      { ...PROJECT_FORMAT, recordsDecoded: () => true },
    );
    expect(decoderOnly("[scripts]")).toEqual(Either.left({ kind: "changed" }));
  });
});

describe("refusalAtWrite: a refusal of the text at the write, as init's", () => {
  const records = (rest: Partial<TemplateRecords> = {}): TemplateRecords => ({
    section: "object",
    ids: [],
    zoneLists: 0,
    zones: 0,
    bindings: [],
    name: Option.none(),
    blocked: Option.none(),
    nameCommented: false,
    ...rest,
  });
  const THREW = { kind: "threw", name: "TypeError" } as const;
  const OTHER_NAME = records({ ids: [6], name: Option.some("template") });
  const rows: ReadonlyArray<
    readonly [
      string,
      Exclude<ProjectChangeRefusal, { readonly kind: "insertion" }>,
      Option.Option<TemplateRecords>,
      ReturnType<typeof refusalAtWrite<FormatWhy>>,
    ]
  > = [
    [
      "records-held, with a comment: records-held(comment)",
      {
        kind: "records-held",
        held: Option.some(
          records({ ids: [6], blocked: Option.some({ kind: "comment" }) }),
        ),
      },
      Option.none(),
      {
        reason: { kind: "records-held", cause: { kind: "comment" } },
        held: Option.some(
          records({ ids: [6], blocked: Option.some({ kind: "comment" }) }),
        ),
        nameStays: Option.some(false),
      },
    ],
    [
      "records-held, no cause: records-not-taken(nothing)",
      { kind: "records-held", held: Option.some(OTHER_NAME) },
      Option.none(),
      {
        reason: { kind: "records-not-taken", defect: { kind: "nothing" } },
        held: Option.some(OTHER_NAME),
        nameStays: Option.some(true),
      },
    ],
    [
      "changed: the records seen at the write",
      { kind: "changed" },
      Option.some(OTHER_NAME),
      {
        reason: { kind: "changed" },
        held: Option.some(OTHER_NAME),
        nameStays: Option.some(true),
      },
    ],
    [
      "too-deep: nothing known",
      { kind: "too-deep" },
      Option.some(OTHER_NAME),
      {
        reason: { kind: "records-held", cause: { kind: "too-deep" } },
        held: Option.none(),
        nameStays: Option.none(),
      },
    ],
    [
      "a defect, an id held: records-not-taken",
      {
        kind: "defect",
        defect: THREW,
        held: Option.some(records({ ids: [6], name: Option.some("demo") })),
      },
      Option.none(),
      {
        reason: { kind: "records-not-taken", defect: THREW },
        held: Option.some(records({ ids: [6], name: Option.some("demo") })),
        nameStays: Option.some(false),
      },
    ],
    [
      "a defect, a pull zone alone held: records-not-taken",
      {
        kind: "defect",
        defect: THREW,
        held: Option.some(records({ zoneLists: 1, zones: 1 })),
      },
      Option.none(),
      {
        reason: { kind: "records-not-taken", defect: THREW },
        held: Option.some(records({ zoneLists: 1, zones: 1 })),
        nameStays: Option.some(false),
      },
    ],
    [
      "a defect, a binding alone held: records-not-taken",
      {
        kind: "defect",
        defect: THREW,
        held: Option.some(records({ bindings: ["z"] })),
      },
      Option.none(),
      {
        reason: { kind: "records-not-taken", defect: THREW },
        held: Option.some(records({ bindings: ["z"] })),
        nameStays: Option.some(false),
      },
    ],
    [
      "a defect, an empty pull zone list and a name alone: unchangeable",
      {
        kind: "defect",
        defect: THREW,
        held: Option.some(
          records({ zoneLists: 1, name: Option.some("template") }),
        ),
      },
      Option.none(),
      {
        reason: { kind: "unchangeable", defect: THREW },
        held: Option.some(
          records({ zoneLists: 1, name: Option.some("template") }),
        ),
        nameStays: Option.some(true),
      },
    ],
    [
      "a defect, nothing read: unchangeable, whether a name stays not known",
      { kind: "defect", defect: { kind: "nothing" }, held: Option.none() },
      Option.none(),
      {
        reason: { kind: "unchangeable", defect: { kind: "nothing" } },
        held: Option.none(),
        nameStays: Option.none(),
      },
    ],
  ];
  test.each(rows)("%s", (_name, refusal, seen, expected) => {
    expect(refusalAtWrite<FormatWhy>(refusal, seen, "demo")).toEqual(expected);
  });
});
