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
  // Every property path of the section, read from the schema as it is generated. The elements of a list are one path, spelled `[]`.
  const pathsOf = (schema: unknown, at: string): string[] => {
    if (typeof schema !== "object" || schema === null) return [at];
    const items: unknown = "items" in schema ? schema.items : undefined;
    if (items !== undefined) return [at, ...pathsOf(items, `${at}[]`)];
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

describe("decodeScriptsConfig: pull zones and assets", () => {
  test("both keys, whole", () => {
    expect(
      decodeScriptsConfig(
        file(
          '{ "id": 1001, "pullZones": [{ "id": 4242, "name": "my-script" }], "assets": { "directory": "./public", "binding": "my-script-assets", "uploadMode": "in-sync" } }',
        ),
      ),
    ).toEqual({
      kind: "config",
      value: {
        id: 1001,
        pullZones: [{ id: 4242, name: "my-script" }],
        assets: {
          directory: "./public",
          binding: "my-script-assets",
          uploadMode: "in-sync",
        },
      },
    });
  });

  test.each([
    ["an empty list", '{ "pullZones": [] }'],
    ["an id alone", '{ "pullZones": [{ "id": 1 }] }'],
    ["a name alone", '{ "pullZones": [{ "name": "a" }] }'],
    [
      "pull zones without assets",
      '{ "pullZones": [{ "id": 1, "name": "a" }] }',
    ],
    [
      "one name under two ids: the name beside an id is a label",
      '{ "pullZones": [{ "id": 1, "name": "a" }, { "id": 2, "name": "a" }] }',
    ],
    [
      "a name to create that is also the label of a zone with an id",
      '{ "pullZones": [{ "id": 1, "name": "a" }, { "name": "a" }] }',
    ],
    ["a directory alone", '{ "assets": { "directory": "public" } }'],
    [
      "comments and trailing commas inside both",
      '{ "pullZones": [{ "id": 1, /* the zone */ }, ], "assets": { "directory": "public", }, }',
    ],
  ])("accepted: %s", (_name, scripts) => {
    expect(decodeScriptsConfig(file(scripts)).kind).toBe("config");
  });

  const LIST = "a list";
  const ENTRY = "an object with an id, a name, or both";
  const ID = "a positive whole number";
  const NAME = "a non-empty string";
  test.each([
    ['{ "pullZones": {} }', "scripts.pullZones", LIST],
    ['{ "pullZones": null }', "scripts.pullZones", LIST],
    ['{ "pullZones": "a" }', "scripts.pullZones", LIST],
    ['{ "pullZones": [{}] }', "scripts.pullZones[0]", ENTRY],
    ['{ "pullZones": [{ "id": 1 }, 5] }', "scripts.pullZones[1]", ENTRY],
    ['{ "pullZones": [{ "id": 1 }, null] }', "scripts.pullZones[1]", ENTRY],
    ['{ "pullZones": [{ "id": 1 }, "a"] }', "scripts.pullZones[1]", ENTRY],
    ['{ "pullZones": [{ "id": 1 }, []] }', "scripts.pullZones[1]", ENTRY],
    ['{ "pullZones": [{ "id": 0 }] }', "scripts.pullZones[0].id", ID],
    [
      '{ "pullZones": [{ "id": 1 }, { "id": 1.5 }] }',
      "scripts.pullZones[1].id",
      ID,
    ],
    ['{ "pullZones": [{ "id": "1" }] }', "scripts.pullZones[0].id", ID],
    [
      '{ "pullZones": [{ "id": null, "name": "a" }] }',
      "scripts.pullZones[0].id",
      ID,
    ],
    ['{ "pullZones": [{ "name": "" }] }', "scripts.pullZones[0].name", NAME],
    [
      '{ "pullZones": [{ "id": 1, "name": 4 }] }',
      "scripts.pullZones[0].name",
      NAME,
    ],
    [
      '{ "pullZones": [{ "id": 7 }, { "name": "a" }, { "id": 7 }] }',
      "scripts.pullZones[2].id",
      "an id that no earlier entry has",
    ],
    [
      '{ "pullZones": [{ "name": "a" }, { "id": 7 }, { "name": "a" }] }',
      "scripts.pullZones[2].name",
      "a name that no earlier entry without an id has",
    ],
    ['{ "assets": [] }', "scripts.assets", "an object"],
    ['{ "assets": null }', "scripts.assets", "an object"],
    ['{ "assets": "public" }', "scripts.assets", "an object"],
    ['{ "assets": {} }', "scripts.assets.directory", "a path, as text"],
    [
      '{ "assets": { "directory": "" } }',
      "scripts.assets.directory",
      "a path, as text",
    ],
    [
      '{ "assets": { "directory": 7 } }',
      "scripts.assets.directory",
      "a path, as text",
    ],
    [
      '{ "assets": { "directory": "a", "binding": "" } }',
      "scripts.assets.binding",
      NAME,
    ],
    [
      '{ "assets": { "directory": "a", "binding": 3 } }',
      "scripts.assets.binding",
      NAME,
    ],
    [
      '{ "assets": { "directory": "a", "uploadMode": "replace" } }',
      "scripts.assets.uploadMode",
      '"in-sync"',
    ],
    [
      '{ "assets": { "directory": "a", "uploadMode": "In-Sync" } }',
      "scripts.assets.uploadMode",
      '"in-sync"',
    ],
    [
      '{ "assets": { "directory": "a", "uploadMode": true } }',
      "scripts.assets.uploadMode",
      '"in-sync"',
    ],
  ])("%s is one issue at %s", (scripts, path, expected) => {
    expect(issues(file(scripts))).toEqual([
      { code: "invalid", path, expected },
    ]);
  });

  test("an id listed three times is an issue at each later entry", () => {
    expect(
      issues(file('{ "pullZones": [{ "id": 7 }, { "id": 7 }, { "id": 7 }] }')),
    ).toEqual([
      {
        code: "invalid",
        path: "scripts.pullZones[1].id",
        expected: "an id that no earlier entry has",
      },
      {
        code: "invalid",
        path: "scripts.pullZones[2].id",
        expected: "an id that no earlier entry has",
      },
    ]);
  });

  test("an unknown key is placed in the entry, or in assets", () => {
    expect(
      issues(
        file('{ "pullZones": [{ "id": 1 }, { "id": 2, "hostname": "x" }] }'),
      ),
    ).toEqual([
      { code: "unknown-key", path: "scripts.pullZones[1]", key: "hostname" },
    ]);
    expect(
      issues(file('{ "assets": { "directory": "a", "exclude": [] } }')),
    ).toEqual([
      { code: "unknown-key", path: "scripts.assets", key: "exclude" },
    ]);
  });

  test("a key written twice inside an entry, inside assets, and each of the two keys itself", () => {
    expect(
      issues(file('{ "pullZones": [{ "id": 1 }, { "id": 2, "id": 2 }] }')),
    ).toEqual([{ code: "duplicate-key", path: "scripts.pullZones[1].id" }]);
    expect(
      issues(file('{ "pullZones": [{ "name": "a", "name": "a" }] }')),
    ).toEqual([{ code: "duplicate-key", path: "scripts.pullZones[0].name" }]);
    expect(
      issues(file('{ "assets": { "directory": "a", "directory": "a" } }')),
    ).toEqual([{ code: "duplicate-key", path: "scripts.assets.directory" }]);
    expect(issues(file('{ "pullZones": [], "pullZones": [] }'))).toEqual([
      { code: "duplicate-key", path: "scripts.pullZones" },
    ]);
    expect(
      issues(
        file(
          '{ "assets": { "directory": "a" }, "assets": { "directory": "a" } }',
        ),
      ),
    ).toEqual([{ code: "duplicate-key", path: "scripts.assets" }]);
  });

  test("an unknown key written twice inside an entry is named, and its name is in no path", () => {
    expect(
      issues(file('{ "pullZones": [{ "id": 1, "x": 1, "x": 2 }] }')),
    ).toEqual([
      { code: "duplicate-key", path: "scripts.pullZones[0]", key: "x" },
      { code: "unknown-key", path: "scripts.pullZones[0]", key: "x" },
    ]);
  });

  test.each([
    "engine.kind",
    "assets.directory",
    "pullZones[]",
    "pullZones[0]",
    "pullZones[].id",
  ])("a key written %s is that key, not the path it spells: written twice, it is named, and its name is in no path", (key) => {
    expect(issues(file(`{ "${key}": 1, "${key}": 2 }`))).toEqual([
      { code: "duplicate-key", path: "scripts", key },
      { code: "unknown-key", path: "scripts", key },
    ]);
  });

  test("a list inside a list is not looked into: the element is not an object", () => {
    expect(issues(file('{ "pullZones": [[{ "id": 1, "id": 1 }]] }'))).toEqual([
      {
        code: "invalid",
        path: "scripts.pullZones[0]",
        expected: "an object with an id, a name, or both",
      },
    ]);
  });

  const CANARY = "canary-3f9a";
  test.each([
    ["an entry", `{ "pullZones": ["${CANARY}"] }`],
    ["an entry's id", `{ "pullZones": [{ "id": "${CANARY}" }] }`],
    ["an entry's name", `{ "pullZones": [{ "name": ["${CANARY}"] }] }`],
    [
      "a name listed twice",
      `{ "pullZones": [{ "name": "${CANARY}" }, { "name": "${CANARY}" }] }`,
    ],
    ["assets", `{ "assets": "${CANARY}" }`],
    ["assets.directory", `{ "assets": { "directory": ["${CANARY}"] } }`],
    [
      "assets.binding",
      `{ "assets": { "directory": "a", "binding": ["${CANARY}"] } }`,
    ],
    [
      "assets.uploadMode",
      `{ "assets": { "directory": "a", "uploadMode": "${CANARY}" } }`,
    ],
  ])("an issue quotes nothing of the file, as the value of %s: 0 occurrences", (_name, scripts) => {
    const decoded = decodeScriptsConfig(file(scripts));
    expect(decoded.kind).toBe("invalid");
    expect(JSON.stringify(decoded).split(CANARY).length - 1).toBe(0);
  });
});
