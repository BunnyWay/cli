import { describe, expect, test } from "bun:test";
import { effectTest } from "@bunny.net/effect-kit/testing";
import { Cause, Effect, Either, Exit, Option } from "effect";
import { assetsDirectoryForTest } from "../../testing/assets-directory.ts";
import {
  MemoryAssetTree,
  memoryLocalAssets,
} from "../../testing/memory/local-assets.ts";
import { ownsName } from "../domain/asset.ts";
import {
  AssetsDirectory,
  AssetsDirectoryRefused,
  assetsDirectoryTextFrom,
  type DirectoryRefusal,
} from "../domain/assets-directory.ts";
import { AssetsUnreadable } from "../domain/local-failures.ts";
import { LocalAssets, type LocalAssetsService } from "../ports/local-assets.ts";
import { judgedDirectory } from "./judged-directory.ts";

/**
 * `judgedDirectory` on the in-memory port: a project at `/work`, with the
 * built script in `dist`, a directory of assets in `public`, and what a
 * configuration could name by mistake or on purpose.
 */

const ROOT = "/work";
/** The deployed file, by its own path. */
const MAIN = `${ROOT}/dist/index.js`;

const world = () => {
  const tree = new MemoryAssetTree();
  tree.plantFile(`${ROOT}/bunny.jsonc`, "{}");
  tree.plantFile(`${ROOT}/dist/index.js`, "export default {}");
  tree.plantFile(`${ROOT}/dist/public/app.css`, "body {}");
  tree.plantFile(`${ROOT}/public/index.html`, "<p>a page</p>");
  tree.plantFile(`${ROOT}/public/img/logo.png`, "a logo");
  tree.plantFile("/elsewhere/site/index.html", "<p>another page</p>");
  tree.plantLink(`${ROOT}/linked`, "/elsewhere/site");
  tree.plantLink(`${ROOT}/public/out`, "/elsewhere");
  tree.plantOther(`${ROOT}/pipe`);
  // The deployed file under other names: a link at its name, a directory link on the way, a link to the project.
  tree.plantLink(`${ROOT}/entry.js`, "dist/index.js");
  tree.plantLink(`${ROOT}/alias`, `${ROOT}/dist`);
  tree.plantLink("/checkout", ROOT);
  tree.plantFile("/elsewhere/out.js", "export default {}");
  tree.plantLink(`${ROOT}/public/.entry.js`, "/elsewhere/out.js");
  const assets = memoryLocalAssets(tree);
  /** Counts what is asked of the port, to say that judging reads names only. */
  const asked = { inspect: 0, walk: 0, read: 0, realPlace: 0 };
  const counted: LocalAssetsService = {
    inspect: (root, relative) => {
      asked.inspect += 1;
      return assets.inspect(root, relative);
    },
    walk: (directory, owns) => {
      asked.walk += 1;
      return assets.walk(directory, owns);
    },
    read: (directory, asset) => {
      asked.read += 1;
      return assets.read(directory, asset);
    },
    realPlace: (root, file) => {
      asked.realPlace += 1;
      return assets.realPlace(root, file);
    },
  };
  const judged = (
    text: string,
    deployed: Option.Option<string> = Option.some(MAIN),
    root: string = ROOT,
  ) =>
    Effect.provideService(
      judgedDirectory(
        root,
        Either.getOrThrow(assetsDirectoryTextFrom(text)),
        deployed,
      ),
      LocalAssets,
      counted,
    );
  return { tree, assets, asked, judged };
};

describe("judgedDirectory: what it accepts", () => {
  effectTest(
    "a directory beside main's: the value holds the root and the text as it was given, and is frozen",
    () =>
      Effect.gen(function* () {
        const w = world();
        const directory = yield* w.judged("./public");
        expect(AssetsDirectory.is(directory)).toBe(true);
        expect([directory.root, `${directory.relative}`]).toEqual([
          ROOT,
          "./public",
        ]);
        expect(Object.isFrozen(directory)).toBe(true);
        expect(() => Object.assign(directory, { root: "/etc" })).toThrow();
        expect(() => Object.assign(directory, { relative: ".." })).toThrow();
        // Names were read, and nothing else: no file was walked or opened.
        expect(w.asked).toEqual({ inspect: 1, walk: 0, read: 0, realPlace: 1 });
      }),
  );

  effectTest("the directory it made is the one that is walked", () =>
    Effect.gen(function* () {
      const w = world();
      const directory = yield* w.judged("public/img/");
      expect(
        (yield* w.assets.walk(directory, ownsName)).map(
          (asset) => `${asset.path}`,
        ),
      ).toEqual(["logo.png"]);
    }),
  );

  effectTest(
    "a directory below main's is accepted, and so is any directory when the deployed file is outside the root",
    () =>
      Effect.gen(function* () {
        const w = world();
        expect(AssetsDirectory.is(yield* w.judged("dist/public"))).toBe(true);
        expect(AssetsDirectory.is(yield* w.judged("dist", Option.none()))).toBe(
          true,
        );
      }),
  );
});

describe("judgedDirectory: what it refuses", () => {
  const rows: ReadonlyArray<
    readonly [
      what: string,
      text: string,
      main: Option.Option<string>,
      reason: DirectoryRefusal,
    ]
  > = [
    ["main's own directory", "dist", Option.some(MAIN), { kind: "holds-main" }],
    [
      "main's own directory, under another case",
      "DIST",
      Option.some(MAIN),
      { kind: "holds-main" },
    ],
    [
      "a directory that holds main's",
      "dist",
      Option.some(`${ROOT}/dist/public/app.css`),
      { kind: "holds-main" },
    ],
    [
      "main typed as a link to the file: by its text it is in the root",
      "dist",
      Option.some(`${ROOT}/entry.js`),
      { kind: "holds-main" },
    ],
    [
      "main typed through a directory link: by its text it is in another directory",
      "dist",
      Option.some(`${ROOT}/alias/index.js`),
      { kind: "holds-main" },
    ],
    [
      "main typed through a link to the project: by its text it is outside the root",
      "dist",
      Option.some("/checkout/dist/index.js"),
      { kind: "holds-main" },
    ],
    [
      "main typed through a link to the project and a link at its name",
      "dist",
      Option.some("/checkout/entry.js"),
      { kind: "holds-main" },
    ],
    [
      "main reached through a parent segment",
      "dist",
      Option.some(`${ROOT}/public/../dist/index.js`),
      { kind: "holds-main" },
    ],
    [
      "a directory that is not there",
      "build",
      Option.some(MAIN),
      { kind: "absent", at: ["build"] },
    ],
    [
      "a file",
      "bunny.jsonc",
      Option.some(MAIN),
      { kind: "not-a-directory", at: ["bunny.jsonc"] },
    ],
    [
      "a name below a file",
      "bunny.jsonc/public",
      Option.some(MAIN),
      { kind: "not-a-directory", at: ["bunny.jsonc"] },
    ],
    [
      "something that is no file either",
      "pipe",
      Option.some(MAIN),
      { kind: "not-a-directory", at: ["pipe"] },
    ],
    [
      "a symbolic link to a directory",
      "linked",
      Option.some(MAIN),
      { kind: "link", at: ["linked"] },
    ],
    [
      "a directory reached through a symbolic link",
      "public/out/site",
      Option.some(MAIN),
      { kind: "link", at: ["public", "out"] },
    ],
  ];

  for (const [what, text, main, reason] of rows) {
    effectTest(`${what}: ${reason.kind}`, () =>
      Effect.gen(function* () {
        const w = world();
        expect(yield* Effect.flip(w.judged(text, main))).toEqual(
          new AssetsDirectoryRefused({ reason }),
        );
        expect([w.asked.walk, w.asked.read]).toEqual([0, 0]);
      }),
    );
  }

  effectTest(
    "the control: a deployed file that is elsewhere than the assets directory, whatever its text says",
    () =>
      Effect.gen(function* () {
        const w = world();
        for (const file of [
          MAIN,
          `${ROOT}/entry.js`,
          "/checkout/alias/index.js",
          // Outside the root.
          "/elsewhere/out.js",
          // In the assets directory by its text, and really outside the root.
          `${ROOT}/public/.entry.js`,
        ]) {
          expect([
            file,
            AssetsDirectory.is(yield* w.judged("public", Option.some(file))),
          ]).toEqual([file, true]);
        }
      }),
  );

  effectTest(
    "a deployed file that is not there, or is a link to nothing, is the port's failure; under a root that is no directory the file is not placed at all",
    () =>
      Effect.gen(function* () {
        const w = world();
        w.tree.plantLink(`${ROOT}/dangling.js`, `${ROOT}/absent.js`);
        for (const file of [`${ROOT}/absent.js`, `${ROOT}/dangling.js`]) {
          expect(
            yield* Effect.flip(w.judged("public", Option.some(file))),
          ).toEqual(
            new AssetsUnreadable({ path: Option.none(), code: "ENOENT" }),
          );
        }
        const before = w.asked.realPlace;
        expect(
          yield* Effect.flip(
            w.judged("public", Option.some(`${ROOT}/absent.js`), "/nowhere"),
          ),
        ).toEqual(
          new AssetsDirectoryRefused({ reason: { kind: "absent", at: [] } }),
        );
        expect(w.asked.realPlace).toBe(before);
      }),
  );

  effectTest(
    "a root that is a symbolic link is refused at the root, though the path below it is a directory",
    () =>
      Effect.gen(function* () {
        const w = world();
        expect(
          yield* Effect.flip(
            w.judged("public", Option.some(MAIN), "/checkout"),
          ),
        ).toEqual(
          new AssetsDirectoryRefused({ reason: { kind: "link", at: [] } }),
        );
        // The control: the same path under the root's own name.
        expect(AssetsDirectory.is(yield* w.judged("public"))).toBe(true);
      }),
  );

  for (const spelling of [
    "/checkout",
    "/checkout/",
    "/checkout/.",
    "/checkout/./",
  ]) {
    effectTest(
      `a root that is a symbolic link is refused however it is spelled (${spelling})`,
      () =>
        Effect.gen(function* () {
          const w = world();
          expect(
            yield* Effect.flip(w.judged("public", Option.some(MAIN), spelling)),
          ).toEqual(
            new AssetsDirectoryRefused({ reason: { kind: "link", at: [] } }),
          );
        }),
    );
  }

  effectTest(
    "a root that is a directory is accepted with a separator or a dot at its end, and the value holds it as given",
    () =>
      Effect.gen(function* () {
        const w = world();
        for (const spelling of [`${ROOT}/`, `${ROOT}/.`]) {
          const directory = yield* w.judged(
            "public/img",
            Option.some(MAIN),
            spelling,
          );
          expect(directory.root).toBe(spelling);
          expect(
            (yield* w.assets.walk(directory, ownsName)).map(
              (asset) => `${asset.path}`,
            ),
          ).toEqual(["logo.png"]);
        }
      }),
  );

  effectTest(
    "a component that cannot be looked at is the port's failure, as it gave it",
    () =>
      Effect.gen(function* () {
        const unreadable = new AssetsUnreadable({
          path: Option.none(),
          code: "EACCES",
        });
        const failing: LocalAssetsService = {
          ...memoryLocalAssets(new MemoryAssetTree()),
          inspect: () => Effect.fail(unreadable),
        };
        expect(
          yield* Effect.flip(
            Effect.provideService(
              judgedDirectory(
                ROOT,
                Either.getOrThrow(assetsDirectoryTextFrom("public")),
                Option.none(),
              ),
              LocalAssets,
              failing,
            ),
          ),
        ).toEqual(unreadable);
      }),
  );

  for (const root of ["", ".", "work", "./work", "../work"]) {
    effectTest(
      `a root that is not absolute (${JSON.stringify(root)}) is a defect, before anything is looked at`,
      () =>
        Effect.gen(function* () {
          const w = world();
          const exit = yield* Effect.exit(
            w.judged("public", Option.some(MAIN), root),
          );
          expect(Exit.isFailure(exit) && Cause.isDie(exit.cause)).toBe(true);
          expect(w.asked.inspect).toBe(0);
        }),
    );
  }
});

describe("judgedDirectory: a deployed file that is not an absolute path", () => {
  for (const file of ["dist", "dist/index.js", "./dist/index.js", ""]) {
    effectTest(
      `${JSON.stringify(file)} is a defect, before anything is looked at: a directory's name where a file's path is asked would be read against wherever the process is`,
      () =>
        Effect.gen(function* () {
          const w = world();
          const exit = yield* Effect.exit(
            w.judged("public", Option.some(file)),
          );
          expect(Exit.isFailure(exit) && Cause.isDie(exit.cause)).toBe(true);
          expect([w.asked.inspect, w.asked.realPlace]).toEqual([0, 0]);
        }),
    );
  }
});

describe("an AssetsDirectory is what judgedDirectory made", () => {
  test("it cannot be made with another token, and an object of its shape is not one", () => {
    const text = Either.getOrThrow(assetsDirectoryTextFrom("public"));
    expect(() =>
      Reflect.construct(AssetsDirectory, [
        Symbol("AssetsDirectory"),
        ROOT,
        text,
      ]),
    ).toThrow("made by judgedDirectory");
    // The domain's token is another symbol of the same description: knowing the description makes none.
    expect(() =>
      Reflect.construct(AssetsDirectory, [
        Symbol("made by the storage domain"),
        ROOT,
        text,
      ]),
    ).toThrow("made by judgedDirectory");
    expect(AssetsDirectory.is({ root: ROOT, relative: text })).toBe(false);
    const genuine = assetsDirectoryForTest(ROOT, "public");
    expect(AssetsDirectory.is(genuine)).toBe(true);
    expect(AssetsDirectory.is(Object.assign({}, genuine))).toBe(false);
  });

  test("the helper of the tests makes one through judgedDirectory, and so refuses what the grammar and the root rule refuse", () => {
    expect(() => assetsDirectoryForTest(ROOT, "../public")).toThrow();
    expect(() => assetsDirectoryForTest(ROOT, ".")).toThrow();
    expect(() => assetsDirectoryForTest("work", "public")).toThrow();
  });
});
