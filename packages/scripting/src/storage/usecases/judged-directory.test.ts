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
  const assets = memoryLocalAssets(tree);
  /** Counts what is asked of the port, to say that judging reads names only. */
  const asked = { inspect: 0, walk: 0, read: 0 };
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
  };
  const judged = (
    text: string,
    mainDirectory: Option.Option<string> = Option.some("dist"),
    root: string = ROOT,
  ) =>
    Effect.provideService(
      judgedDirectory(
        root,
        Either.getOrThrow(assetsDirectoryTextFrom(text)),
        mainDirectory,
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
        expect(w.asked).toEqual({ inspect: 1, walk: 0, read: 0 });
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
    [
      "main's own directory",
      "dist",
      Option.some("dist"),
      { kind: "holds-main" },
    ],
    [
      "main's own directory, under another case",
      "DIST",
      Option.some("dist"),
      { kind: "holds-main" },
    ],
    [
      "a directory that holds main's",
      "dist",
      Option.some("dist/server/out"),
      { kind: "holds-main" },
    ],
    [
      "a main directory given as an absolute path, which holds the assets directory's own",
      "dist",
      Option.some(`${ROOT}/dist`),
      { kind: "main-not-placed" },
    ],
    [
      "a main directory reached through a parent segment",
      "dist",
      Option.some("x/../dist"),
      { kind: "main-not-placed" },
    ],
    [
      "a main directory with a leading dot segment",
      "dist",
      Option.some("./dist"),
      { kind: "main-not-placed" },
    ],
    [
      "a main directory with a trailing slash",
      "dist",
      Option.some("dist/"),
      { kind: "main-not-placed" },
    ],
    [
      "a main directory that is not placed, beside an assets directory that does not hold it",
      "public",
      Option.some(`${ROOT}/dist`),
      { kind: "main-not-placed" },
    ],
    [
      "a directory that is not there",
      "build",
      Option.some("dist"),
      { kind: "absent", at: ["build"] },
    ],
    [
      "a file",
      "bunny.jsonc",
      Option.some("dist"),
      { kind: "not-a-directory", at: ["bunny.jsonc"] },
    ],
    [
      "a name below a file",
      "bunny.jsonc/public",
      Option.some("dist"),
      { kind: "not-a-directory", at: ["bunny.jsonc"] },
    ],
    [
      "something that is no file either",
      "pipe",
      Option.some("dist"),
      { kind: "not-a-directory", at: ["pipe"] },
    ],
    [
      "a symbolic link to a directory",
      "linked",
      Option.some("dist"),
      { kind: "link", at: ["linked"] },
    ],
    [
      "a directory reached through a symbolic link",
      "public/out/site",
      Option.some("dist"),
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
    "a root that is a symbolic link is refused at the root, though the path below it is a directory",
    () =>
      Effect.gen(function* () {
        const w = world();
        w.tree.plantLink("/checkout", ROOT);
        expect(
          yield* Effect.flip(
            w.judged("public", Option.some("dist"), "/checkout"),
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
          w.tree.plantLink("/checkout", ROOT);
          expect(
            yield* Effect.flip(
              w.judged("public", Option.some("dist"), spelling),
            ),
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
            Option.some("dist"),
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
            w.judged("public", Option.some("dist"), root),
          );
          expect(Exit.isFailure(exit) && Cause.isDie(exit.cause)).toBe(true);
          expect(w.asked.inspect).toBe(0);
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
