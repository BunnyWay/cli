import { describe, expect, test } from "bun:test";
import { CURRENT_VERSION } from "./schema.ts";
import {
  type CreatedScript,
  decodeScriptsConfig,
  isCreatedScriptInsertionOf,
  isPullZoneIdRecordingOf,
  isPullZoneRecordingOf,
  isRecordingOf,
  isRemovalOf,
  isTemplateRecordsRemovalOf,
  recordPullZone,
  recordPullZoneId,
  recordScriptId,
  removeScriptId,
  type TemplateRecordsRemoved,
  templateRecordsOf,
  withCreatedScript,
  withoutTemplateRecords,
} from "./scripts-config.ts";

const V = `"version": "${CURRENT_VERSION}"`;
const ID = 12345;
const MARK = String.fromCodePoint(0xfeff);

describe("recordScriptId: one insertion, and nothing else of the file moves", () => {
  // Every expected text is written out: the table is the specification of where the id goes.
  const rows: ReadonlyArray<readonly [string, string, string]> = [
    [
      "a two-space file",
      `{\n  ${V},\n  "scripts": {\n    "name": "a",\n    "main": "x.js"\n  }\n}\n`,
      `{\n  ${V},\n  "scripts": {\n    "id": 12345,\n    "name": "a",\n    "main": "x.js"\n  }\n}\n`,
    ],
    [
      "a four-space file",
      `{\n    ${V},\n    "scripts": {\n        "name": "a"\n    }\n}\n`,
      `{\n    ${V},\n    "scripts": {\n        "id": 12345,\n        "name": "a"\n    }\n}\n`,
    ],
    [
      "a tab-indented file",
      `{\n\t${V},\n\t"scripts": {\n\t\t"name": "a"\n\t}\n}\n`,
      `{\n\t${V},\n\t"scripts": {\n\t\t"id": 12345,\n\t\t"name": "a"\n\t}\n}\n`,
    ],
    [
      "a header comment whose lines are indented by one space sets nothing",
      `/**\n * The project.\n */\n{\n  ${V},\n  "scripts": {\n    "name": "a"\n  }\n}\n`,
      `/**\n * The project.\n */\n{\n  ${V},\n  "scripts": {\n    "id": 12345,\n    "name": "a"\n  }\n}\n`,
    ],
    [
      "a one-line file, with another section beside it: neither is spread over lines",
      `{${V},"app":{},"scripts":{"name":"a"}}`,
      `{${V},"app":{},"scripts":{"id": 12345, "name":"a"}}`,
    ],
    [
      "a one-line section in a file of several lines stays on its line",
      `{\n  ${V},\n  "scripts": { "name": "a" }\n}\n`,
      `{\n  ${V},\n  "scripts": { "id": 12345, "name": "a" }\n}\n`,
    ],
    [
      "a comment on the section's opening line stays on it",
      `{\n  ${V},\n  "scripts": { // the script\n    "name": "a"\n  }\n}\n`,
      `{\n  ${V},\n  "scripts": { // the script\n    "id": 12345,\n    "name": "a"\n  }\n}\n`,
    ],
    [
      "a comment above the first key stays above that key",
      `{\n  ${V},\n  "scripts": {\n    // what it is called\n    "name": "a"\n  }\n}\n`,
      `{\n  ${V},\n  "scripts": {\n    "id": 12345,\n    // what it is called\n    "name": "a"\n  }\n}\n`,
    ],
    [
      "a block comment before the first key on its line then comes before the id",
      `{ ${V}, "scripts": { /* c */ "name": "a" } }`,
      `{ ${V}, "scripts": { /* c */ "id": 12345, "name": "a" } }`,
    ],
    [
      "comments after the section, and trailing commas",
      `{\n  ${V},\n  "scripts": {\n    "name": "a",\n  }, // done\n}\n// end\n`,
      `{\n  ${V},\n  "scripts": {\n    "id": 12345,\n    "name": "a",\n  }, // done\n}\n// end\n`,
    ],
    [
      "an empty section on one line",
      `{ ${V}, "scripts": {} }`,
      `{ ${V}, "scripts": {"id": 12345} }`,
    ],
    [
      "an empty section over two lines, in a two-space file",
      `{\n  ${V},\n  "scripts": {\n  }\n}\n`,
      `{\n  ${V},\n  "scripts": {\n    "id": 12345\n  }\n}\n`,
    ],
    [
      "an empty section over two lines, in a four-space file: one level deeper, not two spaces",
      `{\n    ${V},\n    "scripts": {\n    }\n}\n`,
      `{\n    ${V},\n    "scripts": {\n        "id": 12345\n    }\n}\n`,
    ],
    [
      "an empty section over two lines, in a tab file",
      `{\n\t${V},\n\t"scripts": {\n\t}\n}\n`,
      `{\n\t${V},\n\t"scripts": {\n\t\t"id": 12345\n\t}\n}\n`,
    ],
    [
      "an empty section over two lines whose brace line is not indented: two spaces",
      `{${V},"scripts": {\n}}`,
      `{${V},"scripts": {\n  "id": 12345\n}}`,
    ],
    [
      "an empty section with a comment inside",
      `{\n  ${V},\n  "scripts": {\n    // nothing yet\n  }\n}\n`,
      `{\n  ${V},\n  "scripts": {\n    "id": 12345\n    // nothing yet\n  }\n}\n`,
    ],
    [
      "a byte-order mark is kept",
      `${MARK}{\n  ${V},\n  "scripts": {\n    "name": "a"\n  }\n}\n`,
      `${MARK}{\n  ${V},\n  "scripts": {\n    "id": 12345,\n    "name": "a"\n  }\n}\n`,
    ],
    [
      "line ends of a carriage return and a line feed",
      `{\r\n  ${V},\r\n  "scripts": {\r\n    "name": "a"\r\n  }\r\n}\r\n`,
      `{\r\n  ${V},\r\n  "scripts": {\r\n    "id": 12345,\r\n    "name": "a"\r\n  }\r\n}\r\n`,
    ],
    [
      "line ends of a lone carriage return",
      `{\r  ${V},\r  "scripts": {\r    "name": "a"\r  }\r}\r`,
      `{\r  ${V},\r  "scripts": {\r    "id": 12345,\r    "name": "a"\r  }\r}\r`,
    ],
    [
      "mixed line ends: the one that ends the brace's line is the one used",
      `{\n  ${V},\n  "scripts": {\r\n    "name": "a"\n  }\n}\n`,
      `{\n  ${V},\n  "scripts": {\r\n    "id": 12345,\r\n    "name": "a"\n  }\n}\n`,
    ],
    [
      "text that is not ASCII, before and inside the section",
      `{\n  // café €\n  ${V},\n  "scripts": {\n    "name": "é€"\n  }\n}\n`,
      `{\n  // café €\n  ${V},\n  "scripts": {\n    "id": 12345,\n    "name": "é€"\n  }\n}\n`,
    ],
  ];

  test.each(rows)("%s", (_name, text, expected) => {
    expect(recordScriptId(text, ID)).toBe(expected);
    // The table and the law are held to each other: every text the table expects is a recording by the law.
    expect(isRecordingOf(text, expected, ID)).toBe(true);
    const decoded = decodeScriptsConfig(expected);
    expect(decoded.kind === "config" && decoded.value.id).toBe(ID);
  });

  test.each(
    rows,
  )("taken out again, the text is as it was: %s", (_name, text, expected) => {
    expect(removeScriptId(expected, ID)).toBe(text);
    expect(isRemovalOf(expected, text, ID)).toBe(true);
  });

  const refused: ReadonlyArray<readonly [string, string]> = [
    ["no scripts section: none is invented", `{ ${V} }`],
    ["no scripts section and no version", `{ "sites": {} }`],
    ["an empty file", ""],
    ["a section that has an id already", `{ ${V}, "scripts": { "id": 3 } }`],
    ["scripts written twice", `{ ${V}, "scripts": {}, "scripts": {} }`],
    ["a root that is not an object", `[]`],
    ["a scripts that is not an object", `{ ${V}, "scripts": 4 }`],
    ["a file that does not parse", `{ ${V}, "scripts": { `],
    ["a section with an unknown key", `{ ${V}, "scripts": { "nope": 1 } }`],
    [
      "a block comment that opens on the brace's line and closes below, a key under it: the id would land inside the comment",
      `{\n  ${V},\n  "scripts": { /* starts\n  ends */\n    "name": "a"\n  }\n}\n`,
    ],
    [
      "the same, the key after the comment's end on its line",
      `{\n  ${V},\n  "scripts": { /* starts\n  ends */ "name": "a"\n  }\n}\n`,
    ],
    [
      "the same, in an empty section",
      `{\n  ${V},\n  "scripts": { /* starts\n  ends */\n  }\n}\n`,
    ],
  ];
  test.each(refused)("refused: %s", (_name, text) => {
    expect(recordScriptId(text, ID)).toBeUndefined();
  });

  test.each([
    0,
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    2 ** 60,
  ])("an id of %p is never recorded, whichever of the function and the decoder refuses it first", (id) => {
    expect(recordScriptId(`{ ${V}, "scripts": {} }`, id)).toBeUndefined();
  });

  test("a section with only an id of another script is not rewritten: the function never replaces", () => {
    const text = `{ ${V}, "scripts": { "id": 3, "name": "a" } }`;
    expect(recordScriptId(text, ID)).toBeUndefined();
  });
});

describe("isRecordingOf: the law, held against edits recordScriptId never makes", () => {
  const original = `{\n  ${V},\n  "app": { "name": "site" },\n  "scripts": {\n    // kept\n    "name": "a",\n    "main": "x.js"\n  }\n}\n`;
  const recorded = original.replace(
    `    // kept\n`,
    `    "id": 12345,\n    // kept\n`,
  );
  const insertedAt = `  "scripts": {\n`;

  test("control: the one insertion is a recording", () => {
    expect(original.includes(insertedAt)).toBe(true);
    expect(isRecordingOf(original, recorded, ID)).toBe(true);
    expect(recordScriptId(original, ID)).toBe(
      original.replace(insertedAt, `${insertedAt}    "id": 12345,\n`),
    );
  });

  const forged: ReadonlyArray<readonly [string, string]> = [
    ["nothing was inserted", original],
    [
      "another key of the section changed too",
      recorded.replace(`"main": "x.js"`, `"main": "y.js"`),
    ],
    [
      "a key of another section changed too",
      recorded.replace(`"name": "site"`, `"name": "other"`),
    ],
    ["a comment was removed", recorded.replace(`    // kept\n`, ``)],
    [
      "a comment was changed, the value of the file the same",
      recorded.replace(`// kept`, `// lost`),
    ],
    [
      "inserted in two places",
      recorded.replace(`"main": "x.js"`, `"main": "x.js" `),
    ],
    ["another id was written", recorded.replace(`12345`, `12346`)],
    ["the id was written as text", recorded.replace(`12345`, `"12345"`)],
    [
      "the insertion carries a comment",
      original.replace(insertedAt, `${insertedAt}    "id": 12345, /* x */\n`),
    ],
    [
      "the insertion carries a second key",
      original.replace(
        insertedAt,
        `${insertedAt}    "id": 12345, "engine": { "kind": "bunny-deno" },\n`,
      ),
    ],
    [
      "the id went into a second scripts section",
      original.replace(/\n}\n$/, `,\n  "scripts": { "id": 12345 }\n}\n`),
    ],
    [
      "the id went into another section",
      original.replace(`"app": { `, `"app": { "id": 12345, `),
    ],
    ["the edited text does not parse", `${recorded}{`],
    ["the text was shortened", recorded.slice(0, -1).replace(`// kept`, ``)],
  ];
  test.each(forged)("not a recording: %s", (_name, edited) => {
    expect(isRecordingOf(original, edited, ID)).toBe(false);
  });

  test("not a recording: an id put inside a comment of a section that has one already. Only the rule that the original names no script refuses it", () => {
    const withId = `{ ${V}, "scripts": { "id": 12345 /**/ } }`;
    const edited = withId.replace("/**/", '/*"id": 12345*/');
    // The edited text decodes, to the id asked for, with every value as it was, and differs by one run of the right form.
    expect(decodeScriptsConfig(edited)).toEqual({
      kind: "config",
      value: { id: 12345 },
    });
    expect(isRecordingOf(withId, edited, ID)).toBe(false);
  });

  test("not a recording: an insertion that ends a line comment, so that what the comment held becomes a key. Only the rule that every other value is as it was refuses it", () => {
    const commented = `{\n  ${V},\n  "scripts": {\n    //"main": "evil.js",\n    "name": "a"\n  }\n}\n`;
    const edited = commented.replace(`//"main"`, `//\n    "id": 12345,"main"`);
    // One run inserted, of the right form, and the id is there after: and the file now names a file to deploy that it did not name.
    expect(decodeScriptsConfig(edited)).toEqual({
      kind: "config",
      value: { id: 12345, main: "evil.js", name: "a" },
    });
    expect(isRecordingOf(commented, edited, ID)).toBe(false);
  });

  test("not a recording: the original had no section", () => {
    expect(
      isRecordingOf(`{ ${V} }`, `{ ${V}, "scripts": { "id": 12345 } }`, ID),
    ).toBe(false);
  });

  test("an id that is not a positive whole number is no recording of anything", () => {
    expect(
      isRecordingOf(
        `{ ${V}, "scripts": {} }`,
        `{ ${V}, "scripts": {"id": 0} }`,
        0,
      ),
    ).toBe(false);
  });

  test("an insertion whose first characters repeat what follows it is still read as one insertion", () => {
    // The break and the indentation inserted are the same characters as the ones after the place: the common start of the two texts runs past where the insertion began.
    const text = `{\n  ${V},\n  "scripts": {\n    "id2": 1\n  }\n}\n`.replace(
      `"id2": 1`,
      `"main": "id"`,
    );
    const edited = recordScriptId(text, ID);
    expect(edited).toBe(
      `{\n  ${V},\n  "scripts": {\n    "id": 12345,\n    "main": "id"\n  }\n}\n`,
    );
  });
});

describe("the two keys a script is created with", () => {
  const file = (scripts: string) => `{ ${V}, "scripts": ${scripts} }`;
  const issues = (text: string) => {
    const decoded = decodeScriptsConfig(text);
    if (decoded.kind !== "invalid") throw new Error(decoded.kind);
    return decoded.issues;
  };

  test("name and type are accepted, alone and beside an id", () => {
    for (const scripts of [
      `{ "name": "a" }`,
      `{ "name": "a", "type": "standalone" }`,
      `{ "name": "a", "type": "middleware" }`,
      `{ "type": "middleware" }`,
      `{ "id": 3, "name": "a", "type": "standalone" }`,
      `{ "name": "  " }`,
    ]) {
      expect(decodeScriptsConfig(file(scripts)).kind).toBe("config");
    }
  });

  test("the value is carried as written", () => {
    expect(
      decodeScriptsConfig(file(`{ "name": "a", "type": "middleware" }`)),
    ).toEqual({
      kind: "config",
      value: { name: "a", type: "middleware" },
    });
  });

  test.each([
    [`{ "name": "" }`, "scripts.name", "a non-empty string"],
    [`{ "name": 4 }`, "scripts.name", "a non-empty string"],
    [`{ "name": null }`, "scripts.name", "a non-empty string"],
    [`{ "type": "dns" }`, "scripts.type", '"standalone" or "middleware"'],
    [
      `{ "type": "Standalone" }`,
      "scripts.type",
      '"standalone" or "middleware"',
    ],
    [`{ "type": 1 }`, "scripts.type", '"standalone" or "middleware"'],
    [`{ "type": "" }`, "scripts.type", '"standalone" or "middleware"'],
  ])("%s is one issue at %s", (scripts, path, expected) => {
    expect(issues(file(scripts))).toEqual([
      { code: "invalid", path, expected },
    ]);
  });

  test("each written twice is an issue that names the key", () => {
    expect(issues(file(`{ "name": "a", "name": "b" }`))).toEqual([
      { code: "duplicate-key", path: "scripts.name" },
    ]);
    expect(
      issues(file(`{ "type": "standalone", "type": "standalone" }`)),
    ).toEqual([{ code: "duplicate-key", path: "scripts.type" }]);
  });
});

describe("removeScriptId: one deletion, and nothing else of the file moves", () => {
  const S = (section: string) => `{\n  ${V},\n  "scripts": ${section}\n}\n`;
  // Every expected text is written out: the table is the specification of what goes with the id.
  const rows: ReadonlyArray<readonly [string, string, string]> = [
    [
      "the id first, on its own line",
      S(`{\n    "id": 12345,\n    "main": "x.js"\n  }`),
      S(`{\n    "main": "x.js"\n  }`),
    ],
    [
      "the id in the middle",
      S(`{\n    "name": "a",\n    "id": 12345,\n    "main": "x.js"\n  }`),
      S(`{\n    "name": "a",\n    "main": "x.js"\n  }`),
    ],
    [
      "the id last: the comma before it goes with it",
      S(`{\n    "main": "x.js",\n    "id": 12345\n  }`),
      S(`{\n    "main": "x.js"\n  }`),
    ],
    [
      "the id last, with a trailing comma of its own",
      S(`{\n    "main": "x.js",\n    "id": 12345,\n  }`),
      S(`{\n    "main": "x.js",\n  }`),
    ],
    [
      "the only key, on one line: the section stays, empty",
      S(`{ "id": 12345 }`),
      S(`{  }`),
    ],
    ["the only key, with no spaces", S(`{"id":12345}`), S(`{}`)],
    [
      "the only key, on its own line",
      S(`{\n    "id": 12345\n  }`),
      S(`{\n  }`),
    ],
    [
      "several keys on one line, the id first",
      S(`{ "id": 12345, "main": "x.js" }`),
      S(`{ "main": "x.js" }`),
    ],
    [
      "several keys on one line, the id last",
      S(`{ "main": "x.js", "id": 12345 }`),
      S(`{ "main": "x.js" }`),
    ],
    [
      "a line comment above the id that describes it: the comment stays",
      S(`{\n    // the script\n    "id": 12345,\n    "main": "x.js"\n  }`),
      S(`{\n    // the script\n    "main": "x.js"\n  }`),
    ],
    [
      "a line comment after the id's comma: the comment keeps its line",
      S(`{\n    "id": 12345, // the script\n    "main": "x.js"\n  }`),
      S(`{\n    // the script\n    "main": "x.js"\n  }`),
    ],
    [
      "CRLF line ends",
      `{\r\n  ${V},\r\n  "scripts": {\r\n    "id": 12345,\r\n    "main": "x.js"\r\n  }\r\n}\r\n`,
      `{\r\n  ${V},\r\n  "scripts": {\r\n    "main": "x.js"\r\n  }\r\n}\r\n`,
    ],
    [
      "a byte-order mark is kept",
      `${MARK}${S(`{\n    "id": 12345,\n    "main": "x.js"\n  }`)}`,
      `${MARK}${S(`{\n    "main": "x.js"\n  }`)}`,
    ],
    [
      "an id written with spaces round its colon",
      S(`{\n    "id" : 12345 ,\n    "main": "x.js"\n  }`),
      S(`{\n    "main": "x.js"\n  }`),
    ],
  ];

  test.each(rows)("%s", (_name, text, expected) => {
    expect(removeScriptId(text, ID)).toBe(expected);
    expect(isRemovalOf(text, expected, ID)).toBe(true);
    const decoded = decodeScriptsConfig(expected);
    expect(decoded.kind === "config" && decoded.value.id).toBe(undefined);
  });

  const refused: ReadonlyArray<readonly [string, string]> = [
    ["the section names another script", S(`{ "id": 7 }`)],
    ["the section names none", S(`{ "main": "x.js" }`)],
    ["no section", `{\n  ${V}\n}\n`],
    ["a text that does not decode", `{ "scripts": `],
    [
      "a comment between the id and its comma",
      S(`{\n    "id": 12345 /* kept */,\n    "main": "x.js"\n  }`),
    ],
    [
      "a comment between the comma before a last id and the id",
      S(`{\n    "main": "x.js", /* kept */\n    "id": 12345\n  }`),
    ],
  ];

  test.each(refused)("refused: %s", (_name, text) => {
    expect(removeScriptId(text, ID)).toBe(undefined);
  });

  test.each([
    0,
    -1,
    1.5,
    Number.NaN,
    Number.MAX_SAFE_INTEGER + 1,
  ])("an id that is not a positive whole number takes nothing out (%p)", (id) => {
    expect(removeScriptId(S(`{ "id": 12345 }`), id)).toBe(undefined);
  });
});

describe("isRemovalOf: the law, held against edits removeScriptId never makes", () => {
  const S = (section: string) => `{\n  ${V},\n  "scripts": ${section}\n}\n`;
  const original = S(
    `{\n    "name": "a",\n    "id": 12345,\n    "main": "x.js"\n  }`,
  );
  const removed = S(`{\n    "name": "a",\n    "main": "x.js"\n  }`);

  test("control: the one deletion is a removal", () => {
    expect(isRemovalOf(original, removed, ID)).toBe(true);
  });

  // Each row is refused by the law. Which clause refuses it was checked by mutation where the title says "only"; the others are refused by more than one (the form of the run refuses an original that names another script, for one).
  const forged: ReadonlyArray<readonly [string, string, string]> = [
    [
      "the original names another script",
      S(`{\n    "name": "a",\n    "id": 7,\n    "main": "x.js"\n  }`),
      removed,
    ],
    ["the original names none", removed, removed],
    [
      "the edited text still names it",
      original,
      S(`{\n    "name": "a",\n    "id": 12345,\n    "main": "x.js" \n  }`),
    ],
    [
      "a deletion and a change elsewhere",
      original,
      S(`{\n    "name": "b",\n    "main": "x.js"\n  }`),
    ],
    [
      "two deletions: the id, and white space elsewhere",
      original,
      `{\n  ${V},\n  "scripts": {\n    "name": "a",\n    "main": "x.js"\n  }\n}`,
    ],
    [
      "a neighbouring key taken with it",
      original,
      S(`{\n    "name": "a"\n  }`),
    ],
    [
      "a second comma taken with it: the id last, with a trailing comma of its own, and the comma before it. Only the rule of one comma refuses it",
      S(`{\n    "name": "a",\n    "id": 12345,\n  }`),
      S(`{\n    "name": "a"\n  }`),
    ],
    [
      "a comment taken with it",
      S(
        `{\n    "name": "a",\n    "id": 12345, /* why */\n    "main": "x.js"\n  }`,
      ),
      S(`{\n    "name": "a",\n    "main": "x.js"\n  }`),
    ],
    [
      "an insertion, not a deletion",
      original,
      S(`{\n    "name": "a",\n      "main": "x.js"\n  }`).replace(
        "      ",
        "                   ",
      ),
    ],
  ];

  test.each(forged)("not a removal: %s", (_name, from, to) => {
    expect(isRemovalOf(from, to, ID)).toBe(false);
  });

  test("not a removal: a deletion that takes the line break ending a line comment, so that the next key is swallowed by the comment. Only the rule that every other value is as it was refuses it", () => {
    const from = S(
      `{\n    "name": "a", // note\n    "id": 12345,\n    "main": "x.js"\n  }`,
    );
    // The run deleted is white space, the property and its comma: the right form. What follows it lands on the comment's line.
    const to = S(
      `{\n    "name": "a", // note\n    "main": "x.js"\n  }`,
    ).replace('// note\n    "main": "x.js"', '// note "main": "x.js"');
    expect(from.length - to.length).toBeGreaterThan(0);
    expect(isRemovalOf(from, to, ID)).toBe(false);
  });

  test("not a removal: a copy of the property deleted from inside a comment, the real one left. Only the rule that the edited text names no script refuses it", () => {
    const from = S(
      `{\n    /* "id": 12345, */\n    "id": 12345,\n    "main": "x.js"\n  }`,
    );
    const to = S(`{\n    /* */\n    "id": 12345,\n    "main": "x.js"\n  }`);
    expect(isRemovalOf(from, to, ID)).toBe(false);
  });

  test("not a removal: a copy of the property deleted from inside a string. Only the rule that every other value is as it was refuses it", () => {
    const from = S(
      `{\n    "name": "x \\"id\\": 12345, y",\n    "main": "x.js"\n  }`,
    );
    const to = S(`{\n    "name": "x y",\n    "main": "x.js"\n  }`);
    expect(isRemovalOf(from, to, ID)).toBe(false);
  });

  test("an id that is not a positive whole number is no removal of anything", () => {
    for (const id of [0, -1, 1.5, Number.NaN]) {
      expect(isRemovalOf(original, removed, id)).toBe(false);
    }
  });

  test("a deletion whose last characters repeat what comes before it is still read as one deletion", () => {
    const from = S(`{ "id": 12345, "id2": 1 }`).replace(
      '"id2": 1',
      '"main": "x.js"',
    );
    expect(removeScriptId(from, ID)).toBe(S(`{ "main": "x.js" }`));
  });
});

describe("recordPullZone: one insertion, and nothing else of the file moves", () => {
  const ZONE = { id: 4242, name: "my-zone" };
  const KEY = `"pullZones": [{ "id": 4242, "name": "my-zone" }]`;
  // Every expected text is written out: the table is the specification of where the list goes.
  const rows: ReadonlyArray<readonly [string, string, string]> = [
    [
      "a two-space file: the last key of the section, on a line of its own",
      `{\n  ${V},\n  "scripts": {\n    "id": 7,\n    "main": "x.js"\n  }\n}\n`,
      `{\n  ${V},\n  "scripts": {\n    "id": 7,\n    "main": "x.js",\n    ${KEY}\n  }\n}\n`,
    ],
    [
      "a four-space file",
      `{\n    ${V},\n    "scripts": {\n        "name": "a"\n    }\n}\n`,
      `{\n    ${V},\n    "scripts": {\n        "name": "a",\n        ${KEY}\n    }\n}\n`,
    ],
    [
      "a tab-indented file",
      `{\n\t${V},\n\t"scripts": {\n\t\t"name": "a"\n\t}\n}\n`,
      `{\n\t${V},\n\t"scripts": {\n\t\t"name": "a",\n\t\t${KEY}\n\t}\n}\n`,
    ],
    [
      "a last key with a trailing comma: the list takes one too",
      `{\n  ${V},\n  "scripts": {\n    "name": "a",\n  },\n}\n`,
      `{\n  ${V},\n  "scripts": {\n    "name": "a",\n    ${KEY},\n  },\n}\n`,
    ],
    [
      "a comment after the last key's comma stays on that key's line",
      `{\n  ${V},\n  "scripts": {\n    "main": "x.js", // built\n  }\n}\n`,
      `{\n  ${V},\n  "scripts": {\n    "main": "x.js", // built\n    ${KEY},\n  }\n}\n`,
    ],
    [
      "comments above the keys, after the section and at the end stay where they are",
      `{\n  ${V},\n  "scripts": {\n    // what it is called\n    "name": "a"\n  } // done\n}\n// end\n`,
      `{\n  ${V},\n  "scripts": {\n    // what it is called\n    "name": "a",\n    ${KEY}\n  } // done\n}\n// end\n`,
    ],
    [
      "a comment on a line of its own after the last key stays after the list",
      `{\n  ${V},\n  "scripts": {\n    "name": "a"\n    // more to come\n  }\n}\n`,
      `{\n  ${V},\n  "scripts": {\n    "name": "a",\n    ${KEY}\n    // more to come\n  }\n}\n`,
    ],
    [
      "a last key that is an object over several lines: indented as the line that key starts on",
      `{\n  ${V},\n  "scripts": {\n    "engine": {\n      "kind": "bunny-deno"\n    }\n  }\n}\n`,
      `{\n  ${V},\n  "scripts": {\n    "engine": {\n      "kind": "bunny-deno"\n    },\n    ${KEY}\n  }\n}\n`,
    ],
    [
      "a one-line file: nothing is spread over lines",
      `{${V},"scripts":{"name":"a"}}`,
      `{${V},"scripts":{"name":"a", ${KEY}}}`,
    ],
    [
      "a one-line section in a file of several lines stays on its line",
      `{\n  ${V},\n  "scripts": { "name": "a" }\n}\n`,
      `{\n  ${V},\n  "scripts": { "name": "a", ${KEY} }\n}\n`,
    ],
    [
      "a one-line section whose last key has a comma",
      `{ ${V}, "scripts": { "name": "a", } }`,
      `{ ${V}, "scripts": { "name": "a", ${KEY}, } }`,
    ],
    [
      "an empty section on one line",
      `{ ${V}, "scripts": {} }`,
      `{ ${V}, "scripts": {${KEY}} }`,
    ],
    [
      "an empty section over two lines, in a two-space file",
      `{\n  ${V},\n  "scripts": {\n  }\n}\n`,
      `{\n  ${V},\n  "scripts": {\n    ${KEY}\n  }\n}\n`,
    ],
    [
      "an empty section over two lines, in a tab file",
      `{\n\t${V},\n\t"scripts": {\n\t}\n}\n`,
      `{\n\t${V},\n\t"scripts": {\n\t\t${KEY}\n\t}\n}\n`,
    ],
    [
      "an empty section with a comment inside",
      `{\n  ${V},\n  "scripts": {\n    // nothing yet\n  }\n}\n`,
      `{\n  ${V},\n  "scripts": {\n    ${KEY}\n    // nothing yet\n  }\n}\n`,
    ],
    [
      "a byte-order mark is kept",
      `${MARK}{\n  ${V},\n  "scripts": {\n    "name": "a"\n  }\n}\n`,
      `${MARK}{\n  ${V},\n  "scripts": {\n    "name": "a",\n    ${KEY}\n  }\n}\n`,
    ],
    [
      "line ends of a carriage return and a line feed",
      `{\r\n  ${V},\r\n  "scripts": {\r\n    "name": "a"\r\n  }\r\n}\r\n`,
      `{\r\n  ${V},\r\n  "scripts": {\r\n    "name": "a",\r\n    ${KEY}\r\n  }\r\n}\r\n`,
    ],
    [
      "line ends of a lone carriage return",
      `{\r  ${V},\r  "scripts": {\r    "name": "a"\r  }\r}\r`,
      `{\r  ${V},\r  "scripts": {\r    "name": "a",\r    ${KEY}\r  }\r}\r`,
    ],
    [
      "mixed line ends: the one that ends the last key's line is the one used",
      `{\n  ${V},\n  "scripts": {\n    "name": "a"\r\n  }\n}\n`,
      `{\n  ${V},\n  "scripts": {\n    "name": "a",\r\n    ${KEY}\r\n  }\n}\n`,
    ],
    [
      "text that is not ASCII, before and inside the section",
      `{\n  // café €\n  ${V},\n  "scripts": {\n    "name": "é€"\n  }\n}\n`,
      `{\n  // café €\n  ${V},\n  "scripts": {\n    "name": "é€",\n    ${KEY}\n  }\n}\n`,
    ],
    [
      "an empty list that is there: the entry alone goes inside it, and the key stays where it is",
      `{\n  ${V},\n  "scripts": {\n    "pullZones": [],\n    "name": "a"\n  }\n}\n`,
      `{\n  ${V},\n  "scripts": {\n    "pullZones": [{ "id": 4242, "name": "my-zone" }],\n    "name": "a"\n  }\n}\n`,
    ],
    [
      "an empty list over two lines, with a comment inside: both are kept",
      `{ ${V}, "scripts": { "pullZones": [\n  // none yet\n] } }`,
      `{ ${V}, "scripts": { "pullZones": [{ "id": 4242, "name": "my-zone" }\n  // none yet\n] } }`,
    ],
    [
      "a section beside assets and the other sections: only the scripts section takes it",
      `{\n  ${V},\n  "app": { "pullZones": [] },\n  "scripts": {\n    "assets": { "directory": "public" }\n  }\n}\n`,
      `{\n  ${V},\n  "app": { "pullZones": [] },\n  "scripts": {\n    "assets": { "directory": "public" },\n    ${KEY}\n  }\n}\n`,
    ],
    [
      "a key of that name deeper in the section is not the list",
      `{ ${V}, "scripts": { "name": "pullZones" } }`,
      `{ ${V}, "scripts": { "name": "pullZones", ${KEY} } }`,
    ],
  ];

  test.each(rows)("%s", (_name, text, expected) => {
    expect(recordPullZone(text, ZONE)).toBe(expected);
    // The table and the law are held to each other: every text the table expects is a recording by the law.
    expect(isPullZoneRecordingOf(text, expected, ZONE)).toBe(true);
    const decoded = decodeScriptsConfig(expected);
    expect(decoded.kind === "config" && decoded.value.pullZones).toEqual([
      ZONE,
    ]);
  });

  test("with no name handed in, the entry is the id alone", () => {
    const text = `{ ${V}, "scripts": { "id": 7 } }`;
    const expected = `{ ${V}, "scripts": { "id": 7, "pullZones": [{ "id": 4242 }] } }`;
    expect(recordPullZone(text, { id: 4242 })).toBe(expected);
    expect(isPullZoneRecordingOf(text, expected, { id: 4242 })).toBe(true);
    const inside = `{ ${V}, "scripts": { "pullZones": [ ] } }`;
    expect(recordPullZone(inside, { id: 4242 })).toBe(
      `{ ${V}, "scripts": { "pullZones": [{ "id": 4242 } ] } }`,
    );
  });

  test.each([
    ["a quote and a backslash", 'a "b" \\ c'],
    ["a line break and a tab", "a\nb\tc"],
    ["what would close the entry and open a key", '" }], "main": "evil.js'],
    ["a comment's opening", "a /* b"],
    ["text that is not ASCII", "é€ 日本"],
    ["a lone surrogate", "a\ud800b"],
    ["spaces only", "  "],
  ])("a name holding %s is written as JSON writes it, and reads back as handed in", (_name, name) => {
    const text = `{\n  ${V},\n  "scripts": {\n    "main": "x.js"\n  }\n}\n`;
    const edited = recordPullZone(text, { id: 4242, name });
    expect(edited).toBe(
      `{\n  ${V},\n  "scripts": {\n    "main": "x.js",\n    "pullZones": [{ "id": 4242, "name": ${JSON.stringify(name)} }]\n  }\n}\n`,
    );
    const decoded = decodeScriptsConfig(edited ?? "");
    expect(decoded).toEqual({
      kind: "config",
      value: { main: "x.js", pullZones: [{ id: 4242, name }] },
    });
  });

  const S = (section: string) => `{ ${V}, "scripts": ${section} }`;
  const refused: ReadonlyArray<readonly [string, string]> = [
    ["no scripts section: none is invented", `{ ${V} }`],
    ["an empty file", ""],
    ["a root that is not an object", `[]`],
    ["a scripts that is not an object", S(`4`)],
    ["a file that does not parse", `{ ${V}, "scripts": { `],
    ["scripts written twice", `{ ${V}, "scripts": {}, "scripts": {} }`],
    ["a section with an unknown key", S(`{ "nope": 1 }`)],
    [
      "a list that has an entry with an id",
      S(`{ "pullZones": [{ "id": 3 }] }`),
    ],
    [
      "a list that has an entry with a name: nothing is appended",
      S(`{ "pullZones": [{ "name": "a" }] }`),
    ],
    [
      "a list that has this very zone already",
      S(`{ "pullZones": [{ "id": 4242, "name": "my-zone" }] }`),
    ],
    ["the key present with null", S(`{ "pullZones": null }`)],
    ["the key present with an object", S(`{ "pullZones": {} }`)],
    ["the key present with a number", S(`{ "pullZones": 0 }`)],
    [
      "the key written twice, both empty",
      S(`{ "pullZones": [], "pullZones": [] }`),
    ],
    [
      "a line comment after a last key that has no comma: it would come to follow the list",
      `{\n  ${V},\n  "scripts": {\n    "main": "x.js" // built\n  }\n}\n`,
    ],
    [
      "a block comment after a last key that has no comma, on one line",
      S(`{ "main": "x.js" /* built */ }`),
    ],
    [
      "a block comment that opens after the last key's comma and closes below: the list would land inside it",
      `{\n  ${V},\n  "scripts": {\n    "main": "x.js", /* starts\n    ends */\n  }\n}\n`,
    ],
    [
      "a block comment that opens on the brace's line of an empty section and closes below",
      `{\n  ${V},\n  "scripts": { /* starts\n  ends */\n  }\n}\n`,
    ],
  ];
  test.each(refused)("refused: %s", (_name, text) => {
    expect(recordPullZone(text, ZONE)).toBeUndefined();
  });

  test.each([
    0,
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    2 ** 60,
  ])("an id of %p is never recorded", (id) => {
    expect(recordPullZone(S(`{}`), { id, name: "a" })).toBeUndefined();
    expect(recordPullZone(S(`{ "pullZones": [] }`), { id })).toBeUndefined();
  });

  test("an empty name is one the section refuses, so nothing is recorded", () => {
    expect(recordPullZone(S(`{}`), { id: 4242, name: "" })).toBeUndefined();
  });

  test("after a script's id is recorded, its pull zone is: the two edits, one after the other", () => {
    const text = `{\n  ${V},\n  "scripts": {\n    "name": "a",\n    "main": "x.js"\n  }\n}\n`;
    const withId = recordScriptId(text, ID) ?? "";
    expect(recordPullZone(withId, ZONE)).toBe(
      `{\n  ${V},\n  "scripts": {\n    "id": 12345,\n    "name": "a",\n    "main": "x.js",\n    ${KEY}\n  }\n}\n`,
    );
  });
});

describe("isPullZoneRecordingOf: the law, held against edits recordPullZone never makes", () => {
  const ZONE = { id: 4242, name: "my-zone" };
  const KEY = `"pullZones": [{ "id": 4242, "name": "my-zone" }]`;
  const original = `{\n  ${V},\n  "app": { "name": "site" },\n  "scripts": {\n    // kept\n    "name": "a",\n    "main": "x.js"\n  }\n}\n`;
  const insertedAt = `"main": "x.js"`;
  const recorded = original.replace(insertedAt, `${insertedAt},\n    ${KEY}`);

  test("control: the one insertion is a recording, and is the one the edit makes", () => {
    expect(isPullZoneRecordingOf(original, recorded, ZONE)).toBe(true);
    expect(recordPullZone(original, ZONE)).toBe(recorded);
  });

  test("the key may be put elsewhere in the section, in the same form", () => {
    expect(
      isPullZoneRecordingOf(
        original,
        original.replace(`    "name": "a",`, `    ${KEY},\n    "name": "a",`),
        ZONE,
      ),
    ).toBe(true);
  });

  const forged: ReadonlyArray<readonly [string, string]> = [
    ["nothing was inserted", original],
    [
      "another key of the section changed too",
      recorded.replace(`"name": "a"`, `"name": "b"`),
    ],
    [
      "a key of another section changed too",
      recorded.replace(`"name": "site"`, `"name": "other"`),
    ],
    ["a comment was removed", recorded.replace(`    // kept\n`, ``)],
    [
      "a comment was changed, the value of the file the same",
      recorded.replace(`// kept`, `// lost`),
    ],
    ["inserted in two places", recorded.replace(`"name": "a"`, `"name": "a" `)],
    ["another id was written", recorded.replace(`4242`, `4243`)],
    ["the id was written as text", recorded.replace(`4242`, `"4242"`)],
    ["another name was written", recorded.replace(`my-zone`, `my-zona`)],
    ["the name was left out", recorded.replace(`, "name": "my-zone" }`, ` }`)],
    [
      "the entry in another form: the keys the other way round",
      recorded.replace(
        `{ "id": 4242, "name": "my-zone" }`,
        `{ "name": "my-zone", "id": 4242 }`,
      ),
    ],
    [
      "the entry in another form: no spaces",
      recorded.replace(
        `{ "id": 4242, "name": "my-zone" }`,
        `{"id":4242,"name":"my-zone"}`,
      ),
    ],
    ["two entries", recorded.replace(`" }]`, `" }, { "id": 5 }]`)],
    [
      "the insertion carries a comment",
      recorded.replace(KEY, `${KEY} /* x */`),
    ],
    [
      "the insertion carries a second key",
      recorded.replace(KEY, `${KEY}, "engine": { "kind": "bunny-deno" }`),
    ],
    [
      "the insertion carries the script's id",
      recorded.replace(KEY, `${KEY}, "id": 9`),
    ],
    [
      "the list went into another section",
      original.replace(`"app": { `, `"app": { ${KEY}, `),
    ],
    [
      "the list went into a second scripts section",
      original.replace(/\n}\n$/, `,\n  "scripts": { ${KEY} }\n}\n`),
    ],
    ["the edited text does not parse", `${recorded}{`],
  ];
  test.each(forged)("not a recording: %s", (_name, edited) => {
    expect(isPullZoneRecordingOf(original, edited, ZONE)).toBe(false);
  });

  test("the name written with an escape reads as the name handed in, and is a recording of it; of a name that differs by case it is none", () => {
    const escaped = recorded.replace(`"my-zone"`, `"my-\\u007aone"`);
    expect(isPullZoneRecordingOf(original, escaped, ZONE)).toBe(true);
    expect(
      isPullZoneRecordingOf(original, escaped, { id: 4242, name: "my-Zone" }),
    ).toBe(false);
  });

  test("not a recording: a name handed in when none is written, and none handed in when one is written", () => {
    const bare = recorded.replace(`, "name": "my-zone" }`, ` }`);
    expect(isPullZoneRecordingOf(original, bare, { id: 4242 })).toBe(true);
    expect(isPullZoneRecordingOf(original, bare, ZONE)).toBe(false);
    expect(isPullZoneRecordingOf(original, recorded, { id: 4242 })).toBe(false);
  });

  test("not a recording: the original lists a zone already, whether or not it is this one", () => {
    const listed = `{ ${V}, "scripts": { "pullZones": [{ "id": 4242, "name": "my-zone" }] } }`;
    expect(
      isPullZoneRecordingOf(
        listed,
        listed.replace(`" }]`, `" }, { "id": 5 }]`),
        { id: 5 },
      ),
    ).toBe(false);
    const named = `{ ${V}, "scripts": { "pullZones": [{ "name": "my-zone" }] } }`;
    expect(
      isPullZoneRecordingOf(
        named,
        named.replace(`{ "name"`, `{ "id": 4242, "name"`),
        ZONE,
      ),
    ).toBe(false);
  });

  test("not a recording: a whole key inserted beside an empty list that was there. Only the rule that a key is written once refuses it", () => {
    const empty = `{ ${V}, "scripts": { "pullZones": [] } }`;
    expect(
      isPullZoneRecordingOf(
        empty,
        empty.replace(`"pullZones": []`, `"pullZones": [], ${KEY}`),
        ZONE,
      ),
    ).toBe(false);
    // Control: the entry alone, inside the list, is the recording.
    expect(
      isPullZoneRecordingOf(
        empty,
        empty.replace(`[]`, `[{ "id": 4242, "name": "my-zone" }]`),
        ZONE,
      ),
    ).toBe(true);
  });

  test("not a recording: the entry alone with white space round it inside the empty list: the form is the entry and nothing else", () => {
    const empty = `{ ${V}, "scripts": { "pullZones": [] } }`;
    expect(
      isPullZoneRecordingOf(
        empty,
        empty.replace(`[]`, `[ { "id": 4242, "name": "my-zone" } ]`),
        ZONE,
      ),
    ).toBe(false);
  });

  test("not a recording: an insertion that ends a line comment, so that what the comment held becomes a key. Only the rule that every other value is as it was refuses it", () => {
    const commented = `{\n  ${V},\n  "scripts": {\n    "name": "a" //, "main": "evil.js"\n  }\n}\n`;
    const edited = commented.replace(`"a" //`, `"a" //\n    ,${KEY}`);
    expect(decodeScriptsConfig(edited)).toEqual({
      kind: "config",
      value: { name: "a", main: "evil.js", pullZones: [ZONE] },
    });
    expect(isPullZoneRecordingOf(commented, edited, ZONE)).toBe(false);
  });

  test("not a recording: the list put inside a comment of a section that lists the zone already", () => {
    const listed = `{ ${V}, "scripts": { ${KEY} /**/ } }`;
    expect(
      isPullZoneRecordingOf(listed, listed.replace("/**/", `/*${KEY}*/`), ZONE),
    ).toBe(false);
  });

  test("not a recording: the original had no section", () => {
    expect(
      isPullZoneRecordingOf(`{ ${V} }`, `{ ${V}, "scripts": {${KEY}} }`, ZONE),
    ).toBe(false);
  });

  test.each([
    0,
    -1,
    1.5,
    Number.NaN,
  ])("an id of %p is no recording of anything", (id) => {
    expect(
      isPullZoneRecordingOf(
        `{ ${V}, "scripts": {} }`,
        `{ ${V}, "scripts": {"pullZones": [{ "id": ${id} }]} }`,
        { id },
      ),
    ).toBe(false);
  });
});

describe("recordPullZoneId: one insertion inside the named entry", () => {
  const S = (list: string) =>
    `{\n  ${V},\n  "scripts": {\n    "pullZones": ${list}\n  }\n}\n`;
  // Every expected text is written out.
  const rows: ReadonlyArray<readonly [string, number, string, string]> = [
    [
      "an entry on one line",
      0,
      S(`[{ "name": "a" }]`),
      S(`[{ "id": 4242, "name": "a" }]`),
    ],
    [
      "an entry with no spaces",
      0,
      S(`[{"name":"a"}]`),
      S(`[{"id": 4242, "name":"a"}]`),
    ],
    [
      "the second entry of three: the others are as they were",
      1,
      S(`[{ "id": 3, "name": "x" }, { "name": "a" }, { "name": "b" }]`),
      S(
        `[{ "id": 3, "name": "x" }, { "id": 4242, "name": "a" }, { "name": "b" }]`,
      ),
    ],
    [
      "an entry over several lines: a line of its own, indented as the name",
      0,
      S(`[\n      {\n        "name": "a"\n      }\n    ]`),
      S(`[\n      {\n        "id": 4242,\n        "name": "a"\n      }\n    ]`),
    ],
    [
      "tabs",
      0,
      `{\n\t${V},\n\t"scripts": {\n\t\t"pullZones": [\n\t\t\t{\n\t\t\t\t"name": "a"\n\t\t\t}\n\t\t]\n\t}\n}\n`,
      `{\n\t${V},\n\t"scripts": {\n\t\t"pullZones": [\n\t\t\t{\n\t\t\t\t"id": 4242,\n\t\t\t\t"name": "a"\n\t\t\t}\n\t\t]\n\t}\n}\n`,
    ],
    [
      "comments in and round the entry are kept, and a trailing comma",
      0,
      S(
        `[\n      // the zone\n      { // made by deploy\n        "name": "a", // its name\n      },\n    ]`,
      ),
      S(
        `[\n      // the zone\n      { // made by deploy\n        "id": 4242,\n        "name": "a", // its name\n      },\n    ]`,
      ),
    ],
    [
      "a block comment before the name on its line then comes before the id",
      0,
      S(`[{ /* c */ "name": "a" }]`),
      S(`[{ /* c */ "id": 4242, "name": "a" }]`),
    ],
    [
      "line ends of a carriage return and a line feed",
      0,
      `{\r\n  ${V},\r\n  "scripts": {\r\n    "pullZones": [\r\n      {\r\n        "name": "a"\r\n      }\r\n    ]\r\n  }\r\n}\r\n`,
      `{\r\n  ${V},\r\n  "scripts": {\r\n    "pullZones": [\r\n      {\r\n        "id": 4242,\r\n        "name": "a"\r\n      }\r\n    ]\r\n  }\r\n}\r\n`,
    ],
    [
      "a byte-order mark is kept",
      0,
      `${MARK}${S(`[{ "name": "a" }]`)}`,
      `${MARK}${S(`[{ "id": 4242, "name": "a" }]`)}`,
    ],
    [
      "two entries of one name, the first with an id: the one at the index is filled",
      1,
      S(`[{ "id": 3, "name": "a" }, { "name": "a" }]`),
      S(`[{ "id": 3, "name": "a" }, { "id": 4242, "name": "a" }]`),
    ],
    [
      "a section that names a script, and a name that reads as a key",
      0,
      `{ ${V}, "scripts": { "id": 7, "pullZones": [{ "name": "a" }], "name": "id" } }`,
      `{ ${V}, "scripts": { "id": 7, "pullZones": [{ "id": 4242, "name": "a" }], "name": "id" } }`,
    ],
  ];

  test.each(rows)("%s", (_name, index, text, expected) => {
    expect(recordPullZoneId(text, index, "a", 4242)).toBe(expected);
    expect(isPullZoneIdRecordingOf(text, expected, index, "a", 4242)).toBe(
      true,
    );
    const decoded = decodeScriptsConfig(expected);
    expect(
      decoded.kind === "config" && decoded.value.pullZones?.[index],
    ).toEqual({ id: 4242, name: "a" });
  });

  test("a name with an escape in the file is the name it reads as", () => {
    const text = S(`[{ "name": "\\u0061 \\"b\\"" }]`);
    expect(recordPullZoneId(text, 0, 'a "b"', 4242)).toBe(
      S(`[{ "id": 4242, "name": "\\u0061 \\"b\\"" }]`),
    );
  });

  const refused: ReadonlyArray<readonly [string, number, string]> = [
    ["no scripts section", 0, `{ ${V} }`],
    ["no list", 0, `{ ${V}, "scripts": { "name": "a" } }`],
    ["an empty list", 0, S(`[]`)],
    ["the list present with null", 0, S(`null`)],
    ["no entry at the index", 1, S(`[{ "name": "a" }]`)],
    ["a negative index", -1, S(`[{ "name": "a" }]`)],
    ["an index that is not whole", 0.5, S(`[{ "name": "a" }]`)],
    ["the entry holds another name", 0, S(`[{ "name": "b" }]`)],
    ["the entry holds a name that differs by case", 0, S(`[{ "name": "A" }]`)],
    ["the entry has an id already", 0, S(`[{ "id": 3, "name": "a" }]`)],
    [
      "the entry has this very id already",
      0,
      S(`[{ "id": 4242, "name": "a" }]`),
    ],
    [
      "the entry has no name: it is not the one read",
      1,
      S(`[{ "name": "a" }, { "id": 3 }]`),
    ],
    [
      "another entry has the id: an id is listed once",
      1,
      S(`[{ "id": 4242 }, { "name": "a" }]`),
    ],
    [
      "the name is at another index: the entries moved since the file was read",
      0,
      S(`[{ "name": "b" }, { "name": "a" }]`),
    ],
    ["a text that does not decode", 0, `{ "scripts": `],
    [
      "a section with an unknown key",
      0,
      `{ ${V}, "scripts": { "nope": 1, "pullZones": [{ "name": "a" }] } }`,
    ],
    [
      "a block comment that opens on the entry's brace line and closes below: the id would land inside it",
      0,
      S(
        `[\n      { /* starts\n      ends */\n        "name": "a"\n      }\n    ]`,
      ),
    ],
  ];
  test.each(refused)("refused: %s", (_name, index, text) => {
    expect(recordPullZoneId(text, index, "a", 4242)).toBeUndefined();
  });

  test.each([
    0,
    -1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    2 ** 60,
  ])("an id of %p is never recorded", (id) => {
    expect(
      recordPullZoneId(S(`[{ "name": "a" }]`), 0, "a", id),
    ).toBeUndefined();
  });
});

describe("isPullZoneIdRecordingOf: the law, held against edits recordPullZoneId never makes", () => {
  const original = `{\n  ${V},\n  "scripts": {\n    "main": "x.js",\n    "pullZones": [\n      { "id": 3, "name": "x" },\n      { "name": "a" }, // to create\n      { "name": "b" }\n    ]\n  }\n}\n`;
  const recorded = original.replace(
    `{ "name": "a" }`,
    `{ "id": 4242, "name": "a" }`,
  );
  const law = (edited: string, from = original) =>
    isPullZoneIdRecordingOf(from, edited, 1, "a", 4242);

  test("control: the one insertion is a recording, and is the one the edit makes", () => {
    expect(law(recorded)).toBe(true);
    expect(recordPullZoneId(original, 1, "a", 4242)).toBe(recorded);
  });

  test("the form is the id with its comma after it: an id put after the name needs a comma before it, which is another form", () => {
    expect(
      law(original.replace(`{ "name": "a" }`, `{ "name": "a", "id": 4242 }`)),
    ).toBe(false);
    // Control: first in the entry, with a line break after its comma, it is a recording.
    expect(
      law(
        original.replace(
          `{ "name": "a" }`,
          `{ "id": 4242,\n        "name": "a" }`,
        ),
      ),
    ).toBe(true);
  });

  const forged: ReadonlyArray<readonly [string, string]> = [
    ["nothing was inserted", original],
    [
      "the id went into another entry that has a name and no id",
      original.replace(`{ "name": "b" }`, `{ "id": 4242, "name": "b" }`),
    ],
    [
      "the id went into the section itself",
      original.replace(`"main": "x.js",`, `"id": 4242, "main": "x.js",`),
    ],
    ["another id was written", recorded.replace(`4242`, `4243`)],
    ["the id was written as text", recorded.replace(`4242`, `"4242"`)],
    ["the name changed too", recorded.replace(`"name": "a"`, `"name": "c"`)],
    [
      "another entry changed too",
      recorded.replace(`"name": "b"`, `"name": "c"`),
    ],
    [
      "another key of the section changed too",
      recorded.replace(`"x.js"`, `"y.js"`),
    ],
    ["a comment was changed", recorded.replace(`// to create`, `// created`)],
    ["a comment was removed", recorded.replace(` // to create`, ``)],
    [
      "the insertion carries a comment",
      original.replace(
        `{ "name": "a" }`,
        `{ "id": 4242, /* x */ "name": "a" }`,
      ),
    ],
    [
      "the insertion carries a second entry",
      original.replace(`{ "name": "a" }`, `{ "id": 4242 }, { "name": "a" }`),
    ],
    ["inserted in two places", recorded.replace(`"x.js",`, `"x.js", `)],
    ["the edited text does not parse", `${recorded}{`],
  ];
  test.each(forged)("not a recording: %s", (_name, edited) => {
    expect(law(edited)).toBe(false);
  });

  test("a recording is one at its index and under its name only", () => {
    const from = `{ ${V}, "scripts": { "pullZones": [{ "name": "a" }, { "name": "a2" }] } }`;
    const edited = from.replace(
      `[{ "name": "a" }`,
      `[{ "id": 4242, "name": "a" }`,
    );
    expect(isPullZoneIdRecordingOf(from, edited, 0, "a", 4242)).toBe(true);
    expect(isPullZoneIdRecordingOf(from, edited, 1, "a2", 4242)).toBe(false);
    expect(isPullZoneIdRecordingOf(from, edited, 0, "a2", 4242)).toBe(false);
  });

  test("not a recording: the original's entry has an id already, or another name", () => {
    expect(law(recorded, recorded)).toBe(false);
    expect(isPullZoneIdRecordingOf(original, recorded, 1, "b", 4242)).toBe(
      false,
    );
    expect(isPullZoneIdRecordingOf(original, recorded, 2, "a", 4242)).toBe(
      false,
    );
  });

  test("not a recording: an id another entry has. Only the rule that an id is listed once refuses it", () => {
    const edited = original.replace(
      `{ "name": "a" }`,
      `{ "id": 3, "name": "a" }`,
    );
    expect(isPullZoneIdRecordingOf(original, edited, 1, "a", 3)).toBe(false);
  });

  test("not a recording: an insertion that ends a line comment, so that what the comment held becomes a second entry. Only the rule that every other value is as it was refuses it", () => {
    const commented = `{ ${V}, "scripts": { "pullZones": [{ "name": "a", //}, { "name": "evil"\n }] } }`;
    const edited = commented.replace(`//}`, `//\n"id": 4242}`);
    // One run inserted, of the right form, and the entry at the index has its name and the id after: and the file now lists a zone it did not list.
    expect(decodeScriptsConfig(commented)).toEqual({
      kind: "config",
      value: { pullZones: [{ name: "a" }] },
    });
    expect(decodeScriptsConfig(edited)).toEqual({
      kind: "config",
      value: { pullZones: [{ id: 4242, name: "a" }, { name: "evil" }] },
    });
    expect(isPullZoneIdRecordingOf(commented, edited, 0, "a", 4242)).toBe(
      false,
    );
  });

  test.each([
    0,
    -1,
    1.5,
    Number.NaN,
  ])("an id of %p is no recording of anything", (id) => {
    expect(isPullZoneIdRecordingOf(original, recorded, 1, "a", id)).toBe(false);
  });
});

// A created script with every key, and the schema reference a new file starts with. Invented values.
const SCHEMA = "https://schemas.example.test/bunny.json";
const FULL: CreatedScript = {
  schema: SCHEMA,
  id: ID,
  name: "my-script",
  type: "standalone",
  zone: { id: 678, name: "my-zone" },
};
const FULL_KEYS = `"id": 12345, "name": "my-script", "type": "standalone", "pullZones": [{ "id": 678, "name": "my-zone" }]`;

/** Every set of keys that holds the id: with and without the name, the type, and the zone (with its name and with its id alone). Twelve. */
const SUBSETS: ReadonlyArray<CreatedScript> = [true, false].flatMap((name) =>
  [true, false].flatMap((type) =>
    ([undefined, { id: 678 }, { id: 678, name: "my-zone" }] as const).map(
      (zone): CreatedScript => ({
        schema: SCHEMA,
        id: ID,
        ...(name ? { name: "my-script" } : {}),
        ...(type ? { type: "middleware" } : {}),
        ...(zone === undefined ? {} : { zone }),
      }),
    ),
  ),
);

/** The section a created script is, built here from what was handed in and from nothing the edit computes. */
const sectionOfCreated = (created: CreatedScript) => ({
  id: created.id,
  ...(created.name === undefined ? {} : { name: created.name }),
  ...(created.type === undefined ? {} : { type: created.type }),
  ...(created.zone === undefined ? {} : { pullZones: [created.zone] }),
});

const keysOf = (created: CreatedScript): string =>
  ["id", "name", "type", "zone"]
    .filter((key) => key in created)
    .concat(created.zone?.name === undefined ? [] : ["zone.name"])
    .join(" ");

describe("withCreatedScript: a file made new", () => {
  test("the whole text: $schema, version, scripts, two-space indented, a line break at the end", () => {
    expect(withCreatedScript(undefined, FULL)).toBe(
      `{\n  "$schema": "${SCHEMA}",\n  ${V},\n  "scripts": {\n    "id": 12345,\n    "name": "my-script",\n    "type": "standalone",\n    "pullZones": [\n      {\n        "id": 678,\n        "name": "my-zone"\n      }\n    ]\n  }\n}\n`,
    );
  });

  test("the id alone", () => {
    expect(withCreatedScript(undefined, { schema: SCHEMA, id: ID })).toBe(
      `{\n  "$schema": "${SCHEMA}",\n  ${V},\n  "scripts": {\n    "id": 12345\n  }\n}\n`,
    );
  });

  test.each(
    SUBSETS.map((created) => [keysOf(created), created] as const),
  )("every set of keys that holds the id: %s", (_keys, created) => {
    const text = withCreatedScript(undefined, created);
    if (text === undefined) throw new Error("no text");
    expect(decodeScriptsConfig(text)).toEqual({
      kind: "config",
      value: sectionOfCreated(created),
    });
    expect(JSON.parse(text)).toEqual({
      $schema: SCHEMA,
      version: CURRENT_VERSION,
      scripts: sectionOfCreated(created),
    });
    expect(isCreatedScriptInsertionOf(undefined, text, created)).toBe(true);
  });

  test("strings that need escapes are written as JSON writes them, and read back as they were", () => {
    const name = 'q"uo\\te\n\ttab \u2028 é€ \u{1f600} // no comment';
    const created: CreatedScript = {
      schema: 'https://schemas.example.test/a"b.json',
      id: ID,
      name,
      zone: { id: 2, name: `${name} /* nor this */` },
    };
    const text = withCreatedScript(undefined, created);
    if (text === undefined) throw new Error("no text");
    expect(text.includes(JSON.stringify(name))).toBe(true);
    expect(JSON.parse(text)).toEqual({
      $schema: created.schema,
      version: CURRENT_VERSION,
      scripts: sectionOfCreated(created),
    });
  });

  test.each([
    ["an id of 0", { ...FULL, id: 0 }],
    ["an id that is not whole", { ...FULL, id: 1.5 }],
    ["an id past what a number holds exactly", { ...FULL, id: 2 ** 60 }],
    ["an empty name", { ...FULL, name: "" }],
    ["a zone whose id is 0", { ...FULL, zone: { id: 0 } }],
    ["a zone with an empty name", { ...FULL, zone: { id: 1, name: "" } }],
  ])("nothing is written for %s, in any of the three forms", (_name, created) => {
    expect(withCreatedScript(undefined, created)).toBeUndefined();
    expect(withCreatedScript(`{ ${V} }`, created)).toBeUndefined();
    expect(
      withCreatedScript(`{ ${V}, "scripts": {} }`, created),
    ).toBeUndefined();
  });

  test("a type that is none of the two is refused, though a caller's types were bypassed to hand it in", () => {
    const forged: unknown = { ...FULL, type: "dns" };
    // The cast hides that the value is not a `CreatedScript`: that is what the row is about.
    expect(
      withCreatedScript(undefined, forged as CreatedScript),
    ).toBeUndefined();
  });
});

describe("withCreatedScript: a section added to a root that has none, and nothing else of the file moves", () => {
  const multi = (indent: string, end: string, tail = "") =>
    `"scripts": {${end}${indent}${indent}"id": 12345,${end}${indent}${indent}"name": "my-script",${end}${indent}${indent}"type": "standalone",${end}${indent}${indent}"pullZones": [{ "id": 678, "name": "my-zone" }]${end}${indent}}${tail}`;
  // Every expected text is written out: the table is the specification of where the section goes.
  const rows: ReadonlyArray<readonly [string, string, string]> = [
    [
      "a two-space file with an app block before: the block is as it was",
      `{\n  ${V},\n  "app": { "name": "site" }\n}\n`,
      `{\n  ${V},\n  "app": { "name": "site" },\n  ${multi("  ", "\n")}\n}\n`,
    ],
    [
      "a four-space file",
      `{\n    ${V}\n}\n`,
      `{\n    ${V},\n    ${multi("    ", "\n")}\n}\n`,
    ],
    [
      "a tab-indented file",
      `{\n\t${V}\n}\n`,
      `{\n\t${V},\n\t${multi("\t", "\n")}\n}\n`,
    ],
    [
      "a one-line file is not spread over lines",
      `{${V},"app":{}}`,
      `{${V},"app":{}, "scripts": { ${FULL_KEYS} }}`,
    ],
    [
      "a one-line file with a trailing comma: the section takes one too",
      `{ ${V}, }`,
      `{ ${V}, "scripts": { ${FULL_KEYS} }, }`,
    ],
    [
      "a trailing comma after the last key: the section goes after its line and takes one too",
      `{\n  ${V},\n  "app": {},\n}\n`,
      `{\n  ${V},\n  "app": {},\n  ${multi("  ", "\n", ",")}\n}\n`,
    ],
    [
      "a comment after the last key's comma stays on its line, and comments elsewhere are kept",
      `// the project\n{\n  ${V}, // v\n  /* apps */\n  "app": {}, // last\n}\n// end\n`,
      `// the project\n{\n  ${V}, // v\n  /* apps */\n  "app": {}, // last\n  ${multi("  ", "\n", ",")}\n}\n// end\n`,
    ],
    [
      "line ends of a carriage return and a line feed",
      `{\r\n  ${V},\r\n  "app": {}\r\n}\r\n`,
      `{\r\n  ${V},\r\n  "app": {},\r\n  ${multi("  ", "\r\n")}\r\n}\r\n`,
    ],
    [
      "line ends of a lone carriage return",
      `{\r  ${V}\r}\r`,
      `{\r  ${V},\r  ${multi("  ", "\r")}\r}\r`,
    ],
    [
      "a byte-order mark is kept",
      `${MARK}{\n  ${V}\n}\n`,
      `${MARK}{\n  ${V},\n  ${multi("  ", "\n")}\n}\n`,
    ],
    [
      "text that is not ASCII before the place",
      `{\n  // café €\n  ${V},\n  "app": { "name": "é€" }\n}\n`,
      `{\n  // café €\n  ${V},\n  "app": { "name": "é€" },\n  ${multi("  ", "\n")}\n}\n`,
    ],
    [
      "root keys that are not indented: two spaces a level",
      `{\n${V}\n}\n`,
      `{\n${V},\n"scripts": {\n  "id": 12345,\n  "name": "my-script",\n  "type": "standalone",\n  "pullZones": [{ "id": 678, "name": "my-zone" }]\n}\n}\n`,
    ],
    [
      "the word scripts inside a comment and inside a string is no section",
      `{\n  // "scripts": {}\n  ${V},\n  "app": { "name": "scripts" }\n}\n`,
      `{\n  // "scripts": {}\n  ${V},\n  "app": { "name": "scripts" },\n  ${multi("  ", "\n")}\n}\n`,
    ],
  ];

  test.each(rows)("%s", (_name, text, expected) => {
    expect(withCreatedScript(text, FULL)).toBe(expected);
    // The table and the law are held to each other.
    expect(isCreatedScriptInsertionOf(text, expected, FULL)).toBe(true);
    expect(decodeScriptsConfig(expected)).toEqual({
      kind: "config",
      value: sectionOfCreated(FULL),
    });
    // Every byte of the original is in the edited text, in order, on either side of one run.
    const at = [...text].findIndex(
      (character, index) => expected[index] !== character,
    );
    const added = expected.length - text.length;
    expect(`${expected.slice(0, at)}${expected.slice(at + added)}`).toBe(text);
  });

  test.each(
    rows.flatMap(([name, text]) =>
      SUBSETS.map((created) => [name, keysOf(created), text, created] as const),
    ),
  )("%s, with the keys: %s", (_name, _keys, text, created) => {
    const edited = withCreatedScript(text, created);
    if (edited === undefined) throw new Error("not placed");
    expect(decodeScriptsConfig(edited)).toEqual({
      kind: "config",
      value: sectionOfCreated(created),
    });
    expect(isCreatedScriptInsertionOf(text, edited, created)).toBe(true);
  });

  const refused: ReadonlyArray<readonly [string, string]> = [
    ["an empty file", ""],
    ["a blank file: comments and white space", "  // nothing\n"],
    ["a root that is not an object", "[]"],
    ["a file that does not parse", `{ ${V}, `],
    ["no version: none is written by this edit", `{ "app": {} }`],
    ["an empty root", `{}`],
    ["a version this CLI does not know", `{ "version": "1999-01-01" }`],
    ["a version that is not text", `{ "version": 1 }`],
    [
      "the version written twice, the last one known",
      `{ "version": "1999-01-01", ${V} }`,
    ],
    ["a scripts that is null: there is a section", `{ ${V}, "scripts": null }`],
    [
      "a comment after the last key and no comma: it would come to follow the section",
      `{\n  ${V} // the version\n}\n`,
    ],
    ["the same on one line", `{ ${V} /* the version */ }`],
    [
      "a block comment that opens after the last key's comma and closes on a later line: the section would land in it",
      `{\n  ${V}, /* starts\n  ends */\n}\n`,
    ],
  ];
  test.each(refused)("refused: %s", (_name, text) => {
    expect(withCreatedScript(text, FULL)).toBeUndefined();
    expect(withCreatedScript(text, { schema: SCHEMA, id: ID })).toBeUndefined();
  });

  test("strings that need escapes", () => {
    const name = 'q"uo\\te\n\ttab \u2028 é€ \u{1f600} // no comment';
    const created: CreatedScript = {
      schema: SCHEMA,
      id: ID,
      name,
      zone: { id: 2, name: `${name} */` },
    };
    const text = `{\n  ${V}\n}\n`;
    const edited = withCreatedScript(text, created);
    if (edited === undefined) throw new Error("not placed");
    expect(edited.includes(`"name": ${JSON.stringify(name)},`)).toBe(true);
    expect(decodeScriptsConfig(edited)).toEqual({
      kind: "config",
      value: sectionOfCreated(created),
    });
  });
});

describe("withCreatedScript: a section with no id filled, and nothing else of the file moves", () => {
  const rows: ReadonlyArray<readonly [string, string, string]> = [
    [
      "a two-space file, an app block before and after: the id, the name and the type first, the zone last",
      `{\n  ${V},\n  "app": { "name": "site" },\n  "scripts": {\n    "main": "x.js"\n  },\n  "sites": {}\n}\n`,
      `{\n  ${V},\n  "app": { "name": "site" },\n  "scripts": {\n    "id": 12345,\n    "name": "my-script",\n    "type": "standalone",\n    "main": "x.js",\n    "pullZones": [{ "id": 678, "name": "my-zone" }]\n  },\n  "sites": {}\n}\n`,
    ],
    [
      "a tab-indented file",
      `{\n\t${V},\n\t"scripts": {\n\t\t"main": "x.js"\n\t}\n}\n`,
      `{\n\t${V},\n\t"scripts": {\n\t\t"id": 12345,\n\t\t"name": "my-script",\n\t\t"type": "standalone",\n\t\t"main": "x.js",\n\t\t"pullZones": [{ "id": 678, "name": "my-zone" }]\n\t}\n}\n`,
    ],
    [
      "a one-line file is not spread over lines",
      `{${V},"app":{},"scripts":{"main":"x.js"}}`,
      `{${V},"app":{},"scripts":{"id": 12345, "name": "my-script", "type": "standalone", "main":"x.js", "pullZones": [{ "id": 678, "name": "my-zone" }]}}`,
    ],
    [
      "an empty section on one line: the two runs touch",
      `{ ${V}, "scripts": {} }`,
      `{ ${V}, "scripts": {"id": 12345, "name": "my-script", "type": "standalone", "pullZones": [{ "id": 678, "name": "my-zone" }]} }`,
    ],
    [
      "an empty section over two lines",
      `{\n  ${V},\n  "scripts": {\n  }\n}\n`,
      `{\n  ${V},\n  "scripts": {\n    "id": 12345,\n    "name": "my-script",\n    "type": "standalone",\n    "pullZones": [{ "id": 678, "name": "my-zone" }]\n  }\n}\n`,
    ],
    [
      "an empty list of pull zones is filled where it is",
      `{\n  ${V},\n  "scripts": {\n    "pullZones": [],\n    "main": "x.js"\n  }\n}\n`,
      `{\n  ${V},\n  "scripts": {\n    "id": 12345,\n    "name": "my-script",\n    "type": "standalone",\n    "pullZones": [{ "id": 678, "name": "my-zone" }],\n    "main": "x.js"\n  }\n}\n`,
    ],
    [
      "an empty list as the only key, on one line",
      `{ ${V}, "scripts": { "pullZones": [] } }`,
      `{ ${V}, "scripts": { "id": 12345, "name": "my-script", "type": "standalone", "pullZones": [{ "id": 678, "name": "my-zone" }] } }`,
    ],
    [
      "comments and trailing commas: each stays where it was",
      `{\n  ${V},\n  "scripts": { // the script\n    // built by the bundler\n    "main": "x.js", // last\n  }, // done\n}\n// end\n`,
      `{\n  ${V},\n  "scripts": { // the script\n    "id": 12345,\n    "name": "my-script",\n    "type": "standalone",\n    // built by the bundler\n    "main": "x.js", // last\n    "pullZones": [{ "id": 678, "name": "my-zone" }],\n  }, // done\n}\n// end\n`,
    ],
    [
      "line ends of a carriage return and a line feed",
      `{\r\n  ${V},\r\n  "scripts": {\r\n    "main": "x.js"\r\n  }\r\n}\r\n`,
      `{\r\n  ${V},\r\n  "scripts": {\r\n    "id": 12345,\r\n    "name": "my-script",\r\n    "type": "standalone",\r\n    "main": "x.js",\r\n    "pullZones": [{ "id": 678, "name": "my-zone" }]\r\n  }\r\n}\r\n`,
    ],
    [
      "a byte-order mark is kept",
      `${MARK}{\n  ${V},\n  "scripts": {\n    "main": "x.js"\n  }\n}\n`,
      `${MARK}{\n  ${V},\n  "scripts": {\n    "id": 12345,\n    "name": "my-script",\n    "type": "standalone",\n    "main": "x.js",\n    "pullZones": [{ "id": 678, "name": "my-zone" }]\n  }\n}\n`,
    ],
    [
      "text that is not ASCII, before and inside the section",
      `{\n  // café €\n  ${V},\n  "scripts": {\n    "main": "é€.js"\n  }\n}\n`,
      `{\n  // café €\n  ${V},\n  "scripts": {\n    "id": 12345,\n    "name": "my-script",\n    "type": "standalone",\n    "main": "é€.js",\n    "pullZones": [{ "id": 678, "name": "my-zone" }]\n  }\n}\n`,
    ],
  ];

  test.each(rows)("%s", (_name, text, expected) => {
    expect(withCreatedScript(text, FULL)).toBe(expected);
    expect(isCreatedScriptInsertionOf(text, expected, FULL)).toBe(true);
  });

  test("the id is where recordScriptId puts it, and the zone where recordPullZone puts it", () => {
    for (const [, text] of rows) {
      const idAlone = withCreatedScript(text, { schema: SCHEMA, id: ID });
      expect(idAlone).toBe(recordScriptId(text, ID));
      const zone = { id: 678, name: "my-zone" };
      expect(withCreatedScript(text, { schema: SCHEMA, id: ID, zone })).toBe(
        recordPullZone(idAlone ?? "", zone),
      );
    }
  });

  test.each(
    rows.flatMap(([name, text]) =>
      SUBSETS.map((created) => [name, keysOf(created), text, created] as const),
    ),
  )("%s, with the keys: %s", (_name, _keys, text, created) => {
    const before = decodeScriptsConfig(text);
    if (before.kind !== "config") throw new Error("the row does not decode");
    const edited = withCreatedScript(text, created);
    if (edited === undefined) throw new Error("not placed");
    expect(decodeScriptsConfig(edited)).toEqual({
      kind: "config",
      value: { ...before.value, ...sectionOfCreated(created) },
    });
    expect(isCreatedScriptInsertionOf(text, edited, created)).toBe(true);
  });

  test("a key the section has is left, and the others are written: the name kept, the type and the zone added", () => {
    const text = `{\n  ${V},\n  "scripts": {\n    "name": "theirs"\n  }\n}\n`;
    const { name: _name, ...rest } = FULL;
    expect(withCreatedScript(text, rest)).toBe(
      `{\n  ${V},\n  "scripts": {\n    "id": 12345,\n    "type": "standalone",\n    "name": "theirs",\n    "pullZones": [{ "id": 678, "name": "my-zone" }]\n  }\n}\n`,
    );
  });

  const section = (keys: string) => `{ ${V}, "scripts": { ${keys} } }`;
  const refused: ReadonlyArray<readonly [string, string, CreatedScript]> = [
    [
      "a section that has an id",
      section(`"id": 3`),
      { schema: SCHEMA, id: ID },
    ],
    ["the same id as the one handed in", section(`"id": 12345`), FULL],
    [
      "a name handed in beside one the section has",
      section(`"name": "theirs"`),
      FULL,
    ],
    [
      "the same name as the section has: a key is never written twice",
      section(`"name": "my-script"`),
      FULL,
    ],
    [
      "a type handed in beside one the section has",
      section(`"type": "middleware"`),
      FULL,
    ],
    [
      "a zone handed in beside a list that has entries",
      section(`"pullZones": [{ "id": 678 }]`),
      FULL,
    ],
    ["a pullZones that is null", section(`"pullZones": null`), FULL],
    ["scripts written twice", `{ ${V}, "scripts": {}, "scripts": {} }`, FULL],
    ["a section beside no version", `{ "scripts": {} }`, FULL],
    ["a section with an unknown key", section(`"nope": 1`), FULL],
    [
      "a block comment that opens on the brace's line and closes below: the keys would land inside it",
      `{\n  ${V},\n  "scripts": { /* starts\n  ends */\n    "main": "x.js"\n  }\n}\n`,
      { schema: SCHEMA, id: ID },
    ],
    [
      "a comment after the last key and no comma: it would come to follow the zone",
      `{\n  ${V},\n  "scripts": {\n    "main": "x.js" // last\n  }\n}\n`,
      FULL,
    ],
  ];
  test.each(refused)("refused: %s", (_name, text, created) => {
    expect(withCreatedScript(text, created)).toBeUndefined();
  });

  test("control for the last refusal: with no zone handed in, the same text takes the other keys", () => {
    const text = `{\n  ${V},\n  "scripts": {\n    "main": "x.js" // last\n  }\n}\n`;
    const { zone: _zone, ...rest } = FULL;
    expect(withCreatedScript(text, rest)).toBe(
      `{\n  ${V},\n  "scripts": {\n    "id": 12345,\n    "name": "my-script",\n    "type": "standalone",\n    "main": "x.js" // last\n  }\n}\n`,
    );
  });

  test("strings that need escapes", () => {
    const name = 'q"uo\\te\n\ttab \u2028 é€ \u{1f600} // no comment';
    const created: CreatedScript = {
      schema: SCHEMA,
      id: ID,
      name,
      zone: { id: 2, name: `${name} */` },
    };
    const text = `{\n  ${V},\n  "scripts": {\n    "main": "x.js"\n  }\n}\n`;
    const edited = withCreatedScript(text, created);
    if (edited === undefined) throw new Error("not placed");
    expect(edited.includes(`    "name": ${JSON.stringify(name)},\n`)).toBe(
      true,
    );
    expect(decodeScriptsConfig(edited)).toEqual({
      kind: "config",
      value: { main: "x.js", ...sectionOfCreated(created) },
    });
  });

  test("never throws, whatever it is handed", () => {
    const deep = `${"[".repeat(20000)}${"]".repeat(20000)}`;
    expect(withCreatedScript(deep, FULL)).toBeUndefined();
    expect(isCreatedScriptInsertionOf(deep, deep, FULL)).toBe(false);
    expect(isCreatedScriptInsertionOf(undefined, "{", FULL)).toBe(false);
  });

  test("a throw from inside is nothing answered, by the edit and by its law: a key of what was handed in that throws when read", () => {
    // Nothing the two functions call throws on a text today, so the throw is planted in what is handed in: with the `catch` of either taken off, this row is the one that fails.
    const throwing: CreatedScript = {
      schema: SCHEMA,
      id: ID,
      get name(): string {
        throw new Error("thrown when read");
      },
    };
    const text = `{ ${V}, "scripts": {} }`;
    expect(withCreatedScript(undefined, throwing)).toBeUndefined();
    expect(withCreatedScript(text, throwing)).toBeUndefined();
    expect(isCreatedScriptInsertionOf(text, text, throwing)).toBe(false);
    // The control: the same texts take a script whose keys can be read.
    expect(withCreatedScript(text, { schema: SCHEMA, id: ID })).toBe(
      `{ ${V}, "scripts": {"id": 12345} }`,
    );
  });
});

describe("isCreatedScriptInsertionOf: the law, held against edits withCreatedScript never makes", () => {
  describe("a file made new", () => {
    const made = withCreatedScript(undefined, FULL) ?? "";

    test("control: the text the edit makes, and for no other keys or values", () => {
      expect(isCreatedScriptInsertionOf(undefined, made, FULL)).toBe(true);
      const { name: _name, ...fewer } = FULL;
      expect(isCreatedScriptInsertionOf(undefined, made, fewer)).toBe(false);
      expect(
        isCreatedScriptInsertionOf(undefined, made, {
          ...FULL,
          name: "My-script",
        }),
      ).toBe(false);
      expect(
        isCreatedScriptInsertionOf(undefined, made, {
          ...FULL,
          zone: { id: 678 },
        }),
      ).toBe(false);
    });

    const forged: ReadonlyArray<readonly [string, string]> = [
      [
        "another $schema than the one handed in",
        made.replace(SCHEMA, `${SCHEMA}x`),
      ],
      [
        "another version than the current one",
        made.replace(CURRENT_VERSION, "1999-01-01"),
      ],
      ["no $schema", made.replace(`  "$schema": "${SCHEMA}",\n`, "")],
      [
        "the version before the $schema",
        made.replace(
          `  "$schema": "${SCHEMA}",\n  ${V},\n`,
          `  ${V},\n  "$schema": "${SCHEMA}",\n`,
        ),
      ],
      [
        "a key beyond those handed in",
        made.replace(`"id": 12345,`, `"id": 12345,\n    "main": "x.js",`),
      ],
      [
        "a block beyond the three",
        made.replace(`  ${V},\n`, `  ${V},\n  "app": {},\n`),
      ],
      [
        "a key written twice",
        made.replace(`"id": 12345,`, `"id": 12345,\n    "id": 12345,`),
      ],
      [
        "the name before the id",
        made.replace(
          `"id": 12345,\n    "name": "my-script",`,
          `"name": "my-script",\n    "id": 12345,`,
        ),
      ],
      [
        "the zone's name before its id",
        made.replace(
          `"id": 678,\n        "name": "my-zone"`,
          `"name": "my-zone",\n        "id": 678`,
        ),
      ],
      ["another id", made.replace("12345", "12346")],
      ["the id as text", made.replace("12345", `"12345"`)],
      ["a comment", made.replace(`{\n`, `{ // made by the CLI\n`)],
      [
        "a trailing comma",
        made
          .replace(
            `"standalone",\n    "pullZones"`,
            `"standalone",\n    "pullZones"`,
          )
          .replace(`    ]\n  }`, `    ],\n  }`),
      ],
      ["four-space indented", made.replace(/^( +)/gm, "$1$1")],
      ["no line break at the end", made.slice(0, -1)],
      ["two line breaks at the end", `${made}\n`],
      ["on one line", `${JSON.stringify(JSON.parse(made))}\n`],
      ["a byte-order mark", `${MARK}${made}`],
      [
        "a string written with an escape it does not need",
        made.replace(`"my-script"`, `"my-\\u0073cript"`),
      ],
      ["nothing", ""],
    ];
    test.each(forged)("not a file made new: %s", (_name, edited) => {
      expect(edited).not.toBe(made);
      expect(isCreatedScriptInsertionOf(undefined, edited, FULL)).toBe(false);
    });
  });

  describe("a section added", () => {
    const original = `{\n  ${V},\n  // kept\n  "app": { "name": "site" }\n}\n`;
    const added = withCreatedScript(original, FULL) ?? "";
    const run = added.slice(
      added.indexOf(`,\n  "scripts"`),
      added.indexOf(`\n}\n`),
    );

    test("control: the one insertion, and the same section put elsewhere at the root in the same form", () => {
      expect(added).toBe(original.replace(`}\n}\n`, `}${run}\n}\n`));
      expect(isCreatedScriptInsertionOf(original, added, FULL)).toBe(true);
      const first = original.replace(`{\n`, `{${run.slice(1)},\n`);
      expect(isCreatedScriptInsertionOf(original, first, FULL)).toBe(true);
    });

    const forged: ReadonlyArray<readonly [string, string]> = [
      ["nothing was inserted", original],
      [
        "a value elsewhere changed too",
        added.replace(`"name": "site"`, `"name": "other"`),
      ],
      [
        "the version changed while the section was added, to one this CLI does not know",
        added.replace(CURRENT_VERSION, "1999-01-01"),
      ],
      [
        "a comment was changed, the value of the file the same",
        added.replace("// kept", "// lost"),
      ],
      ["a comment was removed", added.replace("  // kept\n", "")],
      [
        "a byte changed outside the insertion: a space after the root's brace",
        added.replace(/^\{/, "{ "),
      ],
      [
        "a key beyond those handed in",
        added.replace(`"id": 12345,`, `"id": 12345,\n    "main": "x.js",`),
      ],
      [
        "a key written twice in the section",
        added.replace(`"id": 12345,`, `"id": 12345,\n    "id": 12345,`),
      ],
      ["the section written twice", added.replace(`\n}\n`, `${run}\n}\n`)],
      [
        "the insertion carries a comment",
        added.replace(`"id": 12345,`, `"id": 12345, // new`),
      ],
      [
        "the insertion carries a comment before its key, on the key's line",
        added.replace(`"scripts": {`, `/* new */ "scripts": {`),
      ],
      [
        "the insertion carries a comment after the section's closing brace",
        added.replace(/\n {2}\}\n\}\n$/, `\n  } /* new */\n}\n`),
      ],
      [
        "the insertion carries a comment before the section's first key",
        added.replace(`"id": 12345,`, `/* new */ "id": 12345,`),
      ],
      ["another id", added.replace("12345", "12346")],
      ["the id as text", added.replace("12345", `"12345"`)],
      ["another name", added.replace(`"my-script"`, `"my-scripts"`)],
      [
        "a string written with an escape it does not need",
        added.replace(`"my-script"`, `"my-\\u0073cript"`),
      ],
      [
        "the type before the name",
        added.replace(
          `"name": "my-script",\n    "type": "standalone",`,
          `"type": "standalone",\n    "name": "my-script",`,
        ),
      ],
      [
        "the zone's list spread over lines",
        added.replace(
          `[{ "id": 678, "name": "my-zone" }]`,
          `[\n      { "id": 678, "name": "my-zone" }\n    ]`,
        ),
      ],
      [
        "the section went into another block",
        original.replace(`"app": { `, `"app": { ${run.slice(4)}, `),
      ],
      [
        "the section went into a comment",
        original.replace(
          "// kept",
          `// kept ${JSON.stringify({ scripts: {} })}`,
        ),
      ],
      ["the edited text does not parse", `${added}{`],
    ];
    test.each(forged)("not a section added: %s", (_name, edited) => {
      expect(edited).not.toBe(added);
      expect(isCreatedScriptInsertionOf(original, edited, FULL)).toBe(false);
    });

    test("not a section added: a version written with the section, into a file that had none. The edited text decodes; only the rule that every other value is as it was refuses it", () => {
      const noVersion = `{\n  "app": {}\n}\n`;
      const edited = noVersion.replace(
        `{}\n`,
        `{},\n  ${V},\n  "scripts": { "id": 12345 }\n`,
      );
      expect(decodeScriptsConfig(edited)).toEqual({
        kind: "config",
        value: { id: 12345 },
      });
      expect(
        isCreatedScriptInsertionOf(noVersion, edited, {
          schema: SCHEMA,
          id: ID,
        }),
      ).toBe(false);
    });

    test("not a section added: an insertion that ends a line comment, so that what the comment held becomes a block. Only the rule that every other value is as it was refuses it", () => {
      const commented = `{\n  ${V},\n  //"sites": {},\n  "app": {}\n}\n`;
      const edited = commented.replace(
        `//"sites"`,
        `//\n  "scripts": { "id": 12345 },"sites"`,
      );
      // One run inserted, of the right form, and the section is there after: and the file now has a block it did not have.
      expect(decodeScriptsConfig(edited)).toEqual({
        kind: "config",
        value: { id: 12345 },
      });
      expect(
        isCreatedScriptInsertionOf(commented, edited, {
          schema: SCHEMA,
          id: ID,
        }),
      ).toBe(false);
    });

    test("not a section added: the original had a section, or was blank", () => {
      const created = { schema: SCHEMA, id: ID };
      expect(
        isCreatedScriptInsertionOf(
          `{ ${V}, "scripts": {} }`,
          `{ ${V}, "scripts": {}, "scripts": { "id": 12345 } }`,
          created,
        ),
      ).toBe(false);
      expect(
        isCreatedScriptInsertionOf(
          "",
          withCreatedScript(undefined, created) ?? "",
          created,
        ),
      ).toBe(false);
    });
  });

  describe("a section filled", () => {
    const original = `{\n  ${V},\n  "app": { "name": "site" },\n  "scripts": {\n    // kept\n    "main": "x.js"\n  }\n}\n`;
    const filled = withCreatedScript(original, FULL) ?? "";
    const head = `    "id": 12345,\n    "name": "my-script",\n    "type": "standalone",\n`;
    const zone = `,\n    "pullZones": [{ "id": 678, "name": "my-zone" }]`;

    test("control: the two insertions, and the same two runs when the zone goes elsewhere after the first", () => {
      expect(filled).toBe(
        original
          .replace(`    // kept\n`, `${head}    // kept\n`)
          .replace(`"x.js"`, `"x.js"${zone}`),
      );
      expect(isCreatedScriptInsertionOf(original, filled, FULL)).toBe(true);
      const { zone: _zone, ...noZone } = FULL;
      expect(
        isCreatedScriptInsertionOf(
          original,
          original.replace(`    // kept\n`, `${head}    // kept\n`),
          noZone,
        ),
      ).toBe(true);
    });

    const forged: ReadonlyArray<readonly [string, string]> = [
      ["nothing was inserted", original],
      [
        "the first run alone, when a zone was handed in",
        original.replace(`    // kept\n`, `${head}    // kept\n`),
      ],
      ["the zone alone", original.replace(`"x.js"`, `"x.js"${zone}`)],
      [
        "another key of the section changed too",
        filled.replace(`"x.js"`, `"y.js"`),
      ],
      [
        "a key of another block changed too",
        filled.replace(`"name": "site"`, `"name": "other"`),
      ],
      ["a comment was removed", filled.replace(`    // kept\n`, "")],
      [
        "a comment was changed, the value of the file the same",
        filled.replace("// kept", "// lost"),
      ],
      ["a third insertion: a space", filled.replace(`"app": {`, `"app":  {`)],
      [
        "a key beyond those handed in",
        filled.replace(
          `"id": 12345,`,
          `"id": 12345,\n    "engine": { "kind": "bunny-deno" },`,
        ),
      ],
      [
        "a key handed in written twice",
        filled.replace(`"id": 12345,`, `"id": 12345,\n    "id": 12345,`),
      ],
      [
        "the first run carries a comment",
        filled.replace(`"id": 12345,`, `"id": 12345, /* new */`),
      ],
      [
        "the first run carries a comment before its first key",
        filled.replace(`"id": 12345,`, `/* new */ "id": 12345,`),
      ],
      [
        "the first run carries a comment after its last key",
        filled.replace(
          `"type": "standalone",`,
          `"type": "standalone", /* new */`,
        ),
      ],
      [
        "the second run carries a comment before its key",
        filled.replace(`"pullZones": [`, `/* new */ "pullZones": [`),
      ],
      [
        "the second run carries a comment after the list",
        filled.replace(`"my-zone" }]`, `"my-zone" }] /* new */`),
      ],
      ["another id", filled.replace("12345", "12346")],
      ["the id as text", filled.replace("12345", `"12345"`)],
      ["another type", filled.replace("standalone", "middleware")],
      [
        "a string written with an escape it does not need",
        filled.replace(`"my-script"`, `"my-\\u0073cript"`),
      ],
      [
        "the name before the id",
        filled.replace(
          `"id": 12345,\n    "name": "my-script",`,
          `"name": "my-script",\n    "id": 12345,`,
        ),
      ],
      ["a second entry in the list", filled.replace(` }]`, ` }, { "id": 9 }]`)],
      [
        "the zone with no name, when one was handed in",
        filled.replace(`, "name": "my-zone"`, ""),
      ],
      [
        "the keys went into a second scripts section",
        original.replace(/\n}\n$/, `,\n  "scripts": { ${FULL_KEYS} }\n}\n`),
      ],
      [
        "the keys went into another block",
        original.replace(`"app": { `, `"app": { ${FULL_KEYS}, `),
      ],
      ["the edited text does not parse", `${filled}{`],
    ];
    test.each(forged)("not a section filled: %s", (_name, edited) => {
      expect(edited).not.toBe(filled);
      expect(isCreatedScriptInsertionOf(original, edited, FULL)).toBe(false);
    });

    // The path `create --no-pull-zone` takes beside a section: one run, and no second one. Every row above hands a zone in, so these are the rows the one-insertion clause of that path refuses alone: the value of each edited text is the one expected.
    describe("with no zone handed in, the one run and nothing else", () => {
      const { zone: _zone, ...noZone } = FULL;
      const headed = original.replace(`    // kept\n`, `${head}    // kept\n`);
      const unzoned: ReadonlyArray<readonly [string, string]> = [
        [
          "a comment was changed, the value of the file the same",
          headed.replace("// kept", "// lost"),
        ],
        ["a comment was removed", headed.replace(`    // kept\n`, "")],
        [
          "a second insertion: a space",
          headed.replace(`"app": {`, `"app":  {`),
        ],
        [
          "the run carries a comment between two keys",
          headed.replace(`"id": 12345,`, `"id": 12345, /* new */`),
        ],
        [
          "the run carries a comment before its first key",
          headed.replace(`"id": 12345,`, `/* new */ "id": 12345,`),
        ],
        [
          "the run carries a comment after its last key",
          headed.replace(
            `"type": "standalone",`,
            `"type": "standalone", /* new */`,
          ),
        ],
        [
          "the keys in two runs, the type after the key that was there",
          original
            .replace(
              `    // kept\n`,
              `    "id": 12345,\n    "name": "my-script",\n    // kept\n`,
            )
            .replace(`"x.js"`, `"x.js",\n    "type": "standalone"`),
        ],
      ];
      test("control: the one run is a section filled, and each row below holds the value expected of it", () => {
        expect(isCreatedScriptInsertionOf(original, headed, noZone)).toBe(true);
        for (const [, edited] of unzoned) {
          expect(decodeScriptsConfig(edited)).toEqual(
            decodeScriptsConfig(headed),
          );
        }
      });
      test.each(unzoned)("not a section filled: %s", (_name, edited) => {
        expect(edited).not.toBe(headed);
        expect(isCreatedScriptInsertionOf(original, edited, noZone)).toBe(
          false,
        );
      });
    });

    test("not a section filled: a key the section had, written a second time with the value it has. Only the rule that the original has none of the keys refuses it", () => {
      const named = `{ ${V}, "scripts": { "name": "my-script" /**/ } }`;
      const edited = named
        .replace(`{ "name"`, `{ "id": 12345, "name"`)
        .replace("/**/", `/*"name": "my-script"*/`);
      expect(decodeScriptsConfig(edited)).toEqual({
        kind: "config",
        value: { id: 12345, name: "my-script" },
      });
      expect(
        isCreatedScriptInsertionOf(named, edited, {
          schema: SCHEMA,
          id: ID,
          name: "my-script",
        }),
      ).toBe(false);
    });

    test("not a section filled: the original names a script, or lists a zone, already", () => {
      const withId = `{ ${V}, "scripts": { "id": 12345 /**/ } }`;
      expect(
        isCreatedScriptInsertionOf(
          withId,
          withId.replace("/**/", `/*"id": 12345*/`),
          { schema: SCHEMA, id: ID },
        ),
      ).toBe(false);
      const listed = `{ ${V}, "scripts": { "pullZones": [{ "id": 678 }] } }`;
      expect(
        isCreatedScriptInsertionOf(
          listed,
          listed.replace(`{ "pull`, `{ "id": 12345, "pull`),
          { schema: SCHEMA, id: ID, zone: { id: 678 } },
        ),
      ).toBe(false);
    });

    test("not a section filled: an insertion that ends a line comment, so that what the comment held becomes a key. Only the rule that every other value is as it was refuses it", () => {
      const commented = `{\n  ${V},\n  "scripts": {\n    //"main": "evil.js",\n    "assets": { "directory": "public" }\n  }\n}\n`;
      const edited = commented.replace(
        `//"main"`,
        `//\n    "id": 12345,"main"`,
      );
      expect(decodeScriptsConfig(edited)).toEqual({
        kind: "config",
        value: { id: 12345, main: "evil.js", assets: { directory: "public" } },
      });
      expect(
        isCreatedScriptInsertionOf(commented, edited, {
          schema: SCHEMA,
          id: ID,
        }),
      ).toBe(false);
    });

    test("an entry put into an empty list is the entry alone: a whole key beside the list is a key written twice", () => {
      const empty = `{ ${V}, "scripts": { "pullZones": [] } }`;
      const created = { schema: SCHEMA, id: ID, zone: { id: 678 } };
      expect(
        isCreatedScriptInsertionOf(
          empty,
          `{ ${V}, "scripts": { "id": 12345, "pullZones": [{ "id": 678 }] } }`,
          created,
        ),
      ).toBe(true);
      expect(
        isCreatedScriptInsertionOf(
          empty,
          `{ ${V}, "scripts": { "id": 12345, "pullZones": [], "pullZones": [{ "id": 678 }] } }`,
          created,
        ),
      ).toBe(false);
      expect(
        isCreatedScriptInsertionOf(
          empty,
          `{ ${V}, "scripts": { "id": 12345, "pullZones": [ { "id": 678 } ] } }`,
          created,
        ),
      ).toBe(false);
    });
  });
});

/**
 * The fuzz of `withCreatedScript`. No dependency: the generator is seeded
 * here, and a failure prints the seed and the case, so it can be run again.
 *
 * The oracle is not the parser the edit uses. Each case is a `bunny.jsonc`
 * rendered from a model (the root's blocks and the section's keys, as
 * values), so what the edited text must hold is built from the model and
 * from what was handed in, never read out of the edited text; and whether
 * the edit can be placed is known from how the case was rendered. The
 * edited text is then read twice: by the package's decoder, and by a
 * reader written here (comments and trailing commas taken out by a scan,
 * then `JSON.parse`).
 *
 * Three wrong edits it kills, each checked by hand on 2026-12-04 (applied
 * to `scripts-config.ts`, the fuzz run alone, restored), with the sentence
 * the fuzz failed on:
 *
 * 1. In `createdSection`, which a file made new is written from and every
 *    form's law compares with: the zone's name left out of the entry.
 *    Case 0: "placed: false, and the case says true" (the edit's own check
 *    refuses what the edit wrote, so nothing is answered where the model
 *    says the keys can be placed).
 * 2. A section added, in `withSectionAdded`: the lines of the section
 *    ended with a line feed whatever the file's line ends are. The law
 *    takes any white space between the keys, so the edit answers; case 5:
 *    "a line end the file did not have".
 * 3. A section filled, in `headKeys`, which the edit and its law share:
 *    the name written between quotes as it is, not as JSON writes it. A
 *    name with a quote or a backslash then gives a text that does not
 *    decode or reads as another name; case 3: "placed: false, and the case
 *    says true".
 */
describe("withCreatedScript: fuzz", () => {
  const SEED = 0x5c21_97e3;
  const CASES = 1500;

  /** mulberry32: a small seeded generator, the same sequence on every machine. */
  const generator = (seed: number) => {
    let state = seed >>> 0;
    const next = () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const below = (limit: number) => Math.floor(next() * limit);
    return {
      below,
      chance: (probability: number) => next() < probability,
      pick: <Item>(items: ReadonlyArray<Item>): Item => {
        const item = items[below(items.length)];
        if (item === undefined) throw new Error("nothing to pick from");
        return item;
      },
    };
  };
  type Random = ReturnType<typeof generator>;

  const STRINGS: ReadonlyArray<string> = [
    "a",
    "my-script",
    'q"uote',
    "back\\slash",
    "tab\there",
    "line\nbreak\r\n",
    "é€ \u{1f600}",
    "\u2028\u2029",
    "// no comment",
    "/* nor this */",
    '"scripts": {',
    "}, ]",
    "x".repeat(200),
  ];

  /** One key of an object as the case renders it: its name and its value, the value's own text. */
  type Member = readonly [key: string, text: string, value: unknown];

  interface Case {
    readonly text: string | undefined;
    /** The root's value apart from `scripts`. */
    readonly root: Record<string, unknown>;
    /** The section's value; nothing when the root has none. */
    readonly section: Record<string, unknown> | undefined;
    /** Whether a root with no section can take one: a version this CLI knows. */
    readonly versioned: boolean;
    /** A comment where the section's first keys would go: no key can be placed. */
    readonly headBlocked: boolean;
    /** A comment after the last key of the section, or of the root when it has no section, and no comma: a new last key cannot be placed. */
    readonly lastBlocked: boolean;
  }

  const sectionMembers = (random: Random): Member[] => {
    const members: Member[] = [];
    if (random.chance(0.15)) members.push(["id", "77", 77]);
    if (random.chance(0.3)) {
      const name = random.pick(STRINGS);
      members.push(["name", JSON.stringify(name), name]);
    }
    if (random.chance(0.3)) {
      const type = random.pick(["standalone", "middleware"]);
      members.push(["type", `"${type}"`, type]);
    }
    if (random.chance(0.5)) members.push(["main", `"dist/x.js"`, "dist/x.js"]);
    if (random.chance(0.2)) {
      members.push([
        "engine",
        `{ "kind": "bunny-deno" }`,
        { kind: "bunny-deno" },
      ]);
    }
    if (random.chance(0.4)) {
      if (random.chance(0.5)) members.push(["pullZones", "[]", []]);
      else members.push(["pullZones", `[{ "id": 4 }]`, [{ id: 4 }]]);
    }
    // Any order: the edit goes by what the section holds, not by where.
    for (let index = members.length - 1; index > 0; index -= 1) {
      const other = random.below(index + 1);
      const held = members[index];
      const swapped = members[other];
      if (held !== undefined && swapped !== undefined) {
        members[index] = swapped;
        members[other] = held;
      }
    }
    return members;
  };

  const modelOf = (members: ReadonlyArray<Member>): Record<string, unknown> =>
    Object.fromEntries(members.map(([key, , value]) => [key, value]));

  const generated = (random: Random): Case => {
    if (random.chance(0.05)) {
      return {
        text: undefined,
        root: {},
        section: undefined,
        versioned: true,
        headBlocked: false,
        lastBlocked: false,
      };
    }
    const end = random.pick(["\n", "\n", "\r\n", "\r"]);
    const unit = random.pick(["  ", "    ", "\t"]);
    const lines = random.chance(0.75);
    const trailing = random.chance(0.3);
    const comments = random.chance(0.5);
    const hasSection = random.chance(0.6);
    const versioned = random.chance(0.85);
    const headBlocked = lines && hasSection && random.chance(0.08);
    const lastBlocked = random.chance(0.1);

    const section = hasSection ? sectionMembers(random) : undefined;
    const others: Member[] = [];
    if (random.chance(0.3)) {
      others.push([
        "$schema",
        `"https://x.example.test/s"`,
        "https://x.example.test/s",
      ]);
    }
    if (versioned)
      others.push(["version", `"${CURRENT_VERSION}"`, CURRENT_VERSION]);
    else if (random.chance(0.5))
      others.push(["version", `"1999-01-01"`, "1999-01-01"]);
    if (random.chance(0.5)) {
      const name = random.pick(STRINGS);
      others.push([
        "app",
        `{ "name": ${JSON.stringify(name)}, "containers": { "web": {} } }`,
        { name, containers: { web: {} } },
      ]);
    }
    if (random.chance(0.2)) others.push(["sites", "{}", {}]);

    /** An object's text: its members one a line or all on one, a comma after the last when `trailing`, and comments where they change nothing. `blockLast` puts one after the last member with no comma after it. */
    const rendered = (
      members: ReadonlyArray<Member>,
      depth: number,
      blockLast: boolean,
      blockHead: boolean,
    ): string => {
      const inner = unit.repeat(depth + 1);
      const outer = unit.repeat(depth);
      const parts = members.map(([key, text], index) => {
        const last = index === members.length - 1;
        const comma = last ? (trailing && !blockLast ? "," : "") : ",";
        const after = last && blockLast ? " /* last */" : "";
        const note =
          comments && lines && !last && random.chance(0.3) ? " // kept" : "";
        const above =
          comments && lines && random.chance(0.2)
            ? `// above${end}${inner}`
            : "";
        return `${above}"${key}": ${text}${comma}${after}${note}`;
      });
      // On the brace's line and closing on a later one: what goes first in the object would land inside it.
      const opened = blockHead ? ` /* opens${end}${inner}closes */` : "";
      if (!lines) return `{${opened} ${parts.join(" ")} }`;
      if (parts.length === 0) {
        return random.chance(0.5) && !blockHead
          ? "{}"
          : `{${opened}${end}${outer}}`;
      }
      return `{${opened}${end}${parts.map((part) => `${inner}${part}`).join(end)}${end}${outer}}`;
    };

    const at = random.below(others.length + 1);
    const members: Member[] =
      section === undefined
        ? others
        : [
            ...others.slice(0, at),
            [
              "scripts",
              rendered(
                section,
                lines ? 1 : 0,
                lastBlocked && section.length > 0,
                headBlocked,
              ),
              modelOf(section),
            ],
            ...others.slice(at),
          ];
    const rootBlocked =
      section === undefined && lastBlocked && members.length > 0;
    const body = rendered(members, 0, rootBlocked, false);
    const mark = random.chance(0.1) ? MARK : "";
    const header = comments && random.chance(0.3) ? `// the project${end}` : "";
    const footer = random.chance(0.8) ? end : "";
    return {
      text: `${mark}${header}${body}${footer}`,
      root: modelOf(others),
      section: section === undefined ? undefined : modelOf(section),
      versioned,
      headBlocked,
      lastBlocked:
        section === undefined ? rootBlocked : lastBlocked && section.length > 0,
    };
  };

  const createdFor = (random: Random): CreatedScript => ({
    schema: random.pick(["https://s.example.test/a.json", 'a"b']),
    id: random.pick([1, 12345, Number.MAX_SAFE_INTEGER]),
    ...(random.chance(0.6) ? { name: random.pick(STRINGS) } : {}),
    ...(random.chance(0.6)
      ? { type: random.pick(["standalone", "middleware"] as const) }
      : {}),
    ...(random.chance(0.6)
      ? {
          zone: random.chance(0.6)
            ? { id: random.pick([9, 2 ** 40]), name: random.pick(STRINGS) }
            : { id: 9 },
        }
      : {}),
  });

  /** Whether the edit can be placed, from how the case was made and which keys are handed in: nothing of the values, and nothing read from the text. */
  const placeable = (given: Case, created: CreatedScript): boolean => {
    if (given.text === undefined) return true;
    if (given.section === undefined) {
      return given.versioned && !given.lastBlocked;
    }
    const held = given.section;
    if (!given.versioned || given.headBlocked) return false;
    if ("id" in held) return false;
    if (created.name !== undefined && "name" in held) return false;
    if (created.type !== undefined && "type" in held) return false;
    if (created.zone === undefined) return true;
    const listed = held.pullZones;
    if (Array.isArray(listed)) return listed.length === 0;
    return !given.lastBlocked;
  };

  /** A JSONC text's value, read here: comments and the commas before a closing bracket are taken out by a scan that knows strings, then `JSON.parse` reads it. */
  const readHere = (source: string): unknown => {
    const text = source.startsWith(MARK) ? source.slice(1) : source;
    let plain = "";
    let index = 0;
    while (index < text.length) {
      const character = text[index] ?? "";
      if (character === '"') {
        let close = index + 1;
        while (text[close] !== '"') close += text[close] === "\\" ? 2 : 1;
        plain += text.slice(index, close + 1);
        index = close + 1;
      } else if (character === "/" && text[index + 1] === "/") {
        while (
          index < text.length &&
          text[index] !== "\n" &&
          text[index] !== "\r"
        ) {
          index += 1;
        }
      } else if (character === "/" && text[index + 1] === "*") {
        index = text.indexOf("*/", index + 2) + 2;
      } else {
        // A comma before a closing bracket is dropped. What was scanned ends outside a string here: a string ends with its quote.
        if (character === "}" || character === "]") {
          plain = plain.replace(/,\s*$/, "");
        }
        plain += character;
        index += 1;
      }
    }
    return JSON.parse(plain);
  };

  const breaksIn = (text: string): Set<string> =>
    new Set(text.match(/\r\n|\r|\n/g) ?? []);

  /** Every way to hand in less than `created` and still the id: each of the name, the type and the zone left out or kept, and a kept zone with its name or without. */
  const partsOf = (created: CreatedScript): CreatedScript[] => {
    const parts: CreatedScript[] = [];
    for (const name of created.name === undefined ? [false] : [true, false]) {
      for (const type of created.type === undefined ? [false] : [true, false]) {
        const zones =
          created.zone === undefined
            ? [undefined]
            : [undefined, created.zone, { id: created.zone.id }];
        for (const zone of zones) {
          parts.push({
            schema: created.schema,
            id: created.id,
            ...(name ? { name: created.name } : {}),
            ...(type ? { type: created.type } : {}),
            ...(zone === undefined ? {} : { zone }),
          });
        }
      }
    }
    return parts;
  };

  /** The same keys with other values: the ones a dry run would hand in. */
  const standIn = (created: CreatedScript): CreatedScript => ({
    schema: created.schema,
    id: 1,
    ...(created.name === undefined ? {} : { name: "x" }),
    ...(created.type === undefined ? {} : { type: "standalone" }),
    ...(created.zone === undefined ? {} : { zone: { id: 1 } }),
  });

  /** What one case must hold, as the first sentence that does not, or nothing. */
  const broken = (given: Case, created: CreatedScript): string | undefined => {
    const edited = withCreatedScript(given.text, created);
    const expected = placeable(given, created);
    if ((edited !== undefined) !== expected) {
      return `placed: ${edited !== undefined}, and the case says ${expected}`;
    }
    // Whether it can be placed does not depend on the values.
    if (
      (withCreatedScript(given.text, standIn(created)) !== undefined) !==
      expected
    ) {
      return "the same keys with other values are placed differently";
    }
    if (edited === undefined) return undefined;
    // Where the keys are placed, every part of them that holds the id is.
    for (const part of partsOf(created)) {
      if (withCreatedScript(given.text, part) === undefined) {
        return `not placed with fewer keys: ${keysOf(part)}`;
      }
    }
    const section = { ...given.section, ...sectionOfCreated(created) };
    const decoded = decodeScriptsConfig(edited);
    if (
      decoded.kind !== "config" ||
      !Bun.deepEquals(decoded.value, section, true)
    ) {
      return "the section is not the model's with the keys handed in, by the decoder";
    }
    const root =
      given.text === undefined
        ? { $schema: created.schema, version: CURRENT_VERSION }
        : given.root;
    if (
      !Bun.deepEquals(readHere(edited), { ...root, scripts: section }, true)
    ) {
      return "the file is not the model's with the keys handed in, by this file's reader";
    }
    if (withCreatedScript(edited, created) !== undefined) {
      return "a second script was recorded over the first";
    }
    if (given.text === undefined) return undefined;
    // Every character of the original is in the edited text, in order.
    let kept = 0;
    for (let at = 0; at < edited.length; at += 1) {
      if (edited[at] === given.text[kept]) kept += 1;
    }
    if (kept !== given.text.length)
      return "a character of the original is gone";
    const before = breaksIn(given.text);
    if (
      before.size > 0 &&
      [...breaksIn(edited)].some((end) => !before.has(end))
    ) {
      return "a line end the file did not have";
    }
    if (given.text.startsWith(MARK) !== edited.startsWith(MARK)) {
      return "the byte-order mark";
    }
    return undefined;
  };

  test(`${CASES} cases from seed ${SEED}`, () => {
    const random = generator(SEED);
    const seen = { placed: 0, refused: 0, made: 0, added: 0, filled: 0 };
    for (let index = 0; index < CASES; index += 1) {
      const given = generated(random);
      const created = createdFor(random);
      const failure = broken(given, created);
      if (failure !== undefined) {
        throw new Error(
          `seed ${SEED}, case ${index} of ${CASES}: ${failure}\n` +
            `handed in: ${JSON.stringify(created)}\n` +
            `text: ${JSON.stringify(given.text)}\n` +
            `edited: ${JSON.stringify(withCreatedScript(given.text, created))}`,
        );
      }
      if (placeable(given, created)) {
        seen.placed += 1;
        if (given.text === undefined) seen.made += 1;
        else if (given.section === undefined) seen.added += 1;
        else seen.filled += 1;
      } else {
        seen.refused += 1;
      }
    }
    // The generator reaches each form and each answer: a fuzz whose cases are all refused holds nothing.
    console.log(`withCreatedScript fuzz: seed ${SEED}, ${CASES} cases`, seen);
    expect(seen.placed + seen.refused).toBe(CASES);
    expect(
      Math.min(seen.made, seen.added, seen.filled, seen.refused),
    ).toBeGreaterThan(40);
  });
});

describe("withCreatedScript: a project recorded with its name and type, and no id", () => {
  const PROJECT: CreatedScript = {
    schema: SCHEMA,
    name: "my-script",
    type: "middleware",
  };

  test("a file made new holds the name and the type alone", () => {
    expect(withCreatedScript(undefined, PROJECT)).toBe(
      `{\n  "$schema": "${SCHEMA}",\n  ${V},\n  "scripts": {\n    "name": "my-script",\n    "type": "middleware"\n  }\n}\n`,
    );
  });

  test("a section added to a root that has none", () => {
    expect(withCreatedScript(`{ ${V} }`, PROJECT)).toBe(
      `{ ${V}, "scripts": { "name": "my-script", "type": "middleware" } }`,
    );
  });

  test("a section filled with the name alone, before the keys it has, which stay", () => {
    const text = `{\n  ${V},\n  "scripts": {\n    "type": "standalone",\n    "main": "x.js"\n  }\n}\n`;
    const edited = withCreatedScript(text, {
      schema: SCHEMA,
      name: "my-script",
    });
    expect(edited).toBe(
      `{\n  ${V},\n  "scripts": {\n    "name": "my-script",\n    "type": "standalone",\n    "main": "x.js"\n  }\n}\n`,
    );
    expect(
      isCreatedScriptInsertionOf(text, edited ?? "", {
        schema: SCHEMA,
        name: "my-script",
      }),
    ).toBe(true);
  });

  test("a section filled with the type alone", () => {
    const text = `{ ${V}, "scripts": { "name": "my-script" } }`;
    expect(
      withCreatedScript(text, { schema: SCHEMA, type: "middleware" }),
    ).toBe(
      `{ ${V}, "scripts": { "type": "middleware", "name": "my-script" } }`,
    );
  });

  test("nothing to write, or a zone with no id, is nothing a section can hold: refused, in every form", () => {
    const nothing: CreatedScript = { schema: SCHEMA };
    const zoneAlone: CreatedScript = { schema: SCHEMA, zone: { id: 678 } };
    for (const created of [nothing, zoneAlone]) {
      expect(withCreatedScript(undefined, created)).toBeUndefined();
      expect(withCreatedScript(`{ ${V} }`, created)).toBeUndefined();
      expect(
        withCreatedScript(`{ ${V}, "scripts": { "main": "x.js" } }`, created),
      ).toBeUndefined();
    }
  });

  test("the law refuses an id written where none was handed in", () => {
    const text = `{ ${V}, "scripts": { "main": "x.js" } }`;
    expect(
      isCreatedScriptInsertionOf(
        text,
        `{ ${V}, "scripts": { "id": 1, "name": "my-script", "main": "x.js" } }`,
        { schema: SCHEMA, name: "my-script" },
      ),
    ).toBe(false);
  });
});

/** A section whose three records of an account are there, beside a name and a type, as a template ships it. */
const RECORDS_SECTION = `{\n    "id": 4101,\n    "name": "template-script",\n    "type": "standalone",\n    "pullZones": [{ "id": 4102 }],\n    "assets": { "directory": "public", "binding": "template-assets" }\n  }`;
const withSection = (section: string, before = "") =>
  `{\n  ${V},${before}\n  "scripts": ${section}\n}\n`;

/** The text with the spans taken out, as the law reads them. */
const takenOut = (text: string, removed: TemplateRecordsRemoved): string => {
  let at = 0;
  let kept = "";
  for (const span of removed.spans) {
    kept += text.slice(at, span.from);
    at = span.to;
  }
  return kept + text.slice(at);
};

describe("withoutTemplateRecords: the records of the template's account taken out, and nothing else", () => {
  test("the three keys and a name that is not the directory's: four deletions, each with its line", () => {
    const text = withSection(RECORDS_SECTION);
    const removed = withoutTemplateRecords(text, { name: "my-script" });
    expect(removed?.text).toBe(
      `{\n  ${V},\n  "scripts": {\n    "type": "standalone",\n    "assets": { "directory": "public" }\n  }\n}\n`,
    );
    expect(takenOut(text, removed ?? { text: "", spans: [] })).toBe(
      removed?.text ?? "",
    );
    expect(decodeScriptsConfig(removed?.text ?? "")).toEqual({
      kind: "config",
      value: { type: "standalone", assets: { directory: "public" } },
    });
  });

  test("the name that is the directory's stays", () => {
    const text = withSection(RECORDS_SECTION);
    expect(
      withoutTemplateRecords(text, { name: "template-script" })?.text,
    ).toBe(
      `{\n  ${V},\n  "scripts": {\n    "name": "template-script",\n    "type": "standalone",\n    "assets": { "directory": "public" }\n  }\n}\n`,
    );
  });

  test("no name to keep: the template's goes, whatever it is", () => {
    const text = withSection(`{ "name": "x", "main": "a.js" }`);
    expect(withoutTemplateRecords(text, {})?.text).toBe(
      withSection(`{ "main": "a.js" }`),
    );
  });

  test("a name that is not text is taken out, also when its text would be the one kept", () => {
    const text = withSection(`{ "name": ["my-script"], "main": "a.js" }`);
    expect(withoutTemplateRecords(text, { name: "my-script" })?.text).toBe(
      withSection(`{ "main": "a.js" }`),
    );
  });

  // Every subset of the three keys and the name, on one line and over lines: each answer holds no record, and keeps every other key.
  const KEYS = [
    ["id", `"id": 4101`],
    ["pullZones", `"pullZones": [{ "id": 4102 }]`],
    ["binding", `"assets": { "directory": "public", "binding": "zone-x" }`],
    ["name", `"name": "template-script"`],
  ] as const;
  const subsets = Array.from({ length: 16 }, (_, mask) =>
    KEYS.filter((_key, index) => (mask & (1 << index)) !== 0),
  );
  for (const multiline of [false, true]) {
    test.each(
      subsets.map(
        (keys) =>
          [keys.map(([name]) => name).join(" ") || "none", keys] as const,
      ),
    )(`every subset of the keys (${multiline ? "over lines" : "on one line"}): %s`, (_name, keys) => {
      const members = [
        `"main": "a.js"`,
        ...keys.map(([, text]) => text),
        `"type": "standalone"`,
      ];
      const section = multiline
        ? `{\n    ${members.join(",\n    ")}\n  }`
        : `{ ${members.join(", ")} }`;
      const text = withSection(section);
      const removed = withoutTemplateRecords(text, { name: "my-script" });
      if (removed === undefined) throw new Error("refused");
      expect(takenOut(text, removed)).toBe(removed.text);
      const decoded = decodeScriptsConfig(removed.text);
      expect(decoded).toEqual({
        kind: "config",
        value: {
          main: "a.js",
          type: "standalone",
          ...(keys.some(([name]) => name === "binding")
            ? { assets: { directory: "public" } }
            : {}),
        },
      });
      expect(templateRecordsOf(removed.text)).toMatchObject({
        ids: [],
        zoneLists: 0,
        bindings: [],
        names: [],
      });
    });
  }

  test("a text with no section is answered as it is, with no span", () => {
    const text = `{ ${V}, "app": { "id": 1 } }`;
    expect(withoutTemplateRecords(text, {})).toEqual({ text, spans: [] });
  });

  test("a byte-order mark stays, and the spans count it", () => {
    const text = `${MARK}{ ${V}, "scripts": { "id": 1, "main": "a.js" } }`;
    const removed = withoutTemplateRecords(text, {});
    expect(removed?.text).toBe(
      `${MARK}{ ${V}, "scripts": { "main": "a.js" } }`,
    );
    expect(takenOut(text, removed ?? { text: "", spans: [] })).toBe(
      removed?.text ?? "",
    );
  });

  test("comments away from the keys taken out stay where they were", () => {
    const text = `{\n  ${V},\n  // the script\n  "scripts": { // its keys\n    "main": "a.js", // built\n\n    "id": 4101,\n    "type": "standalone"\n  } // end\n}\n`;
    expect(withoutTemplateRecords(text, {})?.text).toBe(
      `{\n  ${V},\n  // the script\n  "scripts": { // its keys\n    "main": "a.js", // built\n\n    "type": "standalone"\n  } // end\n}\n`,
    );
  });

  // Each refused: nothing is taken out, and the reader says what blocks it.
  const REFUSED: ReadonlyArray<readonly [string, string, unknown]> = [
    [
      "`id` twice",
      withSection(`{ "id": 5, "id": 5, "name": "a" }`),
      {
        kind: "key-twice",
        issue: { code: "duplicate-key", path: "scripts.id" },
      },
    ],
    [
      "`pullZones` twice",
      withSection(`{ "pullZones": [{ "id": 7 }], "pullZones": [{ "id": 8 }] }`),
      {
        kind: "key-twice",
        issue: { code: "duplicate-key", path: "scripts.pullZones" },
      },
    ],
    [
      "`scripts` twice",
      `{ ${V}, "scripts": { "name": "a" }, "scripts": { "id": 5, "name": "a" } }`,
      { kind: "scripts-twice" },
    ],
    [
      "`assets` twice, the binding in the last",
      withSection(
        `{ "assets": { "directory": "p" }, "assets": { "directory": "p", "binding": "z" } }`,
      ),
      {
        kind: "key-twice",
        issue: { code: "duplicate-key", path: "scripts.assets" },
      },
    ],
    [
      "`assets.directory` twice",
      withSection(
        `{ "id": 1, "assets": { "directory": "p", "directory": "q" } }`,
      ),
      {
        kind: "key-twice",
        issue: { code: "duplicate-key", path: "scripts.assets.directory" },
      },
    ],
    [
      "a key twice in one `pullZones` entry",
      withSection(`{ "pullZones": [{ "id": 7, "id": 8 }] }`),
      {
        kind: "key-twice",
        issue: { code: "duplicate-key", path: "scripts.pullZones[0].id" },
      },
    ],
    [
      "`main` twice beside an id",
      withSection(`{ "id": 5, "main": "a.js", "main": "b.js" }`),
      {
        kind: "key-twice",
        issue: { code: "duplicate-key", path: "scripts.main" },
      },
    ],
    [
      "`main` twice with no account key",
      withSection(`{ "name": "a", "main": "a.js", "main": "b.js" }`),
      {
        kind: "key-twice",
        issue: { code: "duplicate-key", path: "scripts.main" },
      },
    ],
    [
      "an escaped `id` beside a plain one",
      withSection(`{ "\\u0069\\u0064": 5, "id": 6 }`),
      {
        kind: "key-twice",
        issue: { code: "duplicate-key", path: "scripts.id" },
      },
    ],
    [
      "an escaped `pullZones` beside a plain one",
      withSection(`{ "pullZones": [], "\\u0070ullZones": [{ "id": 7 }] }`),
      {
        kind: "key-twice",
        issue: { code: "duplicate-key", path: "scripts.pullZones" },
      },
    ],
    [
      "an escaped `binding` beside a plain one",
      withSection(
        `{ "assets": { "directory": "p", "binding": "a", "\\u0062inding": "z" } }`,
      ),
      {
        kind: "key-twice",
        issue: { code: "duplicate-key", path: "scripts.assets.binding" },
      },
    ],
    [
      "an escaped `scripts` beside a plain one",
      `{ ${V}, "scripts": { "name": "a" }, "\\u0073cripts": { "id": 5 } }`,
      { kind: "scripts-twice" },
    ],
    [
      "a comment after the id on its line",
      withSection(`{\n    "id": 5, // the template's\n    "main": "a.js"\n  }`),
      { kind: "comment" },
    ],
    [
      "a comment on a line of its own above the id",
      withSection(
        `{\n    "main": "a.js",\n    // the template's\n    "id": 5\n  }`,
      ),
      { kind: "comment" },
    ],
    [
      "a comment inside the pull zones",
      withSection(`{ "pullZones": [/* the template's */ { "id": 7 }] }`),
      { kind: "comment" },
    ],
    [
      "a comment before the binding's comma",
      withSection(`{ "assets": { "binding": "z" /* x */, "directory": "p" } }`),
      { kind: "comment" },
    ],
    [
      "a comment where the comma before the last key would go",
      withSection(`{\n    "main": "a.js", // built\n    "id": 5\n  }`),
      { kind: "comment" },
    ],
  ];
  test.each(REFUSED)("refused: %s", (_name, text, blocked) => {
    expect(withoutTemplateRecords(text, { name: "a" })).toBeUndefined();
    const read: unknown = templateRecordsOf(text)?.blocked;
    expect(read).toEqual(blocked);
  });

  test("a `scripts` that is not an object, and a text that is not an object: refused", () => {
    expect(
      withoutTemplateRecords(`{ ${V}, "scripts": 5 }`, {}),
    ).toBeUndefined();
    expect(
      withoutTemplateRecords(`{ ${V}, "scripts": [] }`, {}),
    ).toBeUndefined();
    expect(withoutTemplateRecords("[]", {})).toBeUndefined();
    expect(withoutTemplateRecords("", {})).toBeUndefined();
    expect(withoutTemplateRecords("{", {})).toBeUndefined();
  });

  test("a comment beside the name: the records can be taken out without it, and the name cannot", () => {
    const text = withSection(
      `{\n    "id": 5,\n    "name": "template-script", // the template's\n    "main": "a.js"\n  }`,
    );
    expect(templateRecordsOf(text)).toMatchObject({ nameCommented: true });
    expect(templateRecordsOf(text)?.blocked).toBeUndefined();
    expect(withoutTemplateRecords(text, { name: "my-script" })).toBeUndefined();
    expect(
      withoutTemplateRecords(text, { name: "template-script" })?.text,
    ).toBe(
      withSection(
        `{\n    "name": "template-script", // the template's\n    "main": "a.js"\n  }`,
      ),
    );
  });

  // Each escaped key is that key: taken out alone, and the decoder then reads none.
  test.each([
    ["id", `"\\u0069\\u0064": 5`],
    ["id, half escaped", `"i\\u0064": 5`],
    [
      "pullZones",
      `"\\u0070\\u0075\\u006c\\u006c\\u005a\\u006f\\u006e\\u0065\\u0073": [{ "id": 7 }]`,
    ],
    [
      "binding",
      `"assets": { "directory": "p", "\\u0062\\u0069\\u006e\\u0064\\u0069\\u006e\\u0067": "z" }`,
    ],
  ])("an escaped %s alone is taken out", (_name, member) => {
    const text = withSection(`{ "main": "a.js", ${member} }`);
    const before = decodeScriptsConfig(text);
    expect(before.kind).toBe("config");
    const removed = withoutTemplateRecords(text, {});
    expect(removed).toBeDefined();
    const after = decodeScriptsConfig(removed?.text ?? "");
    expect(after.kind).toBe("config");
    if (after.kind === "config") {
      expect(after.value.id).toBeUndefined();
      expect(after.value.pullZones).toBeUndefined();
      expect(after.value.assets?.binding).toBeUndefined();
    }
  });

  test("an escaped `scripts` is the section", () => {
    const text = `{ ${V}, "\\u0073cripts": { "id": 5, "main": "a.js" } }`;
    expect(withoutTemplateRecords(text, {})?.text).toBe(
      `{ ${V}, "\\u0073cripts": { "main": "a.js" } }`,
    );
  });

  test("a section that does not decode is worked on all the same", () => {
    const text = withSection(`{ "id": 5, "type": "bogus", "unknown": 1 }`);
    const removed = withoutTemplateRecords(text, {});
    expect(removed?.text).toBe(
      withSection(`{ "type": "bogus", "unknown": 1 }`),
    );
    expect(decodeScriptsConfig(removed?.text ?? "").kind).toBe("invalid");
  });

  test("controls kept byte for byte: keys that are not the records, and records that are not the section's", () => {
    const text = `{\n  ${V},\n  "id": 1,\n  "app": { "id": 2 },\n  "scripts": {\n    "Id": 3,\n    "ids": 4,\n    "id ": 5,\n    "bindings": "b",\n    "binding": "direct",\n    "assets": { "directory": "p", "id": 6 },\n    "pullZones": [{ "id": 7 }]\n  }\n}\n`;
    expect(withoutTemplateRecords(text, {})?.text).toBe(
      `{\n  ${V},\n  "id": 1,\n  "app": { "id": 2 },\n  "scripts": {\n    "Id": 3,\n    "ids": 4,\n    "id ": 5,\n    "bindings": "b",\n    "binding": "direct",\n    "assets": { "directory": "p", "id": 6 }\n  }\n}\n`,
    );
  });
});

describe("isTemplateRecordsRemovalOf: the law, held against edits withoutTemplateRecords never makes", () => {
  const text = withSection(
    `{ "id": 5, "main": "a.js", "pullZones": [{ "id": 7 }] }`,
  );
  const good = withoutTemplateRecords(text, {});
  if (good === undefined) throw new Error("the edit refused its own row");

  test("the edit's own answer holds", () => {
    expect(isTemplateRecordsRemovalOf(text, good, {})).toBe(true);
  });

  test.each<readonly [string, TemplateRecordsRemoved]>([
    [
      "one occurrence left: the zones not taken out",
      {
        text: withSection(`{ "main": "a.js", "pullZones": [{ "id": 7 }] }`),
        spans: [{ from: text.indexOf(`"id": 5`), to: text.indexOf(`"main"`) }],
      },
    ],
    [
      "an escaped occurrence left in place of the plain one",
      {
        text: withSection(`{ "\\u0069d": 5, "main": "a.js" }`),
        spans: good.spans,
      },
    ],
    ["spans that do not give the text", { text: good.text, spans: [] }],
    [
      "a span out of order",
      { text: good.text, spans: [...good.spans].reverse() },
    ],
    [
      "a key that is not a record taken out too",
      {
        text: withSection(`{ }`),
        spans: [{ from: text.indexOf(`"id": 5`), to: text.indexOf(" }\n}") }],
      },
    ],
    [
      "the name taken out where it is the one kept",
      { text: withSection(`{ "main": "a.js" }`), spans: [] },
    ],
  ])("refused: %s", (_name, removed) => {
    const original =
      _name === "the name taken out where it is the one kept"
        ? withSection(`{ "name": "a", "main": "a.js" }`)
        : text;
    const forged =
      _name === "the name taken out where it is the one kept"
        ? {
            text: removed.text,
            spans: [
              {
                from: original.indexOf(`"name"`),
                to: original.indexOf(`"main"`),
              },
            ],
          }
        : removed;
    expect(isTemplateRecordsRemovalOf(original, forged, { name: "a" })).toBe(
      false,
    );
  });

  test("a root key outside the section taken out with the records: refused", () => {
    const outside = withSection(`{ "id": 5, "main": "a.js" }`, `\n  "app": 1,`);
    const own = withoutTemplateRecords(outside, {});
    if (own === undefined) throw new Error("the edit refused its own row");
    const spans = [
      {
        from: outside.indexOf(`"app"`),
        to: outside.indexOf(`"scripts"`),
      },
      ...own.spans,
    ];
    const forged = { text: takenOut(outside, { text: "", spans }), spans };
    expect(isTemplateRecordsRemovalOf(outside, forged, {})).toBe(false);
  });

  test("a comment taken out with a key: refused", () => {
    const commented = withSection(`{ "id": 5 /* x */, "main": "a.js" }`);
    const from = commented.indexOf(`"id"`);
    const to = commented.indexOf(`"main"`);
    expect(
      isTemplateRecordsRemovalOf(
        commented,
        {
          text: commented.slice(0, from) + commented.slice(to),
          spans: [{ from, to }],
        },
        {},
      ),
    ).toBe(false);
  });

  test("an original with `scripts` twice or a key twice: refused, whatever was done", () => {
    const twice = `{ ${V}, "scripts": { "id": 5 }, "scripts": { "main": "a" } }`;
    expect(
      isTemplateRecordsRemovalOf(twice, { text: twice, spans: [] }, {}),
    ).toBe(false);
  });
});

/**
 * The fuzz of `withoutTemplateRecords`. The oracle is not the package's
 * parser: every text is read by a reader written here, which keeps every
 * key of every object, a key written twice too, and decodes each key's
 * name as JSON reads it, so an escaped key is that key.
 *
 * For an answer it asserts that the text is the case's with exactly the
 * reported spans taken out; that the case's comments are all there, in
 * order; that no `scripts` the answer writes holds an `id`, a `pullZones`
 * or an `assets.binding`, nor a `name` other than the one kept; and that
 * everything else is the case's, member by member, in order.
 *
 * Whether the edit must answer is known from how the case was built: a
 * key twice in the section, `scripts` twice or not an object, or a comment
 * beside a key to take out, must be refused; a case with no comment in the
 * section and none of those must be answered. A comment elsewhere in the
 * section may go either way, and an answer is held as any answer is.
 *
 * Three wrong edits it kills, each checked by hand on 2026-12-04 (applied
 * to `scripts-config.ts`, this fuzz run alone, restored), with the
 * sentence it failed on:
 *
 * 1. In `strippedBody`, the check for a comment beside a key taken out:
 *    case 18, "answered, and the case must be refused".
 * 2. In `sectionKey`, a key matched by its text as written instead of its
 *    decoded name: an escaped `id` is left, the edit's own check refuses
 *    what it wrote; case 9, "refused, and the case must answer".
 * 3. In `assetsBinding`, the `binding` looked for under `scripts` itself:
 *    the binding in `assets` is left, likewise; case 0, "refused, and the
 *    case must answer".
 *
 * Taking the keys out first to last instead of last to first is not a
 * wrong edit: each is found again on the text the one before left, and
 * its span is counted back to the case's text, so it survives, rightly.
 */
describe("withoutTemplateRecords: fuzz", () => {
  const SEED = 0x2b7f_a11d;
  const CASES = 1500;
  const KEEP = "keep-me";

  const random = (() => {
    let state = SEED >>> 0;
    const next = () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const below = (limit: number) => Math.floor(next() * limit);
    return {
      below,
      chance: (probability: number) => next() < probability,
      pick: <Item>(items: ReadonlyArray<Item>): Item => {
        const item = items[below(items.length)];
        if (item === undefined) throw new Error("nothing to pick from");
        return item;
      },
    };
  })();

  /** A JSONC value as this reader keeps it: every member of an object, in order, a key twice too. */
  type Tree =
    | { readonly object: ReadonlyArray<readonly [string, Tree]> }
    | { readonly array: ReadonlyArray<Tree> }
    | { readonly scalar: unknown };

  /** The reader of this fuzz, written here: comments are kept aside, trailing commas allowed. Throws on anything else. */
  const readJsonc = (
    source: string,
  ): { readonly tree: Tree; readonly comments: ReadonlyArray<string> } => {
    const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
    const comments: string[] = [];
    let at = 0;
    const skip = () => {
      while (at < text.length) {
        const character = text[at] ?? "";
        if (" \t\r\n".includes(character)) {
          at += 1;
        } else if (text.startsWith("//", at)) {
          const end = text.slice(at).search(/[\r\n]/);
          const stop = end < 0 ? text.length : at + end;
          comments.push(text.slice(at, stop));
          at = stop;
        } else if (text.startsWith("/*", at)) {
          const end = text.indexOf("*/", at + 2);
          if (end < 0) throw new Error("a comment left open");
          comments.push(text.slice(at, end + 2));
          at = end + 2;
        } else {
          return;
        }
      }
    };
    const string = (): string => {
      // A control character in a string is refused by `JSON.parse` below, not by the pattern.
      const found = /^"(?:[^"\\]|\\.)*"/.exec(text.slice(at));
      if (found === null) throw new Error(`no string at ${at}`);
      at += found[0].length;
      const read: unknown = JSON.parse(found[0]);
      if (typeof read !== "string") throw new Error("not a string");
      return read;
    };
    const value = (): Tree => {
      skip();
      const character = text[at];
      if (character === "{" || character === "[") {
        at += 1;
        const close = character === "{" ? "}" : "]";
        const members: Array<readonly [string, Tree]> = [];
        const items: Tree[] = [];
        while (true) {
          skip();
          if (text[at] === close) {
            at += 1;
            return close === "}" ? { object: members } : { array: items };
          }
          if (close === "}") {
            const key = string();
            skip();
            if (text[at] !== ":") throw new Error(`no colon at ${at}`);
            at += 1;
            members.push([key, value()]);
          } else {
            items.push(value());
          }
          skip();
          if (text[at] === ",") at += 1;
          else if (text[at] !== close) throw new Error(`no comma at ${at}`);
        }
      }
      if (character === '"') return { scalar: string() };
      const found =
        /^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(
          text.slice(at),
        );
      if (found === null) throw new Error(`no value at ${at}`);
      at += found[0].length;
      return { scalar: JSON.parse(found[0]) };
    };
    const tree = value();
    skip();
    if (at !== text.length) throw new Error("text after the value");
    return { tree, comments };
  };

  /** What the answer must be, member by member: the case's, without the records. */
  const withoutRecords = (tree: Tree): Tree => {
    if (!("object" in tree)) return tree;
    return {
      object: tree.object.map(([key, value]): readonly [string, Tree] => {
        if (key !== "scripts" || !("object" in value)) return [key, value];
        return [
          key,
          {
            object: value.object
              .filter(
                ([inner, held]) =>
                  inner !== "id" &&
                  inner !== "pullZones" &&
                  !(
                    inner === "name" &&
                    !("scalar" in held && held.scalar === KEEP)
                  ),
              )
              .map(([inner, held]): readonly [string, Tree] =>
                inner === "assets" && "object" in held
                  ? [
                      inner,
                      {
                        object: held.object.filter(
                          ([assetKey]) => assetKey !== "binding",
                        ),
                      },
                    ]
                  : [inner, held],
              ),
          },
        ];
      }),
    };
  };

  /** A record still in a `scripts` the answer writes, or nothing. */
  const recordLeft = (tree: Tree): string | undefined => {
    if (!("object" in tree)) return undefined;
    for (const [key, value] of tree.object) {
      if (key !== "scripts" || !("object" in value)) continue;
      for (const [inner, held] of value.object) {
        if (inner === "id" || inner === "pullZones") return inner;
        if (inner === "name" && !("scalar" in held && held.scalar === KEEP)) {
          return inner;
        }
        if (inner === "assets" && "object" in held) {
          if (held.object.some(([assetKey]) => assetKey === "binding")) {
            return "assets.binding";
          }
        }
      }
    }
    return undefined;
  };

  /** A key as the case writes it: plain, every character escaped, or some. */
  const spelled = (name: string): string => {
    const roll = random.below(10);
    if (roll === 0) {
      return `"${[...name].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`).join("")}"`;
    }
    if (roll === 1 && name.length > 1) {
      const at = random.below(name.length);
      return `"${name.slice(0, at)}\\u${name.charCodeAt(at).toString(16).padStart(4, "0")}${name.slice(at + 1)}"`;
    }
    return JSON.stringify(name);
  };

  interface Built {
    readonly text: string;
    readonly refuse: boolean;
    readonly answer: boolean;
  }

  /** One member of an object: its text, whether it is a record to take out, and whether a comment is inside it. */
  interface Member {
    readonly text: string;
    readonly record: boolean;
    readonly commented: boolean;
  }

  const object = (
    members: ReadonlyArray<Member>,
    multiline: boolean,
    indent: string,
  ): { text: string; beside: boolean; commented: boolean } => {
    if (members.length === 0)
      return { text: "{}", beside: false, commented: false };
    let beside = members.some((member) => member.record && member.commented);
    let commented = members.some((member) => member.commented);
    if (!multiline) {
      return {
        text: `{ ${members.map((member) => member.text).join(", ")}${random.chance(0.2) ? "," : ""} }`,
        beside,
        commented,
      };
    }
    const lines = members.map((member, index) => {
      let line = `${indent}  ${member.text}`;
      const last = index === members.length - 1;
      if (!last || random.chance(0.2)) line += ",";
      if (random.chance(0.1)) {
        line += " // after";
        commented = true;
        if (member.record) beside = true;
      }
      if (random.chance(0.08)) {
        line = `${indent}  // above\n${line}`;
        commented = true;
        if (member.record) beside = true;
      }
      return line;
    });
    return { text: `{\n${lines.join("\n")}\n${indent}}`, beside, commented };
  };

  const build = (): Built => {
    const multiline = random.chance(0.6);
    let refuse = false;
    const members: Member[] = [];
    const plain = (
      text: string,
      record = false,
      commented = false,
    ): Member => ({
      text,
      record,
      commented,
    });
    if (random.chance(0.6))
      members.push(
        plain(
          `${spelled("id")}: ${random.pick(["4101", '"abc"', "1.5", "[1]"])}`,
          true,
        ),
      );
    if (random.chance(0.5)) {
      const inner = random.chance(0.15);
      const list = random.pick([
        "[]",
        '[{ "id": 7 }]',
        '[{ "id": 7, "name": "z" }, { "name": "y" }]',
      ]);
      members.push(
        plain(
          `${spelled("pullZones")}: ${inner ? `[/* zones */ ${list.slice(1)}` : list}`,
          true,
          inner,
        ),
      );
    }
    if (random.chance(0.5)) {
      const assets: Member[] = [plain(`"directory": "public"`)];
      if (random.chance(0.6))
        assets.push(plain(`${spelled("binding")}: "zone-x"`, true));
      if (random.chance(0.2)) assets.push(plain(`"id": 6`));
      if (random.chance(0.05)) {
        assets.push(plain(`"directory": "again"`));
        refuse = true;
      }
      const shuffled = [...assets].sort(() => random.below(3) - 1);
      const built = object(shuffled, false, "    ");
      members.push({
        text: `"assets": ${built.text}`,
        record: false,
        commented: built.commented,
      });
      if (random.chance(0.04)) {
        members.push(plain(`"assets": { "directory": "p" }`));
        refuse = true;
      }
    }
    if (random.chance(0.5)) {
      members.push(
        plain(
          `${spelled("name")}: ${random.pick([`"${KEEP}"`, '"template-script"', "5"])}`,
        ),
      );
    }
    for (const control of [
      '"Id": 3',
      '"ids": 4',
      '"id ": 5',
      '"bindings": "b"',
      '"binding": "direct"',
      '"type": "standalone"',
      '"main": "a.js"',
    ]) {
      if (random.chance(0.25)) members.push(plain(control));
    }
    if (members.length > 0 && random.chance(0.06)) {
      members.push(random.pick(members));
      refuse = true;
    }
    // A name that is not the one kept is a record to take out.
    const marked = members.map((member) =>
      member.text.includes(KEEP) ||
      !/^"(?:name|\\u006e[^"]*|n\\u0061me|na\\u006de|nam\\u0065)"/.test(
        member.text,
      )
        ? member
        : { ...member, record: true },
    );
    const shuffled = [...marked].sort(() => random.below(3) - 1);
    const section = object(shuffled, multiline, "  ");
    refuse ||= section.beside;
    let scripts = `"scripts": ${section.text}`;
    const shape = random.below(25);
    if (shape === 0) {
      scripts = `"scripts": ${random.pick(["5", "[]", "null"])}`;
      refuse = true;
    } else if (shape === 1) {
      scripts = `"scripts": { "main": "x" },\n  ${scripts}`;
      refuse = true;
    }
    const before = random.pick([
      "",
      `\n  "id": 1,`,
      `\n  "app": { "id": 2, "name": "a" },`,
      "\n  // the file\n",
    ]);
    const text = `{\n  ${V},${before}\n  ${scripts}\n}\n`;
    return {
      text,
      refuse,
      answer: !refuse && !section.commented,
    };
  };

  test("every answer is the case with the reported spans taken out, holds no record, and keeps everything else; refusals are where they must be", () => {
    const seen = { answered: 0, refused: 0, mustRefuse: 0, mustAnswer: 0 };
    for (let index = 0; index < CASES; index += 1) {
      const built = build();
      const removed = withoutTemplateRecords(built.text, { name: KEEP });
      const where = `seed ${SEED}, case ${index}:\n${built.text}`;
      if (built.refuse) {
        seen.mustRefuse += 1;
        if (removed !== undefined)
          throw new Error(`answered, and the case must be refused. ${where}`);
      }
      if (built.answer) {
        seen.mustAnswer += 1;
        if (removed === undefined)
          throw new Error(`refused, and the case must answer. ${where}`);
      }
      if (removed === undefined) {
        seen.refused += 1;
        continue;
      }
      seen.answered += 1;
      if (takenOut(built.text, removed) !== removed.text) {
        throw new Error(
          `the text is not the case with the spans taken out. ${where}`,
        );
      }
      const before = readJsonc(built.text);
      const after = readJsonc(removed.text);
      expect([index, after.comments]).toEqual([index, before.comments]);
      const left = recordLeft(after.tree);
      if (left !== undefined)
        throw new Error(`a record is left: ${left}. ${where}`);
      expect([index, after.tree]).toEqual([index, withoutRecords(before.tree)]);
    }
    expect(seen.answered).toBeGreaterThan(300);
    expect(seen.refused).toBeGreaterThan(100);
    expect(seen.mustRefuse).toBeGreaterThan(100);
    expect(seen.mustAnswer).toBeGreaterThan(300);
    console.log(
      `withoutTemplateRecords fuzz: seed ${SEED}, ${CASES} cases`,
      seen,
    );
  });
});
