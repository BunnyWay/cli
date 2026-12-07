import { describe, expect, test } from "bun:test";
import { Either, Option } from "effect";
import {
  CREATABLE_KINDS,
  type CreatableKind,
  scriptIdFrom,
} from "../../script/domain/script.ts";
import {
  type ConfiguredName,
  configuredNameFrom,
  DEFAULT_CREATED_KIND,
  fileTarget,
  type MainFile,
  type MainFileRefusal,
  mainFileFrom,
  type ScriptTarget,
  scriptTarget,
} from "./deploy-target.ts";
import { isInvisible } from "./invisible.ts";

describe("mainFileFrom", () => {
  test.each([
    "dist/index.js",
    "index.js",
    "./dist/index.js",
    "././a.js",
    "a/./b.js",
    "a//b.js",
    ".hidden/a.js",
    ".a.js",
    "my dist/index.js",
    "dist/..a.js",
    "dist/a..js",
    "c/a.js",
    "dist/café.js",
    "dist/日本語.js",
    "dist/~a.js",
  ])("%p is a path a configuration may name", (text) => {
    expect(mainFileFrom(text)).toEqual(Either.right(text as MainFile));
  });

  const refused: ReadonlyArray<readonly [string, MainFileRefusal]> = [
    ["", "empty"],
    ["dist/\tindex.js", "invisible-character"],
    ["dist/index.js\n", "invisible-character"],
    ["\u001b[31mdist/index.js", "invisible-character"],
    ["dist/\u0000index.js", "invisible-character"],
    ["dist/\u007findex.js", "invisible-character"],
    ["dist/\u{85}index.js", "invisible-character"],
    ["dist/\u{9b}index.js", "invisible-character"],
    ["dist/\u{ad}index.js", "invisible-character"],
    ["dist/\u{61c}index.js", "invisible-character"],
    ["dist/\u{200b}index.js", "invisible-character"],
    ["dist/\u{200e}index.js", "invisible-character"],
    ["dist/\u{200f}index.js", "invisible-character"],
    ["dist/\u{2028}index.js", "invisible-character"],
    ["dist/\u{2029}index.js", "invisible-character"],
    ["dist/\u{202e}index.js", "invisible-character"],
    ["dist/\u{2060}index.js", "invisible-character"],
    ["dist/\u{2066}index.js", "invisible-character"],
    ["dist/\u{feff}index.js", "invisible-character"],
    ["dist/\u{e0041}index.js", "invisible-character"],
    ["dist\\index.js", "backslash"],
    ["\\dist\\index.js", "backslash"],
    ["..\\index.js", "backslash"],
    ["/dist/index.js", "absolute"],
    ["/", "absolute"],
    ["C:/dist/index.js", "drive"],
    ["C:a.js", "drive"],
    ["c:index.js", "drive"],
    ["..", "parent"],
    ["../index.js", "parent"],
    ["dist/../index.js", "parent"],
    ["dist/../../index.js", "parent"],
    ["./../index.js", "parent"],
    ["dist/..", "parent"],
    [".", "directory"],
    ["./", "directory"],
    ["dist/", "directory"],
    ["dist/.", "directory"],
    ["./.", "directory"],
    ["//", "absolute"],
    ["dist/index.js ", "trailing-dot-or-space"],
    ["dist/index.js.", "trailing-dot-or-space"],
    ["dist /index.js", "trailing-dot-or-space"],
    ["dist./index.js", "trailing-dot-or-space"],
    [".. /index.js", "trailing-dot-or-space"],
    ["...", "trailing-dot-or-space"],
  ];
  test.each(refused)("%p is refused: %s", (text, reason) => {
    expect(mainFileFrom(text)).toEqual(Either.left(reason));
  });
});

describe("isInvisible", () => {
  // Both ends of every range, and the character on each side of it.
  const ranges: ReadonlyArray<readonly [number, number]> = [
    [0x00, 0x1f],
    [0x7f, 0x9f],
    [0xad, 0xad],
    [0x61c, 0x61c],
    [0x200b, 0x200f],
    [0x2028, 0x202e],
    [0x2060, 0x206f],
    [0xfeff, 0xfeff],
    [0xe0000, 0xe007f],
  ];
  const is = (code: number) => isInvisible(String.fromCodePoint(code));

  test.each(
    ranges,
  )("U+%s to U+%s: every one of them, and neither neighbour", (first, last) => {
    const inside: number[] = [];
    for (let code = first; code <= last; code += 1) inside.push(code);
    expect(inside.filter((code) => !is(code))).toEqual([]);
    if (first > 0) expect(is(first - 1)).toBe(false);
    expect(is(last + 1)).toBe(false);
  });

  test("what is seen is not refused: letters of any script, a space, a tilde", () => {
    expect([..."aZ ~é日🙂"].filter(isInvisible)).toEqual([]);
  });
});

describe("scriptTarget", () => {
  const id = Option.getOrThrow(scriptIdFrom(7));
  const configured = Option.getOrThrow(scriptIdFrom(1001));
  const main = Either.getOrThrow(mainFileFrom("dist/index.js"));
  const some = Option.some;
  const none = Option.none;
  const name = Either.getOrThrow(configuredNameFrom("my-script"));
  type Configured = {
    id: Option.Option<typeof id>;
    name: Option.Option<ConfiguredName>;
    kind: Option.Option<CreatableKind>;
    main: Option.Option<MainFile>;
  };
  const project = (
    withId: boolean,
    named: Pick<Configured, "name" | "kind"> = { name: none(), kind: none() },
  ): Option.Option<Configured> =>
    some({
      id: withId ? some(configured) : none(),
      ...named,
      main: some(main),
    });
  // What is expected of a row, without the configuration a configuration-mode answer carries: the test adds the one that was given.
  type Expected =
    ScriptTarget<Configured> extends infer Target
      ? Target extends { readonly mode: "configuration" }
        ? Omit<Target, "configuration">
        : Target
      : never;
  const rows: ReadonlyArray<
    readonly [string, Parameters<typeof scriptTarget<Configured>>[0], Expected]
  > = [
    [
      "no configuration, an id: the argument",
      { id: some(id), configuration: none() },
      { mode: "link", script: { from: "argument", id } },
    ],
    [
      "no configuration, no id: the link, which is an answer and not a read",
      { id: none(), configuration: none() },
      { mode: "link", script: { from: "link" } },
    ],
    [
      "a configuration with an id, and an id given: the argument wins",
      { id: some(id), configuration: project(true) },
      { mode: "configuration", script: { from: "argument", id } },
    ],
    [
      "a configuration with an id: the configuration's",
      { id: none(), configuration: project(true) },
      {
        mode: "configuration",
        script: { from: "configuration", id: configured },
      },
    ],
    [
      "a configuration with an id and a name: the id, and nothing to create",
      {
        id: none(),
        configuration: project(true, { name: some(name), kind: none() }),
      },
      {
        mode: "configuration",
        script: { from: "configuration", id: configured },
      },
    ],
    [
      "a configuration with no id and no name: unnamed, and nothing to create",
      { id: none(), configuration: project(false) },
      {
        mode: "configuration",
        script: { from: "unnamed", creation: none() },
      },
    ],
    [
      "a configuration with a name and no id: unnamed, with the script to create, standalone when it does not say",
      {
        id: none(),
        configuration: project(false, { name: some(name), kind: none() }),
      },
      {
        mode: "configuration",
        script: {
          from: "unnamed",
          creation: some({ name, kind: "standalone" }),
        },
      },
    ],
    [
      "the kind written is the kind created",
      {
        id: none(),
        configuration: project(false, {
          name: some(name),
          kind: some("middleware"),
        }),
      },
      {
        mode: "configuration",
        script: {
          from: "unnamed",
          creation: some({ name, kind: "middleware" }),
        },
      },
    ],
    [
      "a kind with no name creates nothing",
      {
        id: none(),
        configuration: project(false, {
          name: none(),
          kind: some("middleware"),
        }),
      },
      {
        mode: "configuration",
        script: { from: "unnamed", creation: none() },
      },
    ],
    [
      "a name with an id given: the argument, and nothing to create",
      {
        id: some(id),
        configuration: project(false, { name: some(name), kind: none() }),
      },
      { mode: "configuration", script: { from: "argument", id } },
    ],
  ];

  test("the kind created when none is written is one the family creates", () => {
    expect(DEFAULT_CREATED_KIND).toBe("standalone");
    expect(CREATABLE_KINDS).toContain(DEFAULT_CREATED_KIND);
  });

  test.each(rows)("%s", (_name, given, expected) => {
    expect(scriptTarget(given)).toEqual(
      expected.mode === "configuration"
        ? { ...expected, configuration: Option.getOrThrow(given.configuration) }
        : expected,
    );
  });

  test("a configuration is carried as it was given, with whatever else its holder knows of it", () => {
    const held = {
      id: none(),
      name: none(),
      kind: none(),
      main: some(main),
      path: "bunny.jsonc",
    };
    const target = scriptTarget({
      id: none<typeof id>(),
      configuration: some(held),
    });
    expect(target.mode === "configuration" && target.configuration).toBe(held);
  });
});

describe("fileTarget", () => {
  const main = Either.getOrThrow(mainFileFrom("dist/index.js"));
  const configuration = (withMain: boolean) =>
    Option.some({
      id: Option.none(),
      name: Option.none(),
      kind: Option.none(),
      main: withMain ? Option.some(main) : Option.none(),
    });
  test.each([
    [
      "a file given, no configuration",
      { file: Option.some("a.js"), configuration: Option.none() },
      { from: "argument", path: "a.js" },
    ],
    [
      "a file given wins over main",
      { file: Option.some("a.js"), configuration: configuration(true) },
      { from: "argument", path: "a.js" },
    ],
    [
      "no file given: the configuration's main",
      { file: Option.none(), configuration: configuration(true) },
      { from: "main", main },
    ],
    [
      "no file given and no main: missing",
      { file: Option.none(), configuration: configuration(false) },
      { from: "missing" },
    ],
    [
      "no file given and no configuration: missing",
      { file: Option.none(), configuration: Option.none() },
      { from: "missing" },
    ],
  ] as const)("%s", (_name, given, expected) => {
    expect(fileTarget(given)).toEqual(expected);
  });
});

describe("configuredNameFrom", () => {
  test.each([
    "my-script",
    "a",
    "My Script",
    "  ",
    'with "quotes"',
    "é€",
    "x".repeat(500),
  ])("%p is a name a script may be created under", (text) => {
    const made = configuredNameFrom(text);
    expect(Either.isRight(made) && made.right === text).toBe(true);
  });

  test("no characters at all is refused", () => {
    expect(configuredNameFrom("")).toEqual(Either.left("empty"));
  });

  test.each([
    0x00, 0x0a, 0x1b, 0x7f, 0x85, 0xad, 0x200b, 0x202e, 0x2028, 0xfeff,
  ])("a character that is not seen (U+%s) is refused, wherever it is", (point) => {
    const hidden = String.fromCodePoint(point);
    expect(isInvisible(hidden)).toBe(true);
    for (const text of [hidden, `a${hidden}`, `${hidden}a`, `a${hidden}b`]) {
      expect(configuredNameFrom(text)).toEqual(
        Either.left("invisible-character"),
      );
    }
  });
});
