import { describe, expect, test } from "bun:test";
import { Either, Option } from "effect";
import {
  AssetsDirectory,
  type AssetsDirectoryText,
  acceptableDirectory,
  assetsDirectoryTextFrom,
  type ComponentKind,
  type DirectoryRefusal,
  type DirectoryTextRefusal,
  directoryNames,
  isAbsoluteRoot,
  judged,
  mainDirectoryNames,
  rootItself,
} from "./assets-directory.ts";

const point = (code: number) => String.fromCodePoint(code);

const text = (given: string): AssetsDirectoryText =>
  Either.getOrThrow(assetsDirectoryTextFrom(given));

describe("assetsDirectoryTextFrom", () => {
  const accepted: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
    ["public", ["public"]],
    ["./public", ["public"]],
    ["public/", ["public"]],
    ["dist/site", ["dist", "site"]],
    ["./dist//site/./", ["dist", "site"]],
    [".output/public", [".output", "public"]],
    ["a b/c d", ["a b", "c d"]],
    [`caf${point(0xe9)}`, [`caf${point(0xe9)}`]],
  ];

  test.each(accepted)("%p is accepted, as it is given", (given, names) => {
    expect(
      Either.map(assetsDirectoryTextFrom(given), (made) => `${made}`),
    ).toEqual(Either.right(given));
    expect(directoryNames(text(given))).toEqual(names);
  });

  const refused: ReadonlyArray<readonly [string, DirectoryTextRefusal]> = [
    ["", "empty"],
    [".", "project-directory"],
    ["./", "project-directory"],
    ["././/.", "project-directory"],
    ["..", "parent"],
    ["../public", "parent"],
    ["public/..", "parent"],
    ["a/../b", "parent"],
    ["./../a", "parent"],
    ["/public", "absolute"],
    ["/", "absolute"],
    ["C:/public", "drive"],
    ["c:public", "drive"],
    ["public\\site", "backslash"],
    ["..\\public", "backslash"],
    ["\\\\host\\share", "backslash"],
    [`pub${point(0x202e)}lic`, "invisible-character"],
    ["public\n", "invisible-character"],
    [`public${point(0x200b)}`, "invisible-character"],
    ["public\ud800", "ill-formed"],
    ["public.", "trailing-dot-or-space"],
    ["public ", "trailing-dot-or-space"],
    ["a /b", "trailing-dot-or-space"],
    [".. /b", "trailing-dot-or-space"],
    ["...", "trailing-dot-or-space"],
  ];

  test.each(refused)("%p is refused: %s", (given, reason) => {
    expect(assetsDirectoryTextFrom(given)).toEqual(Either.left(reason));
  });
});

describe("isAbsoluteRoot", () => {
  test.each([
    "/work",
    "/",
    "C:\\work",
    "c:/work",
    "\\\\host\\share",
  ])("%p is absolute", (root) => {
    expect(isAbsoluteRoot(root)).toBe(true);
  });

  test.each([
    "",
    ".",
    "work",
    "./work",
    "../work",
    "C:work",
    "~/work",
  ])("%p is not", (root) => {
    expect(isAbsoluteRoot(root)).toBe(false);
  });
});

describe("acceptableDirectory", () => {
  const D: ComponentKind = "directory";
  type Row = readonly [
    what: string,
    relative: string,
    mainDirectory: Option.Option<string>,
    components: ReadonlyArray<ComponentKind>,
    refusal: Option.Option<DirectoryRefusal>,
  ];
  const none = Option.none();
  const holdsMain = Option.some<DirectoryRefusal>({ kind: "holds-main" });
  const notPlaced = Option.some<DirectoryRefusal>({ kind: "main-not-placed" });

  const accepted: ReadonlyArray<Row> = [
    ["a directory, with no main to compare", "public", none, [D, D], none],
    ["two names down", "dist/site", none, [D, D, D], none],
    ["beside main's directory", "public", Option.some("dist"), [D, D], none],
    ["main at the root", "public", Option.some(""), [D, D], none],
    [
      "below main's directory",
      "dist/public",
      Option.some("dist"),
      [D, D, D],
      none,
    ],
    [
      "a name that starts as main's directory does",
      "dist-site",
      Option.some("dist"),
      [D, D],
      none,
    ],
    [
      "beside main's directory, two names down",
      "dist/site",
      Option.some("dist/server"),
      [D, D, D],
      none,
    ],
    [
      "more facts than components: the rest is not looked at",
      "public",
      none,
      [D, D, "link"],
      none,
    ],
  ];

  const refused: ReadonlyArray<Row> = [
    ["main's own directory", "dist", Option.some("dist"), [D, D], holdsMain],
    [
      "main's own directory, spelled another way",
      "./dist/",
      Option.some("dist"),
      [D, D],
      holdsMain,
    ],
    [
      "a directory that holds main's",
      "dist",
      Option.some("dist/server"),
      [D, D],
      holdsMain,
    ],
    [
      "a directory that holds main's, two names up",
      "a",
      Option.some("a/b/c"),
      [D, D],
      holdsMain,
    ],
    [
      "main's directory under another case",
      "Dist",
      Option.some("dist/server"),
      [D, D],
      holdsMain,
    ],
    [
      "main's directory under another Unicode form",
      `caf${point(0xe9)}`,
      Option.some(`cafe${point(0x301)}/server`),
      [D, D],
      holdsMain,
    ],
    [
      "main's directory is refused before anything of the machine: the facts do not matter",
      "dist",
      Option.some("dist"),
      ["absent"],
      holdsMain,
    ],
    // A main directory that is not the plain relative form: each of these, compared name by name, would say the assets directory does not hold it.
    [
      "main's directory given as an absolute path",
      "Src",
      Option.some("/base/real/Src"),
      [D, D],
      notPlaced,
    ],
    [
      "main's directory reached through a parent segment",
      "Src",
      Option.some("x/../Src"),
      [D, D],
      notPlaced,
    ],
    [
      "main's directory with a leading dot segment",
      "Src",
      Option.some("./Src"),
      [D, D],
      notPlaced,
    ],
    [
      "main's directory with a trailing slash",
      "Src",
      Option.some("Src/"),
      [D, D],
      notPlaced,
    ],
    [
      "main's directory with a doubled slash",
      "Src",
      Option.some("Src//lib"),
      [D, D],
      notPlaced,
    ],
    [
      "main's directory with a backslash",
      "Src",
      Option.some("Src\\lib"),
      [D, D],
      notPlaced,
    ],
    [
      "main's directory on a drive",
      "Src",
      Option.some("C:/real/Src"),
      [D, D],
      notPlaced,
    ],
    [
      "the root written as a dot, where the empty text is the root",
      "public",
      Option.some("."),
      [D, D],
      notPlaced,
    ],
    [
      "a main directory that is not placed is refused though it names another directory",
      "public",
      Option.some("/base/real/dist"),
      [D, D],
      notPlaced,
    ],
    [
      "a main directory that is not placed is refused before anything of the machine",
      "public",
      Option.some("../dist"),
      ["link"],
      notPlaced,
    ],
    [
      "the root is a link",
      "public",
      none,
      ["link"],
      Option.some({ kind: "link", at: [] }),
    ],
    [
      "the directory is a link",
      "public",
      none,
      [D, "link"],
      Option.some({ kind: "link", at: ["public"] }),
    ],
    [
      "a name on the way is a link",
      "a/b/c",
      none,
      [D, D, "link"],
      Option.some({ kind: "link", at: ["a", "b"] }),
    ],
    [
      "the directory is a file",
      "public",
      none,
      [D, "other"],
      Option.some({ kind: "not-a-directory", at: ["public"] }),
    ],
    [
      "a name on the way is a file",
      "a/b",
      none,
      [D, "other"],
      Option.some({ kind: "not-a-directory", at: ["a"] }),
    ],
    [
      "the root is not a directory",
      "public",
      none,
      ["other"],
      Option.some({ kind: "not-a-directory", at: [] }),
    ],
    [
      "the directory is not there",
      "public",
      none,
      [D, "absent"],
      Option.some({ kind: "absent", at: ["public"] }),
    ],
    [
      "the root is not there",
      "public",
      none,
      ["absent"],
      Option.some({ kind: "absent", at: [] }),
    ],
    [
      "facts that say too little: what is not said is absent",
      "a/b",
      none,
      [D, D],
      Option.some({ kind: "absent", at: ["a", "b"] }),
    ],
    [
      "no facts at all",
      "public",
      none,
      [],
      Option.some({ kind: "absent", at: [] }),
    ],
    [
      "a link comes before what is after it",
      "a/b",
      none,
      [D, "link", "absent"],
      Option.some({ kind: "link", at: ["a"] }),
    ],
  ];

  test.each([
    ...accepted,
    ...refused,
  ])("%s", (_what, relative, mainDirectory, components, refusal) => {
    expect(
      acceptableDirectory(text(relative), mainDirectory, { components }),
    ).toEqual(refusal);
  });

  test("the control: each refused row has a twin that is accepted", () => {
    expect(accepted.every((row) => Option.isNone(row[4]))).toBe(true);
    expect(refused.every((row) => Option.isSome(row[4]))).toBe(true);
  });
});

describe("mainDirectoryNames", () => {
  test.each([
    ["", []],
    ["dist", ["dist"]],
    ["dist/server/out", ["dist", "server", "out"]],
    [".output/server", [".output", "server"]],
    ["a b/c.d", ["a b", "c.d"]],
    ["...", ["..."]],
  ])("%p is the plain relative form", (given, names) => {
    expect(mainDirectoryNames(given)).toEqual(Option.some(names));
  });

  test.each([
    "/",
    "/base/real/Src",
    ".",
    "./",
    "./Src",
    "Src/.",
    "Src/./lib",
    "..",
    "../Src",
    "x/../Src",
    "Src/..",
    "Src/",
    "Src//lib",
    "Src\\lib",
    "\\\\host\\share",
    "C:",
    "C:/real/Src",
    "c:Src",
  ])("%p is not", (given) => {
    expect(mainDirectoryNames(given)).toEqual(Option.none());
  });
});

describe("rootItself", () => {
  test.each([
    ["/base/rootlink", "/base/rootlink"],
    ["/base/rootlink/", "/base/rootlink"],
    ["/base/rootlink//", "/base/rootlink"],
    ["/base/rootlink/.", "/base/rootlink"],
    ["/base/rootlink/./", "/base/rootlink"],
    ["/base/rootlink/././/.", "/base/rootlink"],
    ["/", "/"],
    ["//", "/"],
    ["/.", "/"],
    // A name that ends with a dot, or starts with one, is a name.
    ["/base/root.", "/base/root."],
    ["/base/.root", "/base/.root"],
    ["/base/.root/", "/base/.root"],
    // Not resolved: what is before the last name is followed in any case.
    ["/base/real/../real", "/base/real/../real"],
    ["/base/real/..", "/base/real/.."],
    ["/base/./real/", "/base/./real"],
    // On a root that starts with `/`, a backslash is part of a name.
    ["/base/root\\", "/base/root\\"],
    ["C:\\work\\", "C:\\work"],
    ["C:\\work\\.", "C:\\work"],
    ["C:/work/", "C:/work"],
    ["C:\\", "C:/"],
    ["C:/", "C:/"],
    ["\\\\host\\share\\", "\\\\host\\share"],
  ])("%p is %p", (given, itself) => {
    expect(rootItself(given)).toBe(itself);
  });
});

describe("judged, the one maker of an AssetsDirectory", () => {
  const D: ComponentKind = "directory";

  test("it makes one when nothing refuses, holding the root and the text as given, frozen", () => {
    const directory = Either.getOrThrow(
      judged("/work", text("./public"), Option.some("dist"), {
        components: [D, D],
      }),
    );
    expect(AssetsDirectory.is(directory)).toBe(true);
    expect([directory.root, `${directory.relative}`]).toEqual([
      "/work",
      "./public",
    ]);
    expect(Object.isFrozen(directory)).toBe(true);
  });

  test("it makes none when a rule refuses, and answers the refusal", () => {
    expect(
      judged("/work", text("dist"), Option.some("dist"), {
        components: [D, D],
      }),
    ).toEqual(Either.left({ kind: "holds-main" }));
    expect(
      judged("/work", text("public"), Option.some("/work/dist"), {
        components: [D, D],
      }),
    ).toEqual(Either.left({ kind: "main-not-placed" }));
    expect(
      judged("/work", text("public"), Option.none(), { components: ["link"] }),
    ).toEqual(Either.left({ kind: "link", at: [] }));
  });

  test("a root that is not absolute is the caller's defect", () => {
    expect(() =>
      judged("work", text("public"), Option.none(), { components: [D, D] }),
    ).toThrow("absolute root");
  });

  test("a forgery is not one: another token, an object of the shape, a copy, a borrowed prototype", () => {
    const relative = text("public");
    expect(() =>
      Reflect.construct(AssetsDirectory, [
        Symbol("made by the storage domain"),
        "/work",
        relative,
      ]),
    ).toThrow("made by judgedDirectory");
    const genuine = Either.getOrThrow(
      judged("/work", relative, Option.none(), { components: [D, D] }),
    );
    // An object of the shape and a spread copy lack the private field: the compiler refuses both as an AssetsDirectory, so they are held here as what they are.
    const shaped = { root: "/etc", relative };
    const spread = { ...genuine, root: "/etc" };
    // These two typecheck as one, which is why the value is checked where it is spent.
    const assigned: AssetsDirectory = Object.assign({}, genuine, {
      root: "/etc",
    });
    const borrowed: AssetsDirectory = Object.create(AssetsDirectory.prototype, {
      root: { value: "/etc" },
      relative: { value: relative },
    });
    expect(
      [shaped, spread, assigned, borrowed].map((forged) =>
        AssetsDirectory.is(forged),
      ),
    ).toEqual([false, false, false, false]);
    expect(AssetsDirectory.is(genuine)).toBe(true);
  });
});
