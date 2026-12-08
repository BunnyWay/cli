import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { jsonSchemaText } from "./json-schema.ts";
import { CURRENT_VERSION, KNOWN_VERSIONS } from "./schema.ts";
import {
  decodeScriptsConfig,
  SCRIPTS_EXPECTED,
  type ScriptsRoot,
  scriptsRootOf,
  templateRecordsOf,
} from "./scripts-config.ts";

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

/**
 * The value of what the parser read is walked a second time
 * (`getNodeValue`), and that walk overflows at depths the parser still
 * took. Measured on 2026-12-04 (Bun 1.4.4, macOS), one process per depth:
 * a `RangeError` from both readers from 16000 to 22500, the parser's own
 * refusal from 24000. The throw shows only while the code is cold: in this
 * process, after the rows above, every depth here answers, so each row
 * runs in a process of its own, which is what one run of the CLI is.
 *
 * Where the walk overflows is the runtime's to decide, so a row holds that
 * the reader answered, and with one of the two answers there are: the
 * parser's refusal, or what the text says when the walk got through.
 *
 * **So these rows hold the catch only where the runtime overflows at the
 * depths tried.** On Bun 1.4.4 on macOS it does at all four (a reader whose
 * catch is taken out fails every row). On a runtime with a deeper stack
 * every row can take the second answer, and the catch is then held by
 * nothing here. The control row shows that a throw fails a row; it does
 * not show that a throw happens.
 */
describe("a value the parser read and that is nested too deep to walk: an answer, never a throw, in a process of its own", () => {
  /** What a reader answers in a new process, as that process printed it. The value found for a `version` is the nest itself and is printed as the word `found`: printing it would be a third walk. */
  const cold = (call: string): unknown => {
    const probe = `
      import { decodeScriptsConfig, scriptsRootOf } from ${JSON.stringify(join(import.meta.dir, "scripts-config.ts"))};
      const nest = (depth) => "[".repeat(depth) + "]".repeat(depth);
      const answer = ${call};
      console.log(JSON.stringify(
        answer.kind === "object" && typeof answer.version === "object"
          ? { ...answer, version: "found" }
          : answer,
      ));
    `;
    const child = Bun.spawnSync(
      [process.execPath, "--no-install", "-e", probe],
      { cwd: import.meta.dir, stdout: "pipe", stderr: "pipe", timeout: 20_000 },
    );
    expect([child.exitCode, child.stderr.toString()]).toEqual([0, ""]);
    const answer: unknown = JSON.parse(child.stdout.toString());
    return answer;
  };
  const DEPTHS = [16_000, 18_000, 20_000, 22_000];
  const V = JSON.stringify(`"version": "${CURRENT_VERSION}"`);

  test.each(DEPTHS)("scriptsRootOf, a version nested %d deep", (depth) => {
    const answers: unknown[] = [
      { kind: "invalid", issue: { code: "too-deep" } },
      { kind: "object", version: "found" },
    ];
    expect(answers).toContainEqual(
      cold(`scriptsRootOf('{ "version": ' + nest(${depth}) + ' }')`),
    );
  });

  test.each(
    DEPTHS,
  )("decodeScriptsConfig, a key of the section nested %d deep", (depth) => {
    const answers: unknown[] = [
      { kind: "invalid", of: "file", issues: [{ code: "too-deep" }] },
      {
        kind: "invalid",
        of: "section",
        issues: [{ code: "unknown-key", path: "scripts", key: "x" }],
      },
    ];
    expect(answers).toContainEqual(
      cold(
        `decodeScriptsConfig('{ ' + ${V} + ', "scripts": { "x": ' + nest(${depth}) + ' } }')`,
      ),
    );
  });

  test("control: the same process answers a text that is not deep, and a reader that throws there fails the row", () => {
    expect(cold(`scriptsRootOf('{ "version": [] }')`)).toEqual({
      kind: "object",
      version: "found",
    });
    expect(() => cold(`(() => { throw new RangeError("deep"); })()`)).toThrow();
  });
});

describe("scriptsRootOf: the root, judged whether or not there is a section", () => {
  const V = `"version": "${CURRENT_VERSION}"`;
  const MARK = String.fromCodePoint(0xfeff);
  /** A row's answer, and for a root that is an object whether the text has a section: what the decoder is held to below. `scriptsRootOf` does not say it. */
  type Expected =
    | Exclude<ScriptsRoot, { kind: "object" }>
    | (Extract<ScriptsRoot, { kind: "object" }> & {
        readonly section: "present" | "absent";
      });
  const root = (
    section: "present" | "absent",
    version: Extract<ScriptsRoot, { kind: "object" }>["version"],
  ): Expected => ({ kind: "object", section, version });
  /** What `scriptsRootOf` answers for a row: the answer without the row's word on the section. */
  const answerOf = (expected: Expected): ScriptsRoot =>
    expected.kind === "object"
      ? { kind: "object", version: expected.version }
      : expected;

  const rows: ReadonlyArray<readonly [string, string, Expected]> = [
    ["an empty file", "", { kind: "blank" }],
    [
      "white space and comments",
      " \n// nothing\n/* yet */\n",
      { kind: "blank" },
    ],
    ["a byte-order mark and nothing else", MARK, { kind: "blank" }],
    [
      "a file cut short: the decoder's issue, with its place",
      `{\n  ${V},`,
      { kind: "invalid", issue: { code: "syntax", line: 2, column: 27 } },
    ],
    [
      "a lone closing brace is broken, not blank",
      "}",
      { kind: "invalid", issue: { code: "syntax", line: 1, column: 1 } },
    ],
    [
      "nesting the parser cannot follow",
      `${"[".repeat(20000)}${"]".repeat(20000)}`,
      { kind: "invalid", issue: { code: "too-deep" } },
    ],
    ["a list", "[]", { kind: "invalid", issue: { code: "root-not-object" } }],
    [
      "a string",
      `"scripts"`,
      { kind: "invalid", issue: { code: "root-not-object" } },
    ],
    ["null", "null", { kind: "invalid", issue: { code: "root-not-object" } }],
    [
      "no section, a known version",
      `{ ${V}, "app": {} }`,
      root("absent", "known"),
    ],
    ["no section and no version", `{ "app": {} }`, root("absent", "missing")],
    ["an empty object", "{}", root("absent", "missing")],
    [
      "no section, a version this CLI does not know: the value found",
      `{ "version": "1999-01-01" }`,
      root("absent", { unknown: "1999-01-01" }),
    ],
    [
      "no section, a version that is not text",
      `{ "version": 2 }`,
      root("absent", { unknown: 2 }),
    ],
    [
      "no section, a version that is null",
      `{ "version": null }`,
      root("absent", { unknown: null }),
    ],
    [
      "no section, a version that is an object",
      `{ "version": { "is": "${CURRENT_VERSION}" } }`,
      root("absent", { unknown: { is: CURRENT_VERSION } }),
    ],
    [
      "no section, the version written twice, the last one known: unknown, with the last",
      `{ "version": "1999-01-01", ${V} }`,
      root("absent", { unknown: CURRENT_VERSION }),
    ],
    [
      "no section, the version written twice, the first one known",
      `{ ${V}, "version": "1999-01-01" }`,
      root("absent", { unknown: "1999-01-01" }),
    ],
    [
      "no section, the same known version written twice",
      `{ ${V}, ${V} }`,
      root("absent", { unknown: CURRENT_VERSION }),
    ],
    [
      "a section and a known version",
      `{ ${V}, "scripts": {} }`,
      root("present", "known"),
    ],
    [
      "a section and no version",
      `{ "scripts": {} }`,
      root("present", "missing"),
    ],
    [
      "a section and an unknown version",
      `{ "version": "x", "scripts": { "id": 1 } }`,
      root("present", { unknown: "x" }),
    ],
    [
      "a section and the version written twice",
      `{ ${V}, ${V}, "scripts": {} }`,
      root("present", { unknown: CURRENT_VERSION }),
    ],
    [
      "a scripts that is null is a section",
      `{ ${V}, "scripts": null }`,
      root("present", "known"),
    ],
    [
      "a scripts that is a number is a section",
      `{ ${V}, "scripts": 4 }`,
      root("present", "known"),
    ],
    [
      "scripts written twice is a section",
      `{ ${V}, "scripts": {}, "scripts": {} }`,
      root("present", "known"),
    ],
    [
      "scripts written twice, the last one null",
      `{ ${V}, "scripts": { "id": 1 }, "scripts": null }`,
      root("present", "known"),
    ],
    [
      "a section that would not decode is a section: nothing of it is judged here",
      `{ ${V}, "scripts": { "nope": 1 } }`,
      root("present", "known"),
    ],
    [
      "the word in a comment, in a string and inside another block is no section",
      `{ ${V}, /* "scripts": {} */ "app": { "scripts": {}, "name": "scripts" } }`,
      root("absent", "known"),
    ],
    [
      "a version inside another block is not the file's",
      `{ "app": { ${V} } }`,
      root("absent", "missing"),
    ],
    [
      "comments, a trailing comma and a byte-order mark",
      `${MARK}// the project\n{\n  ${V}, // v\n  "scripts": {},\n}\n`,
      root("present", "known"),
    ],
  ];

  test.each(rows)("%s", (_name, text, expected) => {
    expect(scriptsRootOf(text)).toEqual(answerOf(expected));
  });

  test("every known version is known", () => {
    for (const version of KNOWN_VERSIONS) {
      expect(scriptsRootOf(`{ "version": "${version}" }`)).toEqual(
        answerOf(root("absent", "known")),
      );
    }
  });

  // What the decoder answers for the same text, as far as it says whether a section is there: `none` for a blank file and for one with no section, the file's own issue for a text that is not an object, anything else with a section. `create` learns whether there is a section from the decoder alone.
  test.each(
    rows,
  )("decodeScriptsConfig finds a section exactly where the row has one: %s", (_name, text, expected) => {
    const decoded = decodeScriptsConfig(text);
    switch (expected.kind) {
      case "blank":
        expect(decoded).toEqual({ kind: "none" });
        break;
      case "invalid":
        expect(decoded).toEqual({
          kind: "invalid",
          of: "file",
          issues: [expected.issue],
        });
        break;
      case "object":
        if (expected.section === "absent") {
          expect(decoded).toEqual({ kind: "none" });
        } else {
          expect(decoded.kind === "config" || decoded.kind === "invalid").toBe(
            true,
          );
          expect(decoded.kind === "invalid" && decoded.of).not.toBe("file");
        }
        break;
    }
  });

  test("beside a section, the version is judged as the decoder judges it: known exactly when the decoder has no issue with it", () => {
    for (const [, text, expected] of rows) {
      if (expected.kind !== "object" || expected.section !== "present")
        continue;
      const decoded = decodeScriptsConfig(text);
      const versionIssues =
        decoded.kind === "invalid"
          ? decoded.issues.filter(
              (issue) =>
                issue.code === "version-missing" ||
                issue.code === "version-unknown" ||
                (issue.code === "duplicate-key" && issue.path === "version"),
            )
          : [];
      expect([text, versionIssues.length === 0]).toEqual([
        text,
        expected.version === "known",
      ]);
    }
  });
});

describe("templateRecordsOf: a template's records, read from every section and every key", () => {
  const V = `"version": "${CURRENT_VERSION}"`;

  test("the three keys and the name, each as written", () => {
    expect(
      templateRecordsOf(
        `{ ${V}, "scripts": { "id": 4101, "name": "t", "pullZones": [{ "id": 1 }, { "name": "z" }], "assets": { "directory": "p", "binding": "zone-x" } } }`,
      ),
    ).toEqual({
      section: "object",
      ids: [4101],
      zoneLists: 1,
      zones: 2,
      bindings: ["zone-x"],
      names: ["t"],
      nameCommented: false,
    });
  });

  test("values that are not what the schema takes are read as written: the reader is lenient", () => {
    expect(
      templateRecordsOf(
        `{ "scripts": { "id": "abc", "pullZones": {}, "assets": { "binding": 5 }, "name": [] } }`,
      ),
    ).toMatchObject({
      ids: ["abc"],
      zoneLists: 1,
      zones: 1,
      bindings: [5],
      names: [[]],
    });
  });

  test("from every section and every key written twice, with what blocks the strip", () => {
    expect(
      templateRecordsOf(
        `{ ${V}, "scripts": { "id": 1 }, "scripts": { "id": 2, "id": 3, "pullZones": [{ "id": 7 }] } }`,
      ),
    ).toMatchObject({
      ids: [1, 2, 3],
      zoneLists: 1,
      zones: 1,
      blocked: { kind: "scripts-twice" },
    });
  });

  test("a binding in the second of two assets, the first not an object: read", () => {
    expect(
      templateRecordsOf(
        `{ ${V}, "scripts": { "assets": 1, "assets": { "binding": "x" } } }`,
      ),
    ).toMatchObject({ bindings: ["x"] });
  });

  test("a comment on a line of its own inside the value of the last key to take out: the comment blocks it", () => {
    expect(
      templateRecordsOf(
        `{ ${V}, "scripts": { "main": "a.js", "pullZones": [\n  // the template's\n  { "id": 7 }\n] } }`,
      )?.blocked,
    ).toEqual({ kind: "comment" });
  });

  test("an escaped key is that key", () => {
    expect(
      templateRecordsOf(
        `{ "\\u0073cripts": { "\\u0069d": 5, "assets": { "\\u0062inding": "z" } } }`,
      ),
    ).toMatchObject({ ids: [5], bindings: ["z"] });
  });

  test("an unknown key written twice is the decoder's own issue, with its key", () => {
    expect(
      templateRecordsOf(
        `{ ${V}, "scripts": { "id": 1, "x\\u001b": 1, "x\\u001b": 2 } }`,
      )?.blocked,
    ).toEqual({
      kind: "key-twice",
      issue: { code: "duplicate-key", path: "scripts", key: "x\u001b" },
    });
  });

  test("a section that is not an object holds no records, and says so", () => {
    expect(templateRecordsOf(`{ ${V}, "scripts": 5 }`)).toEqual({
      section: "not-object",
      ids: [],
      zoneLists: 0,
      zones: 0,
      bindings: [],
      names: [],
      nameCommented: false,
    });
  });

  test("records outside the section are not the template's records: at the root, under app, under assets, in a zone", () => {
    expect(
      templateRecordsOf(
        `{ "id": 1, "app": { "id": 2, "binding": "a" }, "scripts": { "binding": "direct", "assets": { "id": 3 }, "Id": 4, "ids": 5, "id ": 6, "bindings": "b" } }`,
      ),
    ).toMatchObject({ ids: [], zoneLists: 0, bindings: [] });
  });

  test("a text that is not a JSONC object: nothing", () => {
    for (const text of ["", "// only\n", "[]", "{", "5"]) {
      expect(templateRecordsOf(text)).toBeUndefined();
    }
  });
});

/**
 * The walks over a template's records, at depths the parser takes and a
 * walk may not: one row per place the nesting enters, each in a process of
 * its own, as the rows above. **So these rows hold the catch only where the
 * runtime overflows at the depths tried**, as the sentence above the rows
 * above says. Each row names the two answers it accepts: the parser's
 * refusal (nothing from the reader, which the record then calls
 * `unusable(too-deep)`), or the walk's (`too-deep`, which it calls
 * `records-held(too-deep)`). Nesting outside the section is never walked,
 * but the strip parses the text again from deeper in the stack, and that
 * parse overflows where the first did not: measured on 2026-12-04 (Bun
 * 1.4.4, macOS) at all four depths, so that row takes the walk's answer
 * too. On a runtime with a deeper stack every row can take a third answer,
 * the records read and taken out, and fails: these rows are then to be
 * measured again, not widened in silence.
 */
describe("templateRecordsOf and withoutTemplateRecords: a nesting too deep to walk, in a process of its own", () => {
  const cold = (where: string, depth: number): unknown => {
    const probe = `
      import { templateRecordsOf, withoutTemplateRecords } from ${JSON.stringify(join(import.meta.dir, "scripts-config.ts"))};
      const nest = "[".repeat(${depth}) + "]".repeat(${depth});
      const text = ${JSON.stringify(`{ "version": "${CURRENT_VERSION}", `)} + ${where} + " }";
      const read = templateRecordsOf(text);
      const removed = withoutTemplateRecords(text, {});
      console.log(JSON.stringify({
        read: read === undefined ? "none" : read.blocked?.kind ?? "read",
        removed: removed === undefined ? "none" : "answered",
      }));
    `;
    const child = Bun.spawnSync(
      [process.execPath, "--no-install", "-e", probe],
      { cwd: import.meta.dir, stdout: "pipe", stderr: "pipe", timeout: 20_000 },
    );
    expect([child.exitCode, child.stderr.toString()]).toEqual([0, ""]);
    const answer: unknown = JSON.parse(child.stdout.toString());
    return answer;
  };
  const DEPTHS = [16_000, 18_000, 20_000, 22_000];
  const PARSER = { read: "none", removed: "none" };
  const WALK = { read: "too-deep", removed: "none" };
  const PLACES: ReadonlyArray<readonly [string, string, unknown]> = [
    [
      "under scripts.assets",
      `'"scripts": { "id": 1, "assets": { "directory": ' + nest + ' } }'`,
      WALK,
    ],
    [
      "inside a pullZones element",
      `'"scripts": { "pullZones": [{ "id": ' + nest + ' }] }'`,
      WALK,
    ],
    ["as the value of id", `'"scripts": { "id": ' + nest + ' }'`, WALK],
    [
      "under a key of the section beside the records",
      `'"scripts": { "id": 1, "main": ' + nest + ' }'`,
      WALK,
    ],
    [
      "outside scripts, under a sibling key",
      `'"app": ' + nest + ', "scripts": { "id": 1 }'`,
      WALK,
    ],
  ];
  for (const [place, where, walk] of PLACES) {
    test.each(
      DEPTHS,
    )(`${place}, %d deep: the parser's refusal or the walk's answer`, (depth) => {
      expect([PARSER, walk]).toContainEqual(cold(where, depth));
    });
  }

  test("control: the same process answers a text that is not deep", () => {
    expect(cold(`'"scripts": { "id": 1, "main": [[]] }'`, 1)).toEqual({
      read: "read",
      removed: "answered",
    });
  });
});
