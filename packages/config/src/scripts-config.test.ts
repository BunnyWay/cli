import { describe, expect, test } from "bun:test";
import { jsonSchemaText } from "./json-schema.ts";
import { CURRENT_VERSION } from "./schema.ts";
import { decodeScriptsConfig, SCRIPTS_EXPECTED } from "./scripts-config.ts";

const file = (scripts: string, version = `"version": "${CURRENT_VERSION}",`) =>
  `{ ${version} "scripts": ${scripts} }`;

const issues = (text: string) => {
  const decoded = decodeScriptsConfig(text);
  if (decoded.kind !== "invalid") {
    throw new Error(`expected issues, got ${decoded.kind}`);
  }
  return decoded.issues;
};

describe("the table of what each key holds", () => {
  // Every property path of the section, read from the schema as it is generated.
  const pathsOf = (schema: unknown, at: string): string[] => {
    if (typeof schema !== "object" || schema === null) return [at];
    const properties: unknown =
      "properties" in schema ? schema.properties : undefined;
    if (typeof properties !== "object" || properties === null) return [at];
    return [
      at,
      ...Object.entries(properties).flatMap(([key, value]) =>
        pathsOf(value, `${at}.${key}`),
      ),
    ];
  };

  test("has exactly the schema's keys: one added to the schema and not to the table would never be looked into for a key written twice", () => {
    const document: unknown = JSON.parse(jsonSchemaText());
    const section: unknown =
      typeof document === "object" &&
      document !== null &&
      "properties" in document &&
      typeof document.properties === "object" &&
      document.properties !== null &&
      "scripts" in document.properties
        ? document.properties.scripts
        : undefined;
    expect(Object.keys(SCRIPTS_EXPECTED).sort()).toEqual(
      pathsOf(section, "scripts").sort(),
    );
  });
});

describe("decodeScriptsConfig: what it accepts", () => {
  test("every key", () => {
    expect(
      decodeScriptsConfig(
        file(
          '{ "id": 1001, "main": "dist/index.js", "engine": { "kind": "bunny-deno", "compatibilityDate": "2026-12-01" } }',
        ),
      ),
    ).toEqual({
      kind: "config",
      value: {
        id: 1001,
        main: "dist/index.js",
        engine: { kind: "bunny-deno", compatibilityDate: "2026-12-01" },
      },
    });
  });

  test("an empty section is a section", () => {
    expect(decodeScriptsConfig(file("{}"))).toEqual({
      kind: "config",
      value: {},
    });
  });

  test("comments, a trailing comma and a byte-order mark", () => {
    const text = `\uFEFF{
  // the file's version
  "version": "${CURRENT_VERSION}",
  "scripts": { "main": "a.js", /* built */ },
}`;
    expect(decodeScriptsConfig(text)).toEqual({
      kind: "config",
      value: { main: "a.js" },
    });
  });
});

describe("decodeScriptsConfig: no section, no judgement", () => {
  test.each([
    ["an empty file", ""],
    ["white space", "  \n\t"],
    ["comments only", "// nothing yet\n/* at all */"],
    ["a byte-order mark alone", "\uFEFF"],
    ["a sites file with no version", '{ "sites": {} }'],
    ["an apps file with an unknown version", '{ "version": "1999-01-01" }'],
    ["a trailing comma", '{ "sites": {}, }'],
  ])("%s", (_name, text) => {
    expect(decodeScriptsConfig(text)).toEqual({ kind: "none" });
  });
});

describe("decodeScriptsConfig: what it refuses", () => {
  test("a file cut short: one issue, with the place of the first error", () => {
    expect(
      issues(
        '{\n  "version": "2026-05-11",\n  "scripts": {\n    "main": "a.js"',
      ),
    ).toEqual([{ code: "syntax", line: 4, column: 19 }]);
  });

  test.each([
    ["a closing brace alone", "}"],
    ["a comma alone", ","],
    ["a colon alone", ":"],
  ])("%s is broken, not empty", (_name, text) => {
    expect(issues(text)).toEqual([{ code: "syntax", line: 1, column: 1 }]);
  });

  test.each([
    ["a list", "[1, 2]"],
    ["a number", "42"],
    ["null", "null"],
    ["text", '"scripts"'],
  ])("a root that is %s", (_name, text) => {
    expect(issues(text)).toEqual([{ code: "root-not-object" }]);
  });

  test("nesting the parser cannot follow is an issue, not a throw", () => {
    const depth = 200_000;
    expect(issues("[".repeat(depth) + "]".repeat(depth))).toEqual([
      { code: "too-deep" },
    ]);
  });

  test.each([
    ["null", "null"],
    ["a number", "5"],
    ["a list", "[]"],
    ["text", '"x"'],
  ])("a section that is %s is a section, and an invalid one", (_name, value) => {
    expect(issues(file(value))).toEqual([
      { code: "invalid", path: "scripts", expected: "an object" },
    ]);
  });

  test("a section beside no version", () => {
    expect(issues(file("{}", ""))).toEqual([{ code: "version-missing" }]);
  });

  test.each([
    ["another date", '"version": "1999-01-01",'],
    ["not a date", '"version": "latest",'],
    ["a number", '"version": 2,'],
  ])("a section beside a version that is %s", (_name, version) => {
    expect(issues(file("{}", version))).toEqual([
      { code: "version-unknown", known: [CURRENT_VERSION] },
    ]);
  });

  test.each([
    ["assets", '{ "assets": { "directory": "./public" } }'],
    ["pullZone", '{ "pullZone": "my-script" }'],
    ["mian", '{ "mian": "a.js" }'],
  ])("an unknown key, named: %s", (key, scripts) => {
    expect(issues(file(scripts))).toEqual([
      { code: "unknown-key", path: "scripts", key },
    ]);
  });

  test("an unknown key inside engine is placed there", () => {
    expect(
      issues(file('{ "engine": { "kind": "bunny-deno", "x": 1 } }')),
    ).toEqual([{ code: "unknown-key", path: "scripts.engine", key: "x" }]);
  });

  test.each([
    ["id", "0", "a positive whole number"],
    ["id", "-3", "a positive whole number"],
    ["id", "1.5", "a positive whole number"],
    ["id", '"1001"', "a positive whole number"],
    ["main", '""', "a path, as text"],
    ["main", "7", "a path, as text"],
    ["engine", '"bunny-deno"', "an object"],
  ])("%s as %s", (key, value, expected) => {
    expect(issues(file(`{ "${key}": ${value} }`))).toEqual([
      { code: "invalid", path: `scripts.${key}`, expected },
    ]);
  });

  test("an engine of another kind, and one with none", () => {
    expect(issues(file('{ "engine": { "kind": "node" } }'))).toEqual([
      {
        code: "invalid",
        path: "scripts.engine.kind",
        expected: '"bunny-deno"',
      },
    ]);
    expect(issues(file('{ "engine": {} }'))).toEqual([
      {
        code: "invalid",
        path: "scripts.engine.kind",
        expected: '"bunny-deno"',
      },
    ]);
  });

  test("a compatibility date that is not a date", () => {
    expect(
      issues(
        file(
          '{ "engine": { "kind": "bunny-deno", "compatibilityDate": "soon" } }',
        ),
      ),
    ).toEqual([
      {
        code: "invalid",
        path: "scripts.engine.compatibilityDate",
        expected: "a date, YYYY-MM-DD",
      },
    ]);
  });

  test("the section written twice at the root", () => {
    const text = `{ "version": "${CURRENT_VERSION}", "scripts": { "id": 1 }, "scripts": { "id": 2 } }`;
    expect(issues(text)).toEqual([{ code: "duplicate-key", path: "scripts" }]);
  });

  test("a key written twice inside the section, at either depth", () => {
    expect(issues(file('{ "id": 1, "id": 2 }'))).toEqual([
      { code: "duplicate-key", path: "scripts.id" },
    ]);
    expect(
      issues(
        file('{ "engine": { "kind": "bunny-deno", "kind": "bunny-deno" } }'),
      ),
    ).toEqual([{ code: "duplicate-key", path: "scripts.engine.kind" }]);
  });

  test("an unknown key written twice is not the section written twice: it is named", () => {
    expect(issues(file('{ "x": 1, "x": 2 }'))).toEqual([
      { code: "duplicate-key", path: "scripts", key: "x" },
      { code: "unknown-key", path: "scripts", key: "x" },
    ]);
  });

  test("version written twice beside a section: refused, whichever of the two is right", () => {
    for (const versions of [
      `"version": "${CURRENT_VERSION}", "version": "1999-01-01",`,
      `"version": "1999-01-01", "version": "${CURRENT_VERSION}",`,
    ]) {
      expect(issues(file("{}", versions))).toContainEqual({
        code: "duplicate-key",
        path: "version",
      });
    }
    // Without a section the file is not judged, a doubled version included.
    expect(
      decodeScriptsConfig('{ "version": "a", "version": "b", "sites": {} }'),
    ).toEqual({ kind: "none" });
  });

  test("the last version is the one read, as the parser reads it", () => {
    const text = file(
      "{}",
      `"version": "1999-01-01", "version": "${CURRENT_VERSION}",`,
    );
    expect(issues(text)).toEqual([{ code: "duplicate-key", path: "version" }]);
  });

  test("a file that cannot be read as an object is a broken file; a wrong section is a wrong section", () => {
    const of = (text: string) => {
      const decoded = decodeScriptsConfig(text);
      return decoded.kind === "invalid" ? decoded.of : decoded.kind;
    };
    expect(of("{ 'sites': {} }")).toBe("file");
    expect(of("[1, 2]")).toBe("file");
    expect(of("[".repeat(200_000))).toBe("file");
    expect(of(file("null"))).toBe("section");
    expect(of(file("{}", ""))).toBe("section");
  });

  test("a key written three times is one issue, not two", () => {
    expect(issues(file('{ "id": 1, "id": 2, "id": 3 }'))).toEqual([
      { code: "duplicate-key", path: "scripts.id" },
    ]);
  });

  test("every issue is reported, not the first", () => {
    expect(issues(file('{ "id": 0, "main": 7 }', "")).length).toBe(3);
  });
});

describe("decodeScriptsConfig: an issue quotes nothing of the file", () => {
  const CANARY = "canary-3f9a";
  const everywhere = (text: string) =>
    JSON.stringify(decodeScriptsConfig(text)).split(CANARY).length - 1;

  test("control: the canary is found where a value is carried on purpose", () => {
    expect(everywhere(file(`{ "main": "${CANARY}" }`))).toBe(1);
  });

  test.each([
    ["id", `{ "id": "${CANARY}" }`],
    ["main", `{ "main": ["${CANARY}"] }`],
    ["engine", `{ "engine": "${CANARY}" }`],
    ["engine.kind", `{ "engine": { "kind": "${CANARY}" } }`],
    [
      "engine.compatibilityDate",
      `{ "engine": { "kind": "bunny-deno", "compatibilityDate": "${CANARY}" } }`,
    ],
    ["an unknown key's value", `{ "extra": "${CANARY}" }`],
  ])("as the value of %s: 0 occurrences", (_name, scripts) => {
    expect(everywhere(file(scripts))).toBe(0);
  });

  test("as the version: 0 occurrences", () => {
    expect(everywhere(file("{}", `"version": "${CANARY}",`))).toBe(0);
  });

  test("as an unknown key's name: once, in `key`, and in no path", () => {
    const found = issues(file(`{ "${CANARY}": 1 }`));
    expect(found).toEqual([
      { code: "unknown-key", path: "scripts", key: CANARY },
    ]);
  });

  test("as a key written twice: twice, each time in a `key`, and in no path", () => {
    const found = issues(file(`{ "${CANARY}": 1, "${CANARY}": 2 }`));
    expect(found).toEqual([
      { code: "duplicate-key", path: "scripts", key: CANARY },
      { code: "unknown-key", path: "scripts", key: CANARY },
    ]);
  });
});
