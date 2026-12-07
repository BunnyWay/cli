import { describe, expect, test } from "bun:test";
import { CURRENT_VERSION } from "./schema.ts";
import {
  decodeScriptsConfig,
  isPullZoneIdRecordingOf,
  isPullZoneRecordingOf,
  isRecordingOf,
  isRemovalOf,
  recordPullZone,
  recordPullZoneId,
  recordScriptId,
  removeScriptId,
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
