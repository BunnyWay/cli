import { expect } from "bun:test";
import { createHash } from "node:crypto";
import {
  type ContractCase,
  defineContract,
} from "@bunny.net/effect-kit/testing";
import { Chunk, Effect, Either, Option, type Scope, Stream } from "effect";
import { type LocalAsset, ownsName } from "../domain/asset.ts";
import {
  type AssetPath,
  assetPathFrom,
  shownName,
} from "../domain/asset-path.ts";
import {
  type AssetsDirectory,
  AssetsDirectoryRefused,
  assetsDirectoryTextFrom,
  type ComponentKind,
} from "../domain/assets-directory.ts";
import {
  AssetChanged,
  AssetLinkRefused,
  AssetNameRefused,
  AssetNotAFile,
  AssetsTooMany,
  AssetsUnreadable,
  LOCAL_FILES_LIMIT,
} from "../domain/local-failures.ts";
import { sha256From } from "../domain/sha256.ts";
import { judgedDirectory } from "../usecases/judged-directory.ts";
import { LocalAssets, type LocalAssetsService } from "./local-assets.ts";

/** The name of the assets directory under a subject's root. */
export const ASSETS = "assets";

/** What a `LocalAssets` contract case is handed. */
export interface LocalAssetsSubject {
  readonly assets: LocalAssetsService;
  /** A project's root: an absolute path of a directory that exists, and is no link. */
  readonly root: string;
  /** The directory `ASSETS` under the root: it exists, holds nothing, and was judged by `judgedDirectory` over `assets`. */
  readonly directory: AssetsDirectory;
  /** A directory that exists, is not under `root`, and holds a file `secret.txt`. */
  readonly outside: string;
  readonly join: (...segments: ReadonlyArray<string>) => string;
  /** Puts a file at an absolute path, with the directories on the way. */
  readonly plantFile: (path: string, content: string) => Effect.Effect<void>;
  readonly plantDirectory: (path: string) => Effect.Effect<void>;
  /** Makes `path` a symbolic link to `target`, whether or not anything is there. */
  readonly plantLink: (path: string, target: string) => Effect.Effect<void>;
  /** Puts at `path` something that is neither a file, a directory nor a link, for as long as the case runs. */
  readonly plantOther: (
    path: string,
  ) => Effect.Effect<void, never, Scope.Scope>;
  /** Removes what is at `path`, itself and whatever is under it. */
  readonly remove: (path: string) => Effect.Effect<void>;
  /** Whether the subject's file system holds one entry for a name in two cases. The tree in memory keeps cases apart; a disk says which it is. */
  readonly foldsCase: boolean;
  /** Takes every permission off the file at `path`; none where a read cannot be refused (the tests run as root). */
  readonly forbid: Option.Option<(path: string) => Effect.Effect<void>>;
}

const path = (text: string): AssetPath =>
  Either.getOrThrow(assetPathFrom(text));

const assetOf = (text: string, content: string): LocalAsset => {
  const bytes = new TextEncoder().encode(content);
  return {
    path: path(text),
    length: bytes.length,
    sha256: Option.getOrThrow(
      sha256From(createHash("sha256").update(bytes).digest("hex")),
    ),
  };
};

const point = (code: number) => String.fromCodePoint(code);

/** The files of the directory, under the sync's own rule. */
const walked = (s: LocalAssetsSubject) => s.assets.walk(s.directory, ownsName);

const textOf = (s: LocalAssetsSubject, asset: LocalAsset) =>
  Effect.map(Stream.runCollect(s.assets.read(s.directory, asset)), (chunks) =>
    new TextDecoder().decode(
      Uint8Array.from(
        Chunk.toReadonlyArray(chunks).flatMap((chunk) => [...chunk]),
      ),
    ),
  );

const inside = (s: LocalAssetsSubject, ...segments: ReadonlyArray<string>) =>
  s.join(s.root, ASSETS, ...segments);

/** The directory a text names under a root, judged over the subject's own port: the one way a directory is made. */
export const judgedOver = (
  assets: LocalAssetsService,
  root: string,
  text: string,
) =>
  Effect.provideService(
    judgedDirectory(
      root,
      Either.getOrThrow(assetsDirectoryTextFrom(text)),
      Option.none(),
    ),
    LocalAssets,
    assets,
  );

/** What `inspect` finds on the way to a text under a root. */
const found = (s: LocalAssetsSubject, root: string, text: string) =>
  Effect.map(
    s.assets.inspect(root, Either.getOrThrow(assetsDirectoryTextFrom(text))),
    (facts): ReadonlyArray<ComponentKind> => facts.components,
  );

export const localAssetsContract = defineContract<LocalAssetsSubject>(
  "LocalAssets",
  {
    "walk returns the regular files, nested, each with its length and checksum, in order of path by code unit":
      (s) =>
        Effect.gen(function* () {
          // Planted in an order that is no order, with names a locale would sort another way.
          const planted = [
            // No two names here differ by case alone: a default macOS volume holds one file for both.
            ["c.txt", "sea"],
            ["a/z.txt", "zed"],
            ["B.txt", "capital"],
            ["a/b/c/deep.txt", "deep"],
            ["a.txt", ""],
            [`${point(0xe9)}.txt`, "accent"],
            ["a/b.txt", "ab"],
            ["a b/c d.txt", "spaces"],
          ] as const;
          for (const [text, content] of planted) {
            yield* s.plantFile(inside(s, ...text.split("/")), content);
          }
          yield* s.plantDirectory(inside(s, "empty", "also-empty"));
          expect(yield* walked(s)).toEqual(
            [
              "B.txt",
              "a b/c d.txt",
              "a.txt",
              "a/b.txt",
              "a/b/c/deep.txt",
              "a/z.txt",
              "c.txt",
              `${point(0xe9)}.txt`,
            ].map((text) =>
              assetOf(
                text,
                planted.find(([planted]) => planted === text)?.[1] ?? "",
              ),
            ),
          );
        }),

    "a directory that holds nothing walks as nothing": (s) =>
      Effect.gen(function* () {
        expect(yield* walked(s)).toEqual([]);
      }),

    "what owns refuses is neither entered nor read, whatever it is; outside it the same things fail the walk":
      (s) =>
        Effect.gen(function* () {
          yield* s.plantFile(inside(s, "kept.txt"), "kept");
          // Each of these fails a walk that looks at it.
          yield* s.plantLink(
            inside(s, "skipped", "link"),
            s.join(s.outside, "secret.txt"),
          );
          yield* s.plantFile(inside(s, "skipped", `bad\\name`), "bad");
          yield* s.plantOther(inside(s, "skipped", "pipe"));
          yield* s.plantOther(inside(s, "skipped-other"));
          yield* s.plantLink(inside(s, "skipped-link"), s.outside);
          const owns = (name: string) => !name.startsWith("skipped");
          expect(yield* s.assets.walk(s.directory, owns)).toEqual([
            assetOf("kept.txt", "kept"),
          ]);
          // The control: owned, each one fails the walk.
          const failure = yield* Effect.flip(
            s.assets.walk(s.directory, () => true),
          );
          expect([
            "AssetLinkRefused",
            "AssetNameRefused",
            "AssetNotAFile",
          ]).toContain(failure._tag);
          for (const only of ["skipped", "skipped-other", "skipped-link"]) {
            expect(
              (yield* Effect.flip(
                s.assets.walk(
                  s.directory,
                  (name) => !name.startsWith("skipped") || name === only,
                ),
              ))._tag,
            ).not.toBe("AssetsUnreadable");
          }
        }),

    "a file owns refuses is not hashed: one that cannot be read does not fail the walk, and owned it does":
      (s) =>
        Option.match(s.forbid, {
          // Where no read can be refused there is nothing to tell the two apart by.
          onNone: () => Effect.void,
          onSome: (forbid) =>
            Effect.gen(function* () {
              yield* s.plantFile(inside(s, "kept.txt"), "kept");
              yield* s.plantFile(inside(s, "a", ".env"), "SECRET=1");
              yield* forbid(inside(s, "a", ".env"));
              expect(yield* walked(s)).toEqual([assetOf("kept.txt", "kept")]);
              expect(
                yield* Effect.flip(s.assets.walk(s.directory, () => true)),
              ).toEqual(
                new AssetsUnreadable({
                  path: Option.some(path("a/.env")),
                  code: "EACCES",
                }),
              );
            }),
        }),

    "what the sync does not own is not walked: a dot file, a dot directory, a dot-named link and a dot name that is no segment":
      (s) =>
        Effect.gen(function* () {
          yield* s.plantFile(inside(s, ".env"), "SECRET=1");
          yield* s.plantFile(inside(s, "a", ".env"), "SECRET=2");
          yield* s.plantFile(inside(s, ".git", "config"), "[core]");
          yield* s.plantLink(inside(s, ".link"), s.outside);
          yield* s.plantLink(
            inside(s, "a", ".secret"),
            s.join(s.outside, "secret.txt"),
          );
          yield* s.plantFile(inside(s, `.bad\\name`), "bad");
          yield* s.plantOther(inside(s, ".pipe"));
          yield* s.plantFile(
            inside(s, ".well-known", "security.txt"),
            "contact",
          );
          yield* s.plantFile(inside(s, "a", "kept.txt"), "kept");
          expect(yield* walked(s)).toEqual([
            assetOf(".well-known/security.txt", "contact"),
            assetOf("a/kept.txt", "kept"),
          ]);
        }),

    "a symbolic link fails the walk and is named, whatever it is and wherever it leads":
      (s) =>
        Effect.gen(function* () {
          yield* s.plantFile(inside(s, "real.txt"), "real");
          yield* s.plantFile(inside(s, "sub", "real.txt"), "real");
          const cases: ReadonlyArray<
            readonly [what: string, at: string, target: string]
          > = [
            ["a file, inside", "notes.txt", inside(s, "real.txt")],
            ["a file, by a relative path", "sub/up.txt", "../real.txt"],
            ["a file, outside", "leak.txt", s.join(s.outside, "secret.txt")],
            ["a directory, inside", "again", inside(s, "sub")],
            ["a directory, outside", "sub/out", s.outside],
            ["a cycle", "sub/loop", inside(s)],
            ["itself", "sub/self", "self"],
            ["nothing", "dangling", inside(s, "absent")],
          ];
          for (const [what, at, target] of cases) {
            const link = inside(s, ...at.split("/"));
            yield* s.plantLink(link, target);
            expect([what, yield* Effect.flip(walked(s))]).toEqual([
              what,
              new AssetLinkRefused({ path: Option.some(path(at)) }),
            ]);
            yield* s.remove(link);
          }
          // Without any of them the directory walks.
          expect(yield* walked(s)).toHaveLength(2);
        }),

    "the directory's own name swapped for a symbolic link since it was judged fails the walk, though it leads to a directory":
      (s) =>
        Effect.gen(function* () {
          yield* s.plantFile(inside(s, "real.txt"), "real");
          // The control: by a text with a separator after it, and with a `.` before, the directory walks.
          for (const text of [`${ASSETS}/`, `./${ASSETS}`]) {
            expect(
              yield* s.assets.walk(
                yield* judgedOver(s.assets, s.root, text),
                ownsName,
              ),
            ).toEqual([assetOf("real.txt", "real")]);
          }
          const moved = s.join(s.outside, "moved");
          yield* s.plantFile(s.join(moved, "real.txt"), "real");
          yield* s.remove(inside(s));
          yield* s.plantLink(inside(s), moved);
          for (const text of [ASSETS, `${ASSETS}/`]) {
            // Judged again, the link is refused; the directory judged before the swap is what the walk is handed.
            expect(
              (yield* Effect.flip(judgedOver(s.assets, s.root, text)))._tag,
            ).toBe("AssetsDirectoryRefused");
          }
          expect(yield* Effect.flip(walked(s))).toEqual(
            new AssetLinkRefused({ path: Option.none() }),
          );
        }),

    "something that is neither a file, a directory nor a link fails the walk and is named":
      (s) =>
        Effect.gen(function* () {
          yield* s.plantFile(inside(s, "a", "real.txt"), "real");
          yield* s.plantOther(inside(s, "a", "other"));
          expect(yield* Effect.flip(walked(s))).toEqual(
            new AssetNotAFile({ path: path("a/other") }),
          );
        }),

    "a directory that is gone since it was judged, or is a file by then, cannot be read: the system's code, and no path":
      (s) =>
        Effect.gen(function* () {
          yield* s.remove(inside(s));
          expect(yield* Effect.flip(walked(s))).toEqual(
            new AssetsUnreadable({ path: Option.none(), code: "ENOENT" }),
          );
          yield* s.plantFile(inside(s), "a file");
          expect(yield* Effect.flip(walked(s))).toEqual(
            new AssetsUnreadable({ path: Option.none(), code: "ENOTDIR" }),
          );
        }),

    "a walk joins the root and the names of the relative path: a directory two names down is walked from there":
      (s) =>
        Effect.gen(function* () {
          yield* s.plantFile(inside(s, "deep", "site", "index.html"), "page");
          yield* s.plantFile(inside(s, "beside.txt"), "beside");
          const deep = yield* judgedOver(
            s.assets,
            s.root,
            `./${ASSETS}//deep/./site/`,
          );
          const [asset] = yield* s.assets.walk(deep, ownsName);
          expect(asset).toEqual(assetOf("index.html", "page"));
          if (asset === undefined) return;
          expect(yield* textOf({ ...s, directory: deep }, asset)).toBe("page");
        }),

    "inspect answers the root, then each name of the path, each a directory": (
      s,
    ) =>
      Effect.gen(function* () {
        yield* s.plantDirectory(inside(s, "a", "b"));
        expect(yield* found(s, s.root, ASSETS)).toEqual([
          "directory",
          "directory",
        ]);
        expect(yield* found(s, s.root, `${ASSETS}/a/b`)).toEqual([
          "directory",
          "directory",
          "directory",
          "directory",
        ]);
        // The empty segments and the `.` ones name nothing.
        expect(yield* found(s, s.root, `./${ASSETS}//a/./b/`)).toEqual([
          "directory",
          "directory",
          "directory",
          "directory",
        ]);
      }),

    "inspect ends at the first component that is not there, and at one that is not a directory":
      (s) =>
        Effect.gen(function* () {
          yield* s.plantFile(inside(s, "file.txt"), "a file");
          yield* s.plantOther(inside(s, "other"));
          expect(yield* found(s, s.root, `${ASSETS}/absent`)).toEqual([
            "directory",
            "directory",
            "absent",
          ]);
          expect(yield* found(s, s.root, `${ASSETS}/absent/below`)).toEqual([
            "directory",
            "directory",
            "absent",
          ]);
          expect(yield* found(s, s.root, `${ASSETS}/file.txt`)).toEqual([
            "directory",
            "directory",
            "other",
          ]);
          expect(yield* found(s, s.root, `${ASSETS}/file.txt/below`)).toEqual([
            "directory",
            "directory",
            "other",
          ]);
          expect(yield* found(s, s.root, `${ASSETS}/other`)).toEqual([
            "directory",
            "directory",
            "other",
          ]);
          // A root that is not there.
          expect(yield* found(s, s.join(s.outside, "absent"), ASSETS)).toEqual([
            "absent",
          ]);
          // A root that is a file.
          expect(
            yield* found(s, s.join(s.outside, "secret.txt"), ASSETS),
          ).toEqual(["other"]);
          // A root below a file: nothing is there.
          expect(
            yield* found(s, s.join(s.outside, "secret.txt", "below"), ASSETS),
          ).toEqual(["absent"]);
        }),

    "inspect ends at a symbolic link, wherever it leads, and looks at nothing below it":
      (s) =>
        Effect.gen(function* () {
          yield* s.plantDirectory(s.join(s.outside, "site", "public"));
          const cases: ReadonlyArray<readonly [what: string, target: string]> =
            [
              ["a directory outside", s.join(s.outside, "site")],
              ["a directory inside", inside(s)],
              ["a file", s.join(s.outside, "secret.txt")],
              ["nothing", s.join(s.outside, "absent")],
            ];
          for (const [what, target] of cases) {
            const link = inside(s, "link");
            yield* s.plantLink(link, target);
            for (const text of [`${ASSETS}/link`, `${ASSETS}/link/public`]) {
              expect([what, text, yield* found(s, s.root, text)]).toEqual([
                what,
                text,
                ["directory", "directory", "link"],
              ]);
            }
            yield* s.remove(link);
          }
          // The root's own name: a link to a directory that holds the path whole.
          const linked = s.join(s.outside, "root-link");
          yield* s.plantLink(linked, s.root);
          // However the root is spelled: with a separator or a `.` after it the system would follow the link.
          for (const ending of ["", "/", "/."]) {
            expect([
              ending,
              yield* found(s, `${linked}${ending}`, ASSETS),
            ]).toEqual([ending, ["link"]]);
          }
          // The control: by its own name the same root is a directory.
          expect(yield* found(s, s.root, ASSETS)).toEqual([
            "directory",
            "directory",
          ]);
        }),

    "inspect answers where the directory really is when every component is a directory, and nothing of it otherwise":
      (s) =>
        Effect.gen(function* () {
          yield* s.plantDirectory(inside(s, "a", "b"));
          yield* s.plantFile(inside(s, "file.txt"), "a file");
          yield* s.plantLink(inside(s, "link"), inside(s, "a"));
          const real = (root: string, text: string) =>
            Effect.map(
              s.assets.inspect(
                root,
                Either.getOrThrow(assetsDirectoryTextFrom(text)),
              ),
              (facts) => facts.real,
            );
          expect(yield* real(s.root, ASSETS)).toEqual(Option.some([ASSETS]));
          expect(yield* real(s.root, `./${ASSETS}//a/./b/`)).toEqual(
            Option.some([ASSETS, "a", "b"]),
          );
          // A root with a separator or a `.` at its end is the same root.
          expect(yield* real(`${s.root}/.`, `${ASSETS}/a`)).toEqual(
            Option.some([ASSETS, "a"]),
          );
          for (const text of [
            `${ASSETS}/absent`,
            `${ASSETS}/file.txt`,
            `${ASSETS}/link`,
            `${ASSETS}/link/b`,
          ]) {
            expect([text, yield* real(s.root, text)]).toEqual([
              text,
              Option.none(),
            ]);
          }
          // A root that is a link: nothing is followed to learn a place.
          const linked = s.join(s.outside, "root-link");
          yield* s.plantLink(linked, s.root);
          expect(yield* real(linked, ASSETS)).toEqual(Option.none());
        }),

    "realPlace places a file where it really is: by its own path, through a link at its name, through a directory link, through a link to the root, and none outside the root":
      (s) =>
        Effect.gen(function* () {
          yield* s.plantFile(inside(s, "sub", "main.js"), "the script");
          yield* s.plantFile(s.join(s.root, "beside.js"), "beside");
          // Relative to the directory the link is in, and absolute.
          yield* s.plantLink(
            s.join(s.root, "entry.js"),
            `${ASSETS}/sub/main.js`,
          );
          yield* s.plantLink(s.join(s.root, "alias"), inside(s, "sub"));
          yield* s.plantLink(s.join(s.outside, "root-link"), s.root);
          yield* s.plantLink(
            inside(s, "leak.js"),
            s.join(s.outside, "secret.txt"),
          );
          yield* s.plantLink(inside(s, "away"), s.outside);
          const within = Option.some([ASSETS, "sub", "main.js"]);
          const rows: ReadonlyArray<
            readonly [
              what: string,
              root: string,
              file: string,
              place: Option.Option<ReadonlyArray<string>>,
            ]
          > = [
            ["its own path", s.root, inside(s, "sub", "main.js"), within],
            ["a link at its name", s.root, s.join(s.root, "entry.js"), within],
            [
              "a directory link on the way",
              s.root,
              s.join(s.root, "alias", "main.js"),
              within,
            ],
            [
              "a link to the root on the way",
              s.root,
              s.join(s.outside, "root-link", ASSETS, "sub", "main.js"),
              within,
            ],
            [
              "a link to the root, then a link at its name",
              s.root,
              s.join(s.outside, "root-link", "entry.js"),
              within,
            ],
            [
              "the root itself given through a link",
              s.join(s.outside, "root-link"),
              s.join(s.root, "entry.js"),
              within,
            ],
            [
              "a file directly in the root",
              s.root,
              s.join(s.root, "beside.js"),
              Option.some(["beside.js"]),
            ],
            ["the root itself", s.root, s.root, Option.some([])],
            [
              "a file outside",
              s.root,
              s.join(s.outside, "secret.txt"),
              Option.none(),
            ],
            [
              "a link inside that leads outside",
              s.root,
              inside(s, "leak.js"),
              Option.none(),
            ],
            [
              "a directory link inside that leads outside",
              s.root,
              inside(s, "away", "secret.txt"),
              Option.none(),
            ],
            [
              "a root that is below the file's directory",
              inside(s, "sub"),
              s.join(s.root, "beside.js"),
              Option.none(),
            ],
          ];
          for (const [what, root, file, place] of rows) {
            expect([what, yield* s.assets.realPlace(root, file)]).toEqual([
              what,
              place,
            ]);
          }
        }),

    "realPlace of nothing, of a link to nothing, of a link to itself and under a root that is not there is AssetsUnreadable, with the system's code and no path":
      (s) =>
        Effect.gen(function* () {
          yield* s.plantFile(s.join(s.root, "beside.js"), "beside");
          yield* s.plantLink(
            s.join(s.root, "dangling.js"),
            s.join(s.root, "absent.js"),
          );
          yield* s.plantLink(s.join(s.root, "self.js"), "self.js");
          const failed = (root: string, file: string) =>
            Effect.flip(s.assets.realPlace(root, file));
          const unreadable = (code: string) =>
            new AssetsUnreadable({ path: Option.none(), code });
          expect(yield* failed(s.root, s.join(s.root, "absent.js"))).toEqual(
            unreadable("ENOENT"),
          );
          expect(yield* failed(s.root, s.join(s.root, "dangling.js"))).toEqual(
            unreadable("ENOENT"),
          );
          expect(yield* failed(s.root, s.join(s.root, "self.js"))).toEqual(
            unreadable("ELOOP"),
          );
          expect(
            yield* failed(
              s.join(s.outside, "absent"),
              s.join(s.root, "beside.js"),
            ),
          ).toEqual(unreadable("ENOENT"));
          // A name below a file.
          expect(
            yield* failed(s.root, s.join(s.root, "beside.js", "below.js")),
          ).toEqual(unreadable("ENOTDIR"));
        }),

    "realPlace of a path typed in another case: the names the file system holds where it folds case, and nothing there where it keeps cases apart":
      (s) =>
        Effect.gen(function* () {
          yield* s.plantFile(inside(s, "Sub", "Main.js"), "the script");
          const typed = inside(s, "sub", "MAIN.JS");
          // The control: under the names it has.
          expect(
            yield* s.assets.realPlace(s.root, inside(s, "Sub", "Main.js")),
          ).toEqual(Option.some([ASSETS, "Sub", "Main.js"]));
          if (s.foldsCase) {
            expect(yield* s.assets.realPlace(s.root, typed)).toEqual(
              Option.some([ASSETS, "Sub", "Main.js"]),
            );
            // The root in another case too: the place is the same.
            expect(
              yield* s.assets.realPlace(
                s.join(s.root, ASSETS.toUpperCase(), ".."),
                typed,
              ),
            ).toEqual(Option.some([ASSETS, "Sub", "Main.js"]));
            return;
          }
          // Another name, with nothing at it. What a folding file system does is held where there is one: the tree in memory does not model it.
          expect(yield* Effect.flip(s.assets.realPlace(s.root, typed))).toEqual(
            new AssetsUnreadable({ path: Option.none(), code: "ENOENT" }),
          );
        }),

    "judgedDirectory over the port holds the deployed file where it really is: a link to a file inside the assets directory is refused, and one that leads out of it is not":
      (s) =>
        Effect.gen(function* () {
          yield* s.plantFile(inside(s, "sub", "main.js"), "the script");
          yield* s.plantFile(s.join(s.root, "beside.js"), "beside");
          yield* s.plantLink(
            s.join(s.root, "entry.js"),
            `${ASSETS}/sub/main.js`,
          );
          yield* s.plantLink(s.join(s.root, "alias"), inside(s, "sub"));
          yield* s.plantLink(s.join(s.outside, "root-link"), s.root);
          yield* s.plantLink(
            inside(s, ".entry.js"),
            s.join(s.root, "beside.js"),
          );
          const judgedWith = (text: string, file: string) =>
            Effect.provideService(
              judgedDirectory(
                s.root,
                Either.getOrThrow(assetsDirectoryTextFrom(text)),
                Option.some(file),
              ),
              LocalAssets,
              s.assets,
            );
          for (const file of [
            inside(s, "sub", "main.js"),
            s.join(s.root, "entry.js"),
            s.join(s.root, "alias", "main.js"),
            s.join(s.outside, "root-link", ASSETS, "sub", "main.js"),
            s.join(s.outside, "root-link", "entry.js"),
          ]) {
            for (const text of [ASSETS, `${ASSETS}/sub`]) {
              expect([
                file,
                text,
                yield* Effect.flip(judgedWith(text, file)),
              ]).toEqual([
                file,
                text,
                new AssetsDirectoryRefused({ reason: { kind: "holds-main" } }),
              ]);
            }
          }
          // The control: beside the assets, and inside them by its text alone.
          for (const file of [
            s.join(s.root, "beside.js"),
            inside(s, ".entry.js"),
            s.join(s.outside, "secret.txt"),
          ]) {
            const accepted = yield* judgedWith(ASSETS, file);
            expect([file, `${accepted.relative}`]).toEqual([file, ASSETS]);
          }
        }),

    "judgedDirectory over the port refuses what inspect found: a link on the way, a file, nothing; and accepts a directory":
      (s) =>
        Effect.gen(function* () {
          yield* s.plantDirectory(s.join(s.outside, "site", "public"));
          yield* s.plantLink(inside(s, "link"), s.join(s.outside, "site"));
          yield* s.plantFile(inside(s, "file.txt"), "a file");
          yield* s.plantDirectory(inside(s, "real", "public"));
          const refused = (text: string) =>
            Effect.flip(judgedOver(s.assets, s.root, text));
          expect(yield* refused(`${ASSETS}/link/public`)).toEqual(
            new AssetsDirectoryRefused({
              reason: { kind: "link", at: [ASSETS, "link"] },
            }),
          );
          expect(yield* refused(`${ASSETS}/file.txt`)).toEqual(
            new AssetsDirectoryRefused({
              reason: { kind: "not-a-directory", at: [ASSETS, "file.txt"] },
            }),
          );
          expect(yield* refused(`${ASSETS}/absent`)).toEqual(
            new AssetsDirectoryRefused({
              reason: { kind: "absent", at: [ASSETS, "absent"] },
            }),
          );
          const accepted = yield* judgedOver(
            s.assets,
            s.root,
            `${ASSETS}/real/public`,
          );
          expect([accepted.root, `${accepted.relative}`]).toEqual([
            s.root,
            `${ASSETS}/real/public`,
          ]);
        }),

    "a file that may not be read fails the walk with the system's code, and is named":
      (s) =>
        Option.match(s.forbid, {
          onNone: () => Effect.void,
          onSome: (forbid) =>
            Effect.gen(function* () {
              yield* s.plantFile(inside(s, "a", "locked.txt"), "locked");
              yield* forbid(inside(s, "a", "locked.txt"));
              expect(yield* Effect.flip(walked(s))).toEqual(
                new AssetsUnreadable({
                  path: Option.some(path("a/locked.txt")),
                  code: "EACCES",
                }),
              );
            }),
        }),

    "an owned name that is no segment fails the walk, with the directory it is in and the name bounded and escaped":
      (s) =>
        Effect.gen(function* () {
          const hidden = `x${point(0x202e)}gpj.exe`;
          yield* s.plantFile(inside(s, "a", "b", hidden), "x");
          const failure = yield* Effect.flip(walked(s));
          expect(failure).toEqual(
            new AssetNameRefused({
              directory: Option.some(path("a/b")),
              name: shownName(hidden),
            }),
          );
          expect(
            failure._tag === "AssetNameRefused" ? `${failure.name}` : "",
          ).toBe('"x\\u{202e}gpj.exe"');
          yield* s.remove(inside(s, "a"));
          // At the root, a directory's name, and one too long to show whole.
          yield* s.plantFile(
            inside(s, `${"n".repeat(200)}\\`, "inner.txt"),
            "x",
          );
          const long = yield* Effect.flip(walked(s));
          expect(long).toMatchObject({
            _tag: "AssetNameRefused",
            directory: Option.none(),
          });
          expect(
            long._tag === "AssetNameRefused" ? long.name.length : 0,
          ).toBeLessThan(80);
        }),

    "a link whose name is no segment is refused for its name, not as a link": (
      s,
    ) =>
      Effect.gen(function* () {
        const name = `bad\\link`;
        yield* s.plantLink(inside(s, name), s.join(s.outside, "secret.txt"));
        expect(yield* Effect.flip(walked(s))).toEqual(
          new AssetNameRefused({
            directory: Option.none(),
            name: shownName(name),
          }),
        );
      }),

    "read gives the bytes of a walked asset": (s) =>
      Effect.gen(function* () {
        const content = `${"line of text\n".repeat(9000)}end`;
        yield* s.plantFile(inside(s, "a", "big.txt"), content);
        yield* s.plantFile(inside(s, "empty.txt"), "");
        const [big, empty] = yield* walked(s);
        if (big === undefined || empty === undefined) {
          return yield* Effect.dieMessage("the walk did not find both files");
        }
        // Longer than one chunk, so that the pieces are seen put together.
        expect(big.length).toBeGreaterThan(64 * 1024);
        expect(yield* textOf(s, big)).toBe(content);
        expect(yield* textOf(s, empty)).toBe("");
      }),

    "read stops at the walked length when the file has grown since": (s) =>
      Effect.gen(function* () {
        const file = inside(s, "log.txt");
        yield* s.plantFile(file, "as walked");
        const [asset] = yield* walked(s);
        if (asset === undefined) {
          return yield* Effect.dieMessage("the walk found nothing");
        }
        yield* s.plantFile(file, "as walked, and then more");
        expect(yield* textOf(s, asset)).toBe("as walked");
      }),

    "read of a file that is shorter than it was walked fails with AssetChanged, naming it":
      (s) =>
        Effect.gen(function* () {
          const file = inside(s, "a", "shrunk.txt");
          yield* s.plantFile(file, "as it was walked");
          const [asset] = yield* walked(s);
          if (asset === undefined) {
            return yield* Effect.dieMessage("the walk found nothing");
          }
          for (const now of ["as it", ""]) {
            yield* s.plantFile(file, now);
            expect(yield* Effect.flip(textOf(s, asset))).toEqual(
              new AssetChanged({ path: path("a/shrunk.txt") }),
            );
          }
        }),

    "read of a name that has changed since the walk: gone, a link, a directory, something else":
      (s) =>
        Effect.gen(function* () {
          const file = inside(s, "a", "moved.txt");
          yield* s.plantFile(file, "walked");
          const [asset] = yield* walked(s);
          if (asset === undefined) {
            return yield* Effect.dieMessage("the walk found nothing");
          }
          const at = path("a/moved.txt");
          yield* s.remove(file);
          expect(yield* Effect.flip(textOf(s, asset))).toEqual(
            new AssetsUnreadable({ path: Option.some(at), code: "ENOENT" }),
          );
          // A link to a file of the same length, outside: never followed.
          yield* s.plantFile(s.join(s.outside, "same.txt"), "leaked");
          yield* s.plantLink(file, s.join(s.outside, "same.txt"));
          expect(yield* Effect.flip(textOf(s, asset))).toEqual(
            new AssetLinkRefused({ path: Option.some(at) }),
          );
          yield* s.remove(file);
          yield* s.plantDirectory(file);
          expect(yield* Effect.flip(textOf(s, asset))).toEqual(
            new AssetNotAFile({ path: at }),
          );
          yield* s.remove(file);
          yield* s.plantOther(file);
          expect(yield* Effect.flip(textOf(s, asset))).toEqual(
            new AssetNotAFile({ path: at }),
          );
        }),
  },
);

/**
 * The bound of a walk, at its edge. Apart from the contract's other cases
 * because it plants ten thousand files: whoever runs it gives it a timeout
 * of its own.
 */
export const localAssetsBounds: Readonly<
  Record<string, ContractCase<LocalAssetsSubject>>
> = {
  "a walk returns as many files as the bound, and fails with one more": (s) =>
    Effect.gen(function* () {
      for (let at = 0; at < LOCAL_FILES_LIMIT - 1; at += 1) {
        yield* s.plantFile(
          inside(s, `d${at % 10}`, String(at).padStart(5, "0")),
          "",
        );
      }
      yield* s.plantFile(inside(s, "last"), "");
      // What is not owned is not counted.
      yield* s.plantFile(inside(s, ".env"), "");
      yield* s.plantFile(inside(s, ".git", "config"), "");
      expect(yield* walked(s)).toHaveLength(LOCAL_FILES_LIMIT);
      yield* s.plantFile(inside(s, "one-more"), "");
      expect(yield* Effect.flip(walked(s))).toEqual(new AssetsTooMany());
    }),
};
