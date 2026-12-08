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
  type ZonesOfRun,
  zonesOfRun,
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
      { id: some(id), links: "counted", configuration: none() },
      { mode: "link", script: { from: "argument", id } },
    ],
    [
      "no configuration, no id: the link, which is an answer and not a read",
      { id: none(), links: "counted", configuration: none() },
      { mode: "link", script: { from: "link" } },
    ],
    [
      "a configuration with an id, and an id given: the argument wins",
      { id: some(id), links: "counted", configuration: project(true) },
      { mode: "configuration", script: { from: "argument", id } },
    ],
    [
      "a configuration with an id: the configuration's",
      { id: none(), links: "counted", configuration: project(true) },
      {
        mode: "configuration",
        script: { from: "configuration", id: configured },
      },
    ],
    [
      "a configuration with an id and a name: the id, and nothing to create",
      {
        id: none(),
        links: "counted",
        configuration: project(true, { name: some(name), kind: none() }),
      },
      {
        mode: "configuration",
        script: { from: "configuration", id: configured },
      },
    ],
    [
      "a configuration with no id and no name: unnamed, and nothing to create",
      { id: none(), links: "counted", configuration: project(false) },
      {
        mode: "configuration",
        script: { from: "unnamed", creation: none(), links: "counted" },
      },
    ],
    [
      "a configuration with a name and no id: unnamed, with the script to create, standalone when it does not say",
      {
        id: none(),
        links: "counted",
        configuration: project(false, { name: some(name), kind: none() }),
      },
      {
        mode: "configuration",
        script: {
          from: "unnamed",
          creation: some({ name, kind: "standalone" }),
          links: "counted",
        },
      },
    ],
    [
      "the kind written is the kind created",
      {
        id: none(),
        links: "counted",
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
          links: "counted",
        },
      },
    ],
    [
      "a kind with no name creates nothing",
      {
        id: none(),
        links: "counted",
        configuration: project(false, {
          name: none(),
          kind: some("middleware"),
        }),
      },
      {
        mode: "configuration",
        script: { from: "unnamed", creation: none(), links: "counted" },
      },
    ],
    [
      "a name with an id given: the argument, and nothing to create",
      {
        id: some(id),
        links: "counted",
        configuration: project(false, { name: some(name), kind: none() }),
      },
      { mode: "configuration", script: { from: "argument", id } },
    ],
    [
      "bound, no configuration, no id: no link is looked for, and the script is none",
      { id: none(), configuration: none(), links: "ignored" },
      { mode: "link", script: { from: "none" } },
    ],
    [
      "bound, no configuration, an id: the argument, as unbound",
      { id: some(id), configuration: none(), links: "ignored" },
      { mode: "link", script: { from: "argument", id } },
    ],
    [
      "bound, a configuration with no id: unnamed, and the link beside it is not looked at",
      { id: none(), configuration: project(false), links: "ignored" },
      {
        mode: "configuration",
        script: { from: "unnamed", creation: none(), links: "ignored" },
      },
    ],
    [
      "bound, a configuration with a name and no id: unnamed, with the script to create, and no link looked at",
      {
        id: none(),
        configuration: project(false, { name: some(name), kind: none() }),
        links: "ignored",
      },
      {
        mode: "configuration",
        script: {
          from: "unnamed",
          creation: some({ name, kind: "standalone" }),
          links: "ignored",
        },
      },
    ],
    [
      "bound, a configuration with an id: the configuration's, as unbound",
      { id: none(), configuration: project(true), links: "ignored" },
      {
        mode: "configuration",
        script: { from: "configuration", id: configured },
      },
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
      links: "counted",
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

describe("zonesOfRun: which pull zones a run sets up, and what becomes of a new script's linked zone", () => {
  // The caller's own values, opaque to the rule: its assets, its entries (with an id or without) and the zone a creation answered.
  const ASSETS = { directory: "dist" } as const;
  const BY_ID = { id: 7 } as const;
  const BY_NAME = { name: "to-create" } as const;
  const ZONE = { id: 42, name: "linked" } as const;
  type Entry = typeof BY_ID | typeof BY_NAME;

  /** The answer with what it says after the creation worked out for `linked`, so that a row is literal data. */
  const settled = (
    answer: ZonesOfRun<typeof ASSETS, Entry>,
    linked: Option.Option<typeof ZONE>,
  ) => ({
    assets:
      answer.assets.kind === "linked"
        ? { kind: "linked", once: answer.assets.after(linked) }
        : answer.assets,
    linked:
      answer.linked.kind === "leave"
        ? { kind: "leave", once: answer.linked.after(linked) }
        : answer.linked,
  });

  const yes = Option.some(ASSETS);
  const no = Option.none<typeof ASSETS>();
  const zone = Option.some(ZONE);
  const none = Option.none<typeof ZONE>();
  const empty: ReadonlyArray<Entry> = [];

  // Every row the commands' tests and scenarios show. `linked` is asked only after a creation: for a run that creates nothing it is none, and changes nothing.
  test.each([
    [
      "deploy to a script that exists, no assets: nothing of a pull zone",
      { creates: false, assets: no, listed: empty },
      none,
      { assets: { kind: "not-deployed" }, linked: { kind: "no-creation" } },
    ],
    [
      "the same beside a list with entries (assets left alone by --skip-publish)",
      { creates: false, assets: no, listed: [BY_ID, BY_NAME] },
      none,
      { assets: { kind: "not-deployed" }, linked: { kind: "no-creation" } },
    ],
    [
      "assets, a script that exists, no zone listed: one zone is created under the derived name",
      { creates: false, assets: yes, listed: empty },
      none,
      {
        assets: { kind: "derived", assets: ASSETS },
        linked: { kind: "no-creation" },
      },
    ],
    [
      "assets, a script that exists, a zone listed by its id: that one",
      { creates: false, assets: yes, listed: [BY_ID] },
      none,
      {
        assets: { kind: "listed", assets: ASSETS, entries: [BY_ID] },
        linked: { kind: "no-creation" },
      },
    ],
    [
      "assets, a script that exists, an entry with a name alone: that one, to create",
      { creates: false, assets: yes, listed: [BY_NAME] },
      none,
      {
        assets: { kind: "listed", assets: ASSETS, entries: [BY_NAME] },
        linked: { kind: "no-creation" },
      },
    ],
    [
      "assets, a script that exists, several entries: all of them, in the file's order",
      { creates: false, assets: yes, listed: [BY_NAME, BY_ID] },
      none,
      {
        assets: { kind: "listed", assets: ASSETS, entries: [BY_NAME, BY_ID] },
        linked: { kind: "no-creation" },
      },
    ],
    [
      "a script created, no assets, no zone listed: its linked zone is recorded (deploy/create-forced, create/config-no-id)",
      { creates: true, assets: no, listed: empty },
      zone,
      { assets: { kind: "not-deployed" }, linked: { kind: "record" } },
    ],
    [
      "the same with a creation that answered no zone: the recording was prepared all the same (create/config-no-id-no-pull-zone)",
      { creates: true, assets: no, listed: empty },
      none,
      { assets: { kind: "not-deployed" }, linked: { kind: "record" } },
    ],
    [
      "a script created, no assets, a list with entries: the linked zone is left alone, and said",
      { creates: true, assets: no, listed: [BY_ID] },
      zone,
      {
        assets: { kind: "not-deployed" },
        linked: { kind: "leave", once: { kind: "left-alone", zone: ZONE } },
      },
    ],
    [
      "the same with no linked zone: nothing to say",
      { creates: true, assets: no, listed: [BY_ID] },
      none,
      {
        assets: { kind: "not-deployed" },
        linked: { kind: "leave", once: { kind: "nothing" } },
      },
    ],
    [
      "a script created, assets, no zone listed: the linked zone is the one target, and is recorded (deploy-assets/create-forced-empty-list)",
      { creates: true, assets: yes, listed: empty },
      zone,
      {
        assets: { kind: "linked", once: { kind: "linked", zone: ZONE } },
        linked: { kind: "record" },
      },
    ],
    [
      "the same with no linked zone: the assets are not deployed (deploy-assets/create-forced-no-linked-zone-json)",
      { creates: true, assets: yes, listed: empty },
      none,
      {
        assets: { kind: "linked", once: { kind: "no-linked-zone" } },
        linked: { kind: "record" },
      },
    ],
    [
      "a script created, assets, a zone listed by its id: the entries are the targets and the linked zone is left alone (deploy-assets/create-forced-listed-entry)",
      { creates: true, assets: yes, listed: [BY_ID] },
      zone,
      {
        assets: { kind: "listed", assets: ASSETS, entries: [BY_ID] },
        linked: { kind: "leave", once: { kind: "left-alone", zone: ZONE } },
      },
    ],
    [
      "the same with an entry to create (deploy-assets/create-forced-named-entry)",
      { creates: true, assets: yes, listed: [BY_NAME] },
      zone,
      {
        assets: { kind: "listed", assets: ASSETS, entries: [BY_NAME] },
        linked: { kind: "leave", once: { kind: "left-alone", zone: ZONE } },
      },
    ],
    [
      "the same with no linked zone: the entries are still the targets (deploy-assets/create-forced-listed-entry-no-linked-zone)",
      { creates: true, assets: yes, listed: [BY_ID] },
      none,
      {
        assets: { kind: "listed", assets: ASSETS, entries: [BY_ID] },
        linked: { kind: "leave", once: { kind: "nothing" } },
      },
    ],
  ] as const)("%s", (_name, given, linked, expected) => {
    expect(settled(zonesOfRun<typeof ASSETS, Entry>(given), linked)).toEqual(
      expected,
    );
  });

  test("the assets handed in are carried to the answer that deploys them, the linked target included", () => {
    const answer = zonesOfRun({
      creates: true,
      assets: yes,
      listed: empty,
    });
    expect(answer.assets).toMatchObject({ kind: "linked", assets: ASSETS });
  });
});
