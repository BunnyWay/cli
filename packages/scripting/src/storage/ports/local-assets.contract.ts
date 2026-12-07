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
  AssetChanged,
  AssetLinkRefused,
  AssetNameRefused,
  AssetNotAFile,
  type AssetsDirectory,
  AssetsTooMany,
  AssetsUnreadable,
  assetsDirectoryFrom,
  LOCAL_FILES_LIMIT,
} from "../domain/local-failures.ts";
import { sha256From } from "../domain/sha256.ts";
import type { LocalAssetsService } from "./local-assets.ts";

/** What a `LocalAssets` contract case is handed. */
export interface LocalAssetsSubject {
  readonly assets: LocalAssetsService;
  /** A directory that exists and holds nothing. */
  readonly directory: AssetsDirectory;
  /** A directory that exists, is not under `directory`, and holds a file `secret.txt`. */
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
  s.join(s.directory, ...segments);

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
            ["a cycle", "sub/loop", s.directory],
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

    "the directory's own name being a symbolic link fails the walk, though it leads to a directory":
      (s) =>
        Effect.gen(function* () {
          yield* s.plantFile(inside(s, "real.txt"), "real");
          const link = s.join(s.outside, "assets-link");
          yield* s.plantLink(link, s.directory);
          for (const given of [link, `${link}/`]) {
            expect(
              yield* Effect.flip(
                s.assets.walk(assetsDirectoryFrom(given), ownsName),
              ),
            ).toEqual(new AssetLinkRefused({ path: Option.none() }));
          }
          // The control: by its own name, and with a separator after it, the directory walks.
          expect(
            yield* s.assets.walk(
              assetsDirectoryFrom(`${s.directory}/`),
              ownsName,
            ),
          ).toEqual([assetOf("real.txt", "real")]);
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

    "a directory that is not there, or that is a file, cannot be read: the system's code, and no path":
      (s) =>
        Effect.gen(function* () {
          expect(
            yield* Effect.flip(
              s.assets.walk(
                assetsDirectoryFrom(s.join(s.outside, "absent")),
                ownsName,
              ),
            ),
          ).toEqual(
            new AssetsUnreadable({ path: Option.none(), code: "ENOENT" }),
          );
          expect(
            yield* Effect.flip(
              s.assets.walk(
                assetsDirectoryFrom(s.join(s.outside, "secret.txt")),
                ownsName,
              ),
            ),
          ).toEqual(
            new AssetsUnreadable({ path: Option.none(), code: "ENOTDIR" }),
          );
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
