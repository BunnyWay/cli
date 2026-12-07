import { describe, expect, test } from "bun:test";
import { CURRENT_VERSION } from "./schema.ts";
import {
  decodeScriptsConfig,
  isRecordingOf,
  isRemovalOf,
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
