import { describe, expect, test } from "bun:test";
import { CURRENT_VERSION, type ScriptsConfigIssue } from "@bunny.net/config";
import { ProjectConfig, ProjectFileUnavailable } from "@bunny.net/effect-kit";
import {
  type MemoryConfigFile,
  memoryProjectConfig,
  runEffect,
} from "@bunny.net/effect-kit/testing";
import { isInvisible, type MainFileRefusal } from "@bunny.net/scripting";
import { Effect, Either, Option } from "effect";
import { ScriptsConfigNotAFile } from "./config-flag.ts";
import {
  issueLine,
  mainPath,
  mainRefused,
  nameRefused,
  printableKey,
  readScriptsProject,
  ScriptsConfigInvalid,
  scriptsConfigErrors,
  scriptsProjectFrom,
} from "./project-config.ts";

describe("issueLine: every code has its sentence", () => {
  const rows: ReadonlyArray<readonly [ScriptsConfigIssue, string]> = [
    [
      { code: "syntax", line: 4, column: 19 },
      "line 4, column 19: not valid JSONC",
    ],
    [{ code: "too-deep" }, "the file is nested too deeply to read"],
    [{ code: "root-not-object" }, "the file must hold an object"],
    [
      { code: "duplicate-key", path: "scripts.id" },
      "scripts.id: written more than once",
    ],
    [{ code: "version-missing" }, "version: required beside a scripts section"],
    [
      { code: "version-unknown", known: ["2026-05-11", "2027-01-01"] },
      'version: expected "2026-05-11" or "2027-01-01"',
    ],
    [
      { code: "unknown-key", path: "scripts.engine", key: "x" },
      'scripts.engine: unknown key "x"',
    ],
    [
      { code: "unknown-key", path: "scripts", key: "pullZone" },
      'scripts: unknown key "pullZone"',
    ],
    [
      { code: "unknown-key", path: "scripts.pullZones[1]", key: "x" },
      'scripts.pullZones[1]: unknown key "x"',
    ],
    [
      {
        code: "invalid",
        path: "scripts.id",
        expected: "a positive whole number",
      },
      "scripts.id: expected a positive whole number",
    ],
    [
      { code: "duplicate-key", path: "scripts", key: "x" },
      'scripts: key "x" is written more than once',
    ],
  ];
  test.each(rows)("%j", (issue, line) => {
    expect(issueLine(issue)).toBe(line);
  });
});

describe("printableKey: a key's name is the file's own text", () => {
  test("a plain name is quoted", () => {
    expect(printableKey("assets")).toBe('"assets"');
  });

  test("no character that is not seen is printed raw: each is written as its code point", () => {
    const hostile = [
      "\u{1b}",
      "\u{0}",
      "\u{7f}",
      "\u{85}",
      "\u{9b}",
      "\u{ad}",
      "\u{61c}",
      "\u{200b}",
      "\u{200e}",
      "\u{200f}",
      "\u{2028}",
      "\u{2029}",
      "\u{202e}",
      "\u{2060}",
      "\u{2066}",
      "\u{feff}",
      "\u{e0041}",
      "\n",
      "\r",
    ];
    const printed = printableKey(hostile.join("x"));
    expect([...printed].filter(isInvisible)).toEqual([]);
    // Below a space JSON's own escape is used; above it, the code point.
    expect(printed).toContain("\\u001b");
    expect(printed).toContain("\\n");
    for (const hex of [
      "7f",
      "85",
      "9b",
      "ad",
      "61c",
      "200b",
      "200e",
      "200f",
      "2028",
      "2029",
      "202e",
      "2060",
      "2066",
      "feff",
      "e0041",
    ]) {
      expect(printed).toContain(`\\u{${hex}}`);
    }
  });

  test("a quote and a backslash in a name cannot close the quotes", () => {
    expect(printableKey('a"b\\c')).toBe('"a\\"b\\\\c"');
  });

  test("a long name is cut", () => {
    expect(printableKey("k".repeat(500)).length).toBeLessThan(70);
  });
});

describe("readScriptsProject", () => {
  const read = (files: Record<string, MemoryConfigFile>, cwd: string) =>
    runEffect(
      Effect.either(readScriptsProject).pipe(
        Effect.provideService(
          ProjectConfig,
          memoryProjectConfig(new Map(Object.entries(files)), cwd),
        ),
      ),
    );
  const file = (scripts: string) => ({
    text: `{ "version": "${CURRENT_VERSION}", "scripts": ${scripts} }`,
  });

  test("no file, and a file with no section, are both no configuration", async () => {
    expect(await read({}, "/work")).toEqual(Either.right(Option.none()));
    expect(
      await read({ "/work/bunny.jsonc": { text: '{ "sites": {} }' } }, "/work"),
    ).toEqual(Either.right(Option.none()));
  });

  test("a section in the working directory: the model's values, the path as typed from here, and where main is", async () => {
    const found = await read(
      { "/work/bunny.jsonc": file('{ "id": 1001, "main": "dist/index.js" }') },
      "/work",
    );
    const project = Option.getOrThrow(Either.getOrThrow(found));
    expect(project).toMatchObject({
      path: "bunny.jsonc",
      here: true,
      directory: "/work",
    });
    expect<number | null>(Option.getOrNull(project.id)).toBe(1001);
    expect(mainPath(project, Option.getOrThrow(project.main))).toBe(
      "/work/dist/index.js",
    );
  });

  test("a section above: the path leads up, and main is relative to the file, not to here", async () => {
    const found = await read(
      { "/work/bunny.jsonc": file('{ "main": "dist/index.js" }') },
      "/work/src/deep",
    );
    const project = Option.getOrThrow(Either.getOrThrow(found));
    expect(project).toMatchObject({ path: "../../bunny.jsonc", here: false });
    expect(mainPath(project, Option.getOrThrow(project.main))).toBe(
      "/work/dist/index.js",
    );
  });

  test("a service bound to apps/api/scripts.jsonc answers that file, with path apps/api/scripts.jsonc, here false and directory apps/api, though the working directory's bunny.jsonc has a section", async () => {
    const found = await runEffect(
      Effect.either(readScriptsProject).pipe(
        Effect.provideService(
          ProjectConfig,
          memoryProjectConfig(
            new Map(
              Object.entries({
                "/work/bunny.jsonc": file('{ "id": 1003 }'),
                "/work/apps/api/scripts.jsonc": file(
                  '{ "id": 1001, "main": "dist/index.js" }',
                ),
              }),
            ),
            { cwd: "/work", config: "/work/apps/api/scripts.jsonc" },
          ),
        ),
      ),
    );
    const project = Option.getOrThrow(Either.getOrThrow(found));
    expect(project.path).toBe("apps/api/scripts.jsonc");
    expect(project).toMatchObject({ here: false, directory: "/work/apps/api" });
    expect<number | null>(Option.getOrNull(project.id)).toBe(1001);
    expect(mainPath(project, Option.getOrThrow(project.main))).toBe(
      "/work/apps/api/dist/index.js",
    );
  });

  test("a missing named file and a named directory are ScriptsConfigNotAFile, mapped before the typed-id catch, with the path as read from the working directory", async () => {
    const bound = (config: string, files: Record<string, MemoryConfigFile>) =>
      runEffect(
        Effect.either(readScriptsProject).pipe(
          Effect.provideService(
            ProjectConfig,
            memoryProjectConfig(new Map(Object.entries(files)), {
              cwd: "/work/apps/web",
              config,
            }),
          ),
        ),
      );
    const near = { "/work/apps/web/bunny.jsonc": file('{ "id": 1003 }') };
    expect(await bound("/work/apps/none/x.jsonc", near)).toEqual(
      Either.left(
        new ScriptsConfigNotAFile({
          path: "../none/x.jsonc",
          found: "nothing",
        }),
      ),
    );
    expect(
      await bound("/work/apps/api", {
        ...near,
        "/work/apps/api/keep": { text: "" },
      }),
    ).toEqual(
      Either.left(
        new ScriptsConfigNotAFile({ path: "../api", found: "directory" }),
      ),
    );
    // A dangling link is a file that cannot be read, as unbound: the family's failure, which a typed id passes over.
    expect(
      await bound("/work/apps/api/x.jsonc", {
        "/work/apps/api/x.jsonc": { link: "nowhere.jsonc" },
      }),
    ).toEqual(
      Either.left(
        new ProjectFileUnavailable({
          path: "../api/x.jsonc",
          operation: "read",
          code: "ENOENT",
        }),
      ),
    );
  });

  test("bound: a path given with a character that is not seen is escaped in the failures of a file that cannot be used or read", async () => {
    const hidden = "/work/apps/a\u200bb/x.jsonc";
    const read = (file: MemoryConfigFile) =>
      runEffect(
        Effect.either(readScriptsProject).pipe(
          Effect.provideService(
            ProjectConfig,
            memoryProjectConfig(new Map([[hidden, file]]), {
              cwd: "/work",
              config: hidden,
            }),
          ),
        ),
      );
    const broken = await read({ text: '{\n  "scripts": \n' });
    expect(
      Either.isLeft(broken) &&
        broken.left._tag === "ScriptsConfigInvalid" &&
        scriptsConfigErrors.ScriptsConfigInvalid(broken.left).message,
    ).toBe('"apps/a\\u{200b}b/x.jsonc" cannot be used (1 issue).');
    expect(await read({ unreadable: "EACCES" })).toEqual(
      Either.left(
        new ProjectFileUnavailable({
          path: '"apps/a\\u{200b}b/x.jsonc"',
          operation: "read",
          code: "EACCES",
        }),
      ),
    );
  });

  test("bound: a refused main names the file given, whatever its name; unbound, a file found above is still named bunny.jsonc", async () => {
    const issues = async (cwd: string, config?: string) => {
      const found = await runEffect(
        Effect.either(readScriptsProject).pipe(
          Effect.provideService(
            ProjectConfig,
            memoryProjectConfig(
              new Map(
                Object.entries({
                  "/work/bunny.jsonc": file('{ "main": "/abs.js" }'),
                  "/work/apps/x.jsonc": file('{ "main": "/abs.js" }'),
                }),
              ),
              { cwd, ...(config === undefined ? {} : { config }) },
            ),
          ),
        ),
      );
      return Either.isLeft(found) && found.left._tag === "ScriptsConfigInvalid"
        ? found.left.issues
        : [];
    };
    expect(await issues("/work", "/work/apps/x.jsonc")).toEqual([
      "scripts.main: the path is relative to apps/x.jsonc; it may not start with /",
    ]);
    expect(await issues("/work/apps")).toEqual([
      "scripts.main: the path is relative to bunny.jsonc; it may not start with /",
    ]);
  });

  test("`assets` and `pullZones` are accepted, and answered as they were decoded: no value of the storage or of the pull-zone context is made here", async () => {
    const found = await read(
      {
        "/work/bunny.jsonc": file(
          '{ "id": 1001, "pullZones": [{ "id": 4242, "name": "my-script" }, { "name": "second" }], "assets": { "directory": "./public", "binding": "my-assets", "uploadMode": "in-sync" } }',
        ),
      },
      "/work",
    );
    const project = Option.getOrThrow(Either.getOrThrow(found));
    expect(project.pullZones).toEqual([
      { id: 4242, name: "my-script" },
      { name: "second" },
    ]);
    expect(Option.getOrThrow(project.assets)).toEqual({
      directory: "./public",
      binding: "my-assets",
      uploadMode: "in-sync",
    });
  });

  test("a section with neither key: no assets, and an empty list", async () => {
    const found = await read(
      { "/work/bunny.jsonc": file('{ "id": 1001 }') },
      "/work",
    );
    const project = Option.getOrThrow(Either.getOrThrow(found));
    expect(Option.isNone(project.assets)).toBe(true);
    expect(project.pullZones).toEqual([]);
  });

  test("`pullZone`, the key of an earlier draft, is an unknown key as any other, and what is wrong inside the two keys is said with its whole path", async () => {
    const found = await read(
      {
        "/work/bunny.jsonc": file(
          '{ "pullZone": "my-script", "pullZones": [{ "id": 4242 }, { "id": 0, "x": 1 }], "assets": { "directory": 7 } }',
        ),
      },
      "/work",
    );
    expect(
      Either.isLeft(found) && found.left._tag === "ScriptsConfigInvalid"
        ? found.left.issues
        : found,
    ).toEqual([
      "scripts.pullZones[1].id: expected a positive whole number",
      'scripts.pullZones[1]: unknown key "x"',
      "scripts.assets.directory: expected a path, as text",
      'scripts: unknown key "pullZone"',
    ]);
  });

  test("the codec's issues become lines, with the file's path", async () => {
    const found = await read(
      { "/work/bunny.jsonc": file('{ "id": 0, "extra": 1 }') },
      "/work/src",
    );
    expect(found).toMatchObject({
      _tag: "Left",
      left: {
        _tag: "ScriptsConfigInvalid",
        path: "../bunny.jsonc",
        issues: [
          "scripts.id: expected a positive whole number",
          'scripts: unknown key "extra"',
        ],
      },
    });
  });

  test.each([
    [
      "../outside.js",
      'scripts.main: the file must be inside the project; ".." is not allowed',
    ],
    [
      "/etc/passwd",
      "scripts.main: the path is relative to bunny.jsonc; it may not start with /",
    ],
    ["dist/", "scripts.main: expected a file, not a directory"],
  ])("a main the model refuses (%s) is an issue of the same error", async (main, line) => {
    const found = await read(
      { "/work/bunny.jsonc": file(JSON.stringify({ main })) },
      "/work",
    );
    expect(found).toMatchObject({
      _tag: "Left",
      left: { _tag: "ScriptsConfigInvalid", issues: [line] },
    });
  });

  test("an unreadable file above fails with the path as it reads from here, and the system's code", async () => {
    const found = await read(
      { "/work/bunny.jsonc": { unreadable: "EISDIR" } },
      "/work/src",
    );
    expect(Either.getOrThrowWith(Either.flip(found), String)).toEqual(
      new ProjectFileUnavailable({
        path: "../bunny.jsonc",
        operation: "read",
        code: "EISDIR",
      }),
    );
  });

  test("a file that does not parse is a broken file, whether or not it has a section", async () => {
    const found = await read(
      { "/work/bunny.jsonc": { text: "{ 'sites': {} }" } },
      "/work",
    );
    expect(Either.getOrThrowWith(Either.flip(found), String)).toMatchObject({
      _tag: "ScriptsConfigInvalid",
      of: "file",
      issues: ["line 1, column 3: not valid JSONC"],
    });
  });
});

describe("scriptsProjectFrom: the name and the kind a script is created with", () => {
  const right = (section: Parameters<typeof scriptsProjectFrom>[0]) =>
    Either.getOrThrow(scriptsProjectFrom(section));

  test("a name and a kind are carried in the model's values; left out, each is none", () => {
    expect(right({ name: "my-script", type: "middleware" })).toMatchObject({
      name: Option.some("my-script"),
      kind: Option.some("middleware"),
    });
    expect(right({ name: "my-script" })).toMatchObject({
      name: Option.some("my-script"),
      kind: Option.none(),
    });
    expect(right({ type: "standalone" })).toMatchObject({
      name: Option.none(),
      kind: Option.some("standalone"),
    });
  });

  test("a name of spaces is carried as it is: what a name may be is the API's to say", () => {
    expect(Option.getOrNull(right({ name: "  " }).name) === "  ").toBe(true);
  });

  test("a name with a character that is not shown is one issue, the character written out and the name cut", () => {
    const hidden = String.fromCodePoint(0x200b);
    expect(scriptsProjectFrom({ name: `a${hidden}b` })).toEqual(
      Either.left([
        'scripts.name: holds a character that is not shown ("a\\u{200b}b")',
      ]),
    );
    const long = `${"n".repeat(70)}${hidden}`;
    const issue = Either.getOrThrow(
      Either.flip(scriptsProjectFrom({ name: long })),
    )[0];
    expect(issue).toBe(
      `scripts.name: holds a character that is not shown ("${"n".repeat(60)}…")`,
    );
  });

  test("both reasons a name is refused have their words, the one the schema says first too", () => {
    expect(nameRefused("empty", "")).toBe("expected a non-empty string");
    expect(nameRefused("invisible-character", "x")).toBe(
      'holds a character that is not shown ("x")',
    );
    expect(scriptsProjectFrom({ name: "" })).toEqual(
      Either.left(["scripts.name: expected a non-empty string"]),
    );
  });

  test("the file a section came from is kept as the service handed it out", async () => {
    const config = memoryProjectConfig(
      new Map([
        [
          "/work/bunny.jsonc",
          {
            text: `{ "version": "${CURRENT_VERSION}", "scripts": { "name": "a" } }`,
          },
        ],
      ]),
      "/work/src",
    );
    const found = await runEffect(
      Effect.gen(function* () {
        const project = Option.getOrThrow(yield* readScriptsProject);
        // The very object: the service takes it back for a rewrite, and would not know a copy.
        yield* config.writable(project.file);
        return project;
      }).pipe(Effect.provideService(ProjectConfig, config)),
    );
    expect(found.file.path).toBe("/work/bunny.jsonc");
    expect(found.path).toBe("../bunny.jsonc");
  });
});

describe("scriptsProjectFrom: the model has the last word", () => {
  test("an id the model refuses is an issue, though the schema would have refused it first", () => {
    expect(scriptsProjectFrom({ id: 0 })).toEqual(
      Either.left(["scripts.id: expected a positive whole number"]),
    );
    expect(scriptsProjectFrom({ id: 1.5, main: "../x.js" })).toEqual(
      Either.left([
        "scripts.id: expected a positive whole number",
        'scripts.main: the file must be inside the project; ".." is not allowed',
      ]),
    );
  });

  test("nothing set is a section that names nothing", () => {
    expect(scriptsProjectFrom({})).toEqual(
      Either.right({
        id: Option.none(),
        name: Option.none(),
        kind: Option.none(),
        main: Option.none(),
      }),
    );
  });

  test("every reason a main is refused has its sentence", () => {
    const sentences: Record<MainFileRefusal, string> = {
      empty: "expected a path, as text",
      "invisible-character":
        "a path may not hold an invisible or control character",
      backslash: 'write "/" between directories, not "\\"',
      absolute: "the path is relative to bunny.jsonc; it may not start with /",
      drive: "the path is relative to bunny.jsonc; it may not name a drive",
      parent: 'the file must be inside the project; ".." is not allowed',
      directory: "expected a file, not a directory",
      "trailing-dot-or-space": "a name may not end with a dot or a space",
    };
    expect(mainRefused("bunny.jsonc")).toEqual(sentences);
  });
});

describe("how the configuration's failures read", () => {
  const invalid = (of: "file" | "section", issues: ReadonlyArray<string>) =>
    scriptsConfigErrors.ScriptsConfigInvalid(
      new ScriptsConfigInvalid({ path: "../bunny.jsonc", of, issues }),
    );

  test("a wrong section: a count, and one list line per issue", () => {
    expect(invalid("section", ["a: b"])).toEqual({
      message: "../bunny.jsonc is not a valid scripts configuration (1 issue).",
      hint: "- a: b",
    });
    expect(invalid("section", ["a: b", "c: d"])).toEqual({
      message:
        "../bunny.jsonc is not a valid scripts configuration (2 issues).",
      hint: "- a: b\n- c: d",
    });
  });

  test("a broken file is not called a scripts configuration", () => {
    expect(invalid("file", ["line 1, column 3: not valid JSONC"])).toEqual({
      message: "../bunny.jsonc cannot be used (1 issue).",
      hint: "- line 1, column 3: not valid JSONC",
    });
  });

  test("twenty issues are listed, and the rest counted: the message has the whole count", () => {
    const issues = Array.from({ length: 25 }, (_, n) => `k${n}: x`);
    const { message, hint } = invalid("section", issues);
    expect(message).toContain("(25 issues)");
    expect(hint.split("\n")).toEqual([
      ...issues.slice(0, 20).map((issue) => `- ${issue}`),
      "- and 5 more",
    ]);
    // Exactly twenty: all of them, and no "more".
    expect(
      invalid("section", issues.slice(0, 20)).hint.split("\n").length,
    ).toBe(20);
  });

  test("twenty-one issues: twenty listed and one more counted, none dropped", () => {
    const issues = Array.from({ length: 21 }, (_, n) => `k${n}: x`);
    expect(invalid("section", issues).hint.split("\n").at(-1)).toBe(
      "- and 1 more",
    );
  });

  test("a key's name goes through the printer in every line that prints one", () => {
    // Longer than is printed, and with a mark that reverses the text after it.
    const key = `${"k".repeat(70)}${String.fromCodePoint(0x202e)}`;
    const marked = `k${String.fromCodePoint(0x202e)}`;
    for (const issue of [
      { code: "unknown-key", path: "scripts", key } as const,
      { code: "duplicate-key", path: "scripts", key } as const,
    ]) {
      expect(issueLine(issue)).toContain(`${"k".repeat(60)}…"`);
    }
    for (const issue of [
      { code: "unknown-key", path: "scripts", key: marked } as const,
      { code: "duplicate-key", path: "scripts", key: marked } as const,
    ]) {
      expect(issueLine(issue)).toContain('"k\\u{202e}"');
    }
  });
});
