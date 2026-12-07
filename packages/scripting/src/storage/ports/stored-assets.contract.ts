import { expect } from "bun:test";
import { createHash } from "node:crypto";
import {
  type ContractCase,
  defineContract,
} from "@bunny.net/effect-kit/testing";
import { Data, Effect, Either, Option, Stream } from "effect";
import type { StorageAccess } from "../domain/access.ts";
import {
  type LocalAsset,
  ownsName,
  STORED_DIRECTORIES_LIMIT,
  STORED_ENTRIES_LIMIT,
  type StoredAsset,
} from "../domain/asset.ts";
import {
  type AssetPath,
  assetPathFrom,
  shownName,
} from "../domain/asset-path.ts";
import {
  StorageRegionUnsupported,
  StoredListingTooLarge,
  StoredNameRefused,
  ZonePasswordRefused,
} from "../domain/failures.ts";
import { type Sha256, sha256From } from "../domain/sha256.ts";
import type { StoredAssetsService } from "./stored-assets.ts";

/** A file as a test puts it straight into the zone, past the port: under any name, with any checksum listed. */
export interface PlantedFile {
  readonly bytes: Uint8Array;
  /** The checksum the zone lists for it, as text; none when it lists none. */
  readonly checksum: string | null;
}

/** What a `StoredAssets` contract case is handed. */
export interface StoredAssetsSubject {
  readonly assets: StoredAssetsService;
  /** A zone that exists and holds nothing, with its password. */
  readonly access: StorageAccess;
  /** The same zone, with a password that is not its own. */
  readonly wrongPassword: StorageAccess;
  /** The same zone and password, in a region that has no storage host. */
  readonly unsupported: StorageAccess;
  /** Puts a file into the zone under a path as it is given, whatever its names hold. */
  readonly plant: (path: string, file: PlantedFile) => Effect.Effect<void>;
  /** Makes a directory that holds nothing. */
  readonly plantDirectory: (path: string) => Effect.Effect<void>;
  /** The paths the zone holds, as they are, in the order it holds them. */
  readonly held: Effect.Effect<ReadonlyArray<string>>;
  /** The bytes the zone holds at a path. */
  readonly bytesAt: (path: string) => Effect.Effect<Option.Option<Uint8Array>>;
  /** How many requests the storage has received. */
  readonly received: Effect.Effect<number>;
  /** Makes every request take a moment, so that two under way at once are seen to be. */
  readonly slowly: Effect.Effect<void>;
  /** The most requests the storage was answering at one time. */
  readonly mostInFlight: Effect.Effect<number>;
}

const path = (text: string): AssetPath =>
  Either.getOrThrow(assetPathFrom(text));

const bytesOf = (content: string): Uint8Array =>
  new TextEncoder().encode(content);

const hexOf = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

const shaOf = (bytes: Uint8Array): Sha256 =>
  Option.getOrThrow(sha256From(hexOf(bytes)));

/** A file as storage would hold it after an honest upload. */
const honest = (content: string): PlantedFile => {
  const bytes = bytesOf(content);
  return { bytes, checksum: hexOf(bytes).toUpperCase() };
};

/** The asset a walk would find for this content at this path. */
const assetOf = (text: string, content: string): LocalAsset => {
  const bytes = bytesOf(content);
  return { path: path(text), length: bytes.length, sha256: shaOf(bytes) };
};

const storedOf = (text: string, content: string): StoredAsset => {
  const asset = assetOf(text, content);
  return { ...asset, sha256: Option.some(asset.sha256) };
};

const send = (s: StoredAssetsSubject, text: string, content: string) =>
  s.assets.upload(
    s.access,
    assetOf(text, content),
    Stream.make(bytesOf(content)),
  );

const listed = (s: StoredAssetsSubject) => s.assets.list(s.access, ownsName);

const pathsOf = (assets: ReadonlyArray<StoredAsset>) =>
  assets.map((asset) => `${asset.path}`);

/** What a local file fails with when it cannot be read: a failure that is none of storage's. */
class BodyBroke extends Data.TaggedError("BodyBroke")<{
  readonly why: string;
}> {}

const point = (code: number) => String.fromCodePoint(code);

/** The three operations, each as an effect that fails with what the port fails with. */
const eachOperation = (s: StoredAssetsSubject, access: StorageAccess) =>
  [
    ["list", Effect.asVoid(s.assets.list(access, ownsName))],
    [
      "upload",
      s.assets.upload(access, assetOf("a.txt", "a"), Stream.make(bytesOf("a"))),
    ],
    ["remove", Effect.asVoid(s.assets.remove(access, path("kept.txt")))],
  ] as const;

export const storedAssetsContract = defineContract<StoredAssetsSubject>(
  "StoredAssets",
  {
    "list returns the files of nested directories, each with its length and checksum, in order of path by code unit":
      (s) =>
        Effect.gen(function* () {
          // Stored in an order that is no order, with names a locale would sort another way.
          const planted = [
            ["b.txt", "bee"],
            ["a/z.txt", "zed"],
            ["B.txt", "capital"],
            ["a/b/c/deep.txt", "deep"],
            ["a.txt", ""],
            [`${point(0xe9)}.txt`, "accent"],
            ["a/b.txt", "ab"],
          ] as const;
          for (const [text, content] of planted) {
            yield* s.plant(text, honest(content));
          }
          const expected = [...planted]
            .map(([text, content]) => storedOf(text, content))
            .sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
          expect(pathsOf(expected)).toEqual([
            "B.txt",
            "a.txt",
            "a/b.txt",
            "a/b/c/deep.txt",
            "a/z.txt",
            "b.txt",
            `${point(0xe9)}.txt`,
          ]);
          // The subject must tell the orders apart, or this holds of an adapter that sorts nothing.
          expect(yield* s.held).not.toEqual(pathsOf(expected));
          expect(yield* listed(s)).toEqual(expected);
        }),

    "a zone that holds nothing lists as nothing": (s) =>
      Effect.gen(function* () {
        expect(yield* listed(s)).toEqual([]);
      }),

    "list asks for one directory at a time: never two requests at once": (s) =>
      Effect.gen(function* () {
        for (const text of ["a/1", "b/2", "c/d/3", "e/4", "f/g/h/5", "6"]) {
          yield* s.plant(text, honest(text));
        }
        yield* s.slowly;
        expect(pathsOf(yield* listed(s))).toHaveLength(6);
        // One request for the root and one for each of the eight directories, and never two of them together.
        expect(yield* s.received).toBe(9);
        expect(yield* s.mostInFlight).toBe(1);
        // The control: two listings at once are seen as two requests at once.
        yield* Effect.all([listed(s), listed(s)], { concurrency: 2 });
        expect(yield* s.mostInFlight).toBe(2);
      }),

    "a directory owns refuses is not entered, and a name in it that is no segment does not fail the listing; outside it the same name does":
      (s) =>
        Effect.gen(function* () {
          const bad = `bad${point(0x202e)}name.txt`;
          yield* s.plant("kept/a.txt", honest("a"));
          yield* s.plant(`skipped/${bad}`, honest("bad"));
          yield* s.plant("skipped/fine.txt", honest("fine"));
          const owns = (name: string) => name !== "skipped";
          const before = yield* s.received;
          expect(pathsOf(yield* s.assets.list(s.access, owns))).toEqual([
            "kept/a.txt",
          ]);
          // The root and `kept`: no request was made for the refused directory.
          expect((yield* s.received) - before).toBe(2);
          // The control: owned, the same directory is entered and its bad name fails the listing.
          const failure = yield* Effect.flip(
            s.assets.list(s.access, () => true),
          );
          expect(failure._tag).toBe("StoredNameRefused");
        }),

    "a name owns refuses is not returned": (s) =>
      Effect.gen(function* () {
        yield* s.plant("a.txt", honest("a"));
        yield* s.plant("b.map", honest("b"));
        yield* s.plant("d/c.map", honest("c"));
        yield* s.plant("d/e.txt", honest("e"));
        expect(
          pathsOf(
            yield* s.assets.list(s.access, (name) => !name.endsWith(".map")),
          ),
        ).toEqual(["a.txt", "d/e.txt"]);
      }),

    "what the sync does not own is not listed: a dot path, and a dot name that is no segment besides":
      (s) =>
        Effect.gen(function* () {
          yield* s.plant(".bunny/assets.json", honest("{}"));
          yield* s.plant(".env", honest("SECRET=1"));
          yield* s.plant("a/.cache/x", honest("x"));
          // Dot-named and no segment: skipped for its dot before its name is judged, as a file and as a directory.
          yield* s.plant(`.bad${point(0x200b)}`, honest("bad"));
          yield* s.plant(`a/.worse${point(0x0a)}/x`, honest("worse"));
          yield* s.plant(".well-known/security.txt", honest("contact"));
          yield* s.plant("a/kept.txt", honest("kept"));
          expect(pathsOf(yield* listed(s))).toEqual([
            ".well-known/security.txt",
            "a/kept.txt",
          ]);
        }),

    "a name that is entered or returned and is no segment fails the listing, with the directory it is in and the name bounded and escaped":
      (s) =>
        Effect.gen(function* () {
          const hidden = `x${point(0x202e)}gpj.exe`;
          yield* s.plant(`a/b/${hidden}`, honest("x"));
          const failure = yield* Effect.flip(listed(s));
          expect(failure).toEqual(
            new StoredNameRefused({
              directory: Option.some(path("a/b")),
              name: shownName(hidden),
            }),
          );
          // Written out: quoted, and the mark that reverses the text as its code point.
          expect(
            failure._tag === "StoredNameRefused" ? `${failure.name}` : "",
          ).toBe('"x\\u{202e}gpj.exe"');
          // A name of any length is cut to the bound.
          yield* s.plant(`long/${"n".repeat(500)}${point(0x0a)}`, honest("x"));
          const long = yield* Effect.flip(
            s.assets.list(s.access, (name) => name !== "a"),
          );
          expect(
            long._tag === "StoredNameRefused" ? long.name.length : 0,
          ).toBeLessThan(80);
        }),

    "a directory whose name is no segment fails the listing too, at the root": (
      s,
    ) =>
      Effect.gen(function* () {
        yield* s.plant(`dir\\name/a.txt`, honest("a"));
        const failure = yield* Effect.flip(listed(s));
        expect(failure).toMatchObject({
          _tag: "StoredNameRefused",
          directory: Option.none(),
        });
        expect(JSON.stringify(failure)).toContain("dir\\\\\\\\name");
      }),

    "directories are never returned: one that holds nothing is not seen, and one that holds files is only the way to them":
      (s) =>
        Effect.gen(function* () {
          yield* s.plantDirectory("empty");
          yield* s.plantDirectory("a/also-empty");
          yield* s.plant("a/file.txt", honest("file"));
          expect(yield* listed(s)).toEqual([storedOf("a/file.txt", "file")]);
        }),

    "a listed checksum in lower case is the same checksum; one that is malformed, or none, is none":
      (s) =>
        Effect.gen(function* () {
          const bytes = bytesOf("content");
          const sum = hexOf(bytes);
          yield* s.plant("lower.txt", { bytes, checksum: sum.toLowerCase() });
          yield* s.plant("upper.txt", { bytes, checksum: sum.toUpperCase() });
          yield* s.plant("none.txt", { bytes, checksum: null });
          yield* s.plant("short.txt", { bytes, checksum: sum.slice(1) });
          yield* s.plant("words.txt", { bytes, checksum: "not a checksum" });
          yield* s.plant("empty.txt", { bytes, checksum: "" });
          const found = new Map(
            (yield* listed(s)).map((asset) => [`${asset.path}`, asset.sha256]),
          );
          expect(found.get("lower.txt")).toEqual(Option.some(shaOf(bytes)));
          expect(found.get("upper.txt")).toEqual(Option.some(shaOf(bytes)));
          for (const name of [
            "none.txt",
            "short.txt",
            "words.txt",
            "empty.txt",
          ]) {
            expect([name, found.get(name)]).toEqual([name, Option.none()]);
          }
        }),

    "an upload, then a listing, shows the asset with its length and checksum; the directories on its way need not exist":
      (s) =>
        Effect.gen(function* () {
          yield* send(s, "a/b/new.txt", "hello");
          yield* send(s, "empty.bin", "");
          expect(yield* listed(s)).toEqual([
            storedOf("a/b/new.txt", "hello"),
            storedOf("empty.bin", ""),
          ]);
          expect(yield* s.bytesAt("a/b/new.txt")).toEqual(
            Option.some(bytesOf("hello")),
          );
        }),

    "an upload sends the body's bytes as they are, in however many chunks they come":
      (s) =>
        Effect.gen(function* () {
          const bytes = Uint8Array.from(
            { length: 70_000 },
            (_, at) => at % 251,
          );
          const asset: LocalAsset = {
            path: path("big.bin"),
            length: bytes.length,
            sha256: shaOf(bytes),
          };
          yield* s.assets.upload(
            s.access,
            asset,
            Stream.make(
              bytes.subarray(0, 1),
              bytes.subarray(1, 65_536),
              bytes.subarray(65_536),
            ),
          );
          expect(yield* s.bytesAt("big.bin")).toEqual(Option.some(bytes));
          expect(yield* listed(s)).toEqual([
            { ...asset, sha256: Option.some(asset.sha256) },
          ]);
        }),

    "an upload over a stored path replaces it": (s) =>
      Effect.gen(function* () {
        yield* s.plant("index.html", honest("old"));
        yield* s.plant("other.html", honest("other"));
        yield* send(s, "index.html", "the new one");
        expect(yield* listed(s)).toEqual([
          storedOf("index.html", "the new one"),
          storedOf("other.html", "other"),
        ]);
      }),

    "a body that is not what its checksum says is refused, and nothing is stored or replaced":
      (s) =>
        Effect.gen(function* () {
          yield* s.plant("kept.txt", honest("kept"));
          for (const text of ["new.txt", "kept.txt"]) {
            const failure = yield* Effect.flip(
              s.assets.upload(
                s.access,
                assetOf(text, "what was walked"),
                Stream.make(bytesOf("what is there now")),
              ),
            );
            // By tag, as the other clauses: which status a host refuses a checksum with is not known.
            expect(failure._tag).toBe("StorageRefused");
          }
          expect(yield* listed(s)).toEqual([storedOf("kept.txt", "kept")]);
        }),

    "a body that fails is the upload's failure, as it failed, and nothing is stored or replaced":
      (s) =>
        Effect.gen(function* () {
          yield* s.plant("kept.txt", honest("kept"));
          for (const text of ["new.txt", "kept.txt"]) {
            const failure = yield* Effect.flip(
              s.assets.upload(
                s.access,
                assetOf(text, "half and the rest"),
                Stream.concat(
                  Stream.make(bytesOf("half")),
                  Stream.fail(new BodyBroke({ why: "the file went away" })),
                ),
              ),
            );
            expect(failure).toEqual(
              new BodyBroke({ why: "the file went away" }),
            );
          }
          expect(yield* listed(s)).toEqual([storedOf("kept.txt", "kept")]);
        }),

    "remove of a file answers true: it is gone from the listing, and the others stay":
      (s) =>
        Effect.gen(function* () {
          yield* s.plant("a/gone.txt", honest("gone"));
          yield* s.plant("a/stays.txt", honest("stays"));
          yield* s.plant("gone.txt", honest("another, of the same name"));
          expect(yield* s.assets.remove(s.access, path("a/gone.txt"))).toBe(
            true,
          );
          expect(yield* listed(s)).toEqual([
            storedOf("a/stays.txt", "stays"),
            storedOf("gone.txt", "another, of the same name"),
          ]);
        }),

    "remove of nothing answers false, and so does a second removal, and the name of a directory":
      (s) =>
        Effect.gen(function* () {
          yield* s.plant("a/file.txt", honest("file"));
          expect(yield* s.assets.remove(s.access, path("absent.txt"))).toBe(
            false,
          );
          expect(
            yield* s.assets.remove(s.access, path("no/such/dir.txt")),
          ).toBe(false);
          // A directory is not a file: nothing is removed under its name, and what it holds stays.
          expect(yield* s.assets.remove(s.access, path("a"))).toBe(false);
          expect(yield* s.assets.remove(s.access, path("a/file.txt"))).toBe(
            true,
          );
          expect(yield* s.assets.remove(s.access, path("a/file.txt"))).toBe(
            false,
          );
          expect(yield* listed(s)).toEqual([]);
        }),

    "a password that is not the zone's is ZonePasswordRefused on each operation, naming the zone, and nothing changes":
      (s) =>
        Effect.gen(function* () {
          yield* s.plant("kept.txt", honest("kept"));
          for (const [operation, effect] of eachOperation(s, s.wrongPassword)) {
            expect([operation, yield* Effect.flip(effect)]).toEqual([
              operation,
              new ZonePasswordRefused({ zone: s.access.zone }),
            ]);
          }
          expect(yield* s.held).toEqual(["kept.txt"]);
        }),

    "a region with no storage host is refused on each operation, and nothing is sent":
      (s) =>
        Effect.gen(function* () {
          yield* s.plant("kept.txt", honest("kept"));
          const before = yield* s.received;
          for (const [operation, effect] of eachOperation(s, s.unsupported)) {
            expect([operation, yield* Effect.flip(effect)]).toEqual([
              operation,
              new StorageRegionUnsupported({ region: s.unsupported.region }),
            ]);
          }
          expect(yield* s.received).toBe(before);
          expect(yield* s.held).toEqual(["kept.txt"]);
          // The control: with a region that has a host, the same three are sent.
          for (const [, effect] of eachOperation(s, s.access)) yield* effect;
          expect((yield* s.received) - before).toBe(3);
        }),

    "names that need encoding go up, are listed and are removed as they are": (
      s,
    ) =>
      Effect.gen(function* () {
        const names = [
          "a b.txt",
          "100%.txt",
          "a+b.txt",
          "a#b.txt",
          "a?b.txt",
          `caf${point(0xe9)}.txt`,
          "%41.txt",
          "a&b=c.txt",
        ];
        const within = (name: string) => `d e/${name}`;
        for (const name of names) yield* send(s, within(name), name);
        // As the zone holds them: the names themselves, neither encoded nor decoded twice.
        expect([...(yield* s.held)].sort()).toEqual(names.map(within).sort());
        expect(yield* listed(s)).toEqual(
          names
            .map((name) => storedOf(within(name), name))
            .sort((x, y) => (x.path < y.path ? -1 : 1)),
        );
        for (const name of names) {
          expect([
            name,
            yield* s.assets.remove(s.access, path(within(name))),
          ]).toEqual([name, true]);
        }
        expect(yield* s.held).toEqual([]);
      }),
  },
);

/**
 * The two bounds of a listing, at their edges. Apart from the contract's
 * other cases because each plants thousands of entries: whoever runs them
 * gives them a timeout of their own.
 */
export const storedAssetsBounds: Readonly<
  Record<string, ContractCase<StoredAssetsSubject>>
> = {
  "a listing returns as many files as the bound, and fails with one more": (
    s,
  ) =>
    Effect.gen(function* () {
      const file = honest("");
      for (let at = 0; at < STORED_ENTRIES_LIMIT - 1; at += 1) {
        yield* s.plant(`many/${String(at).padStart(5, "0")}`, file);
      }
      yield* s.plant("last", file);
      // What is not owned is not counted.
      yield* s.plant(".bunny/assets.json", file);
      yield* s.plant("many/.hidden", file);
      expect(yield* listed(s)).toHaveLength(STORED_ENTRIES_LIMIT);
      yield* s.plant("one-more", file);
      expect(yield* Effect.flip(listed(s))).toEqual(
        new StoredListingTooLarge(),
      );
    }),

  "a listing enters as many directories as the bound, and fails with one more":
    (s) =>
      Effect.gen(function* () {
        const file = honest("");
        for (let at = 0; at < STORED_DIRECTORIES_LIMIT - 1; at += 1) {
          yield* s.plant(`d${String(at).padStart(4, "0")}/f`, file);
        }
        yield* s.plantDirectory("empty");
        // Not owned, not entered, not counted.
        yield* s.plant(".git/config", file);
        expect(yield* listed(s)).toHaveLength(STORED_DIRECTORIES_LIMIT - 1);
        yield* s.plantDirectory("one-more");
        expect(yield* Effect.flip(listed(s))).toEqual(
          new StoredListingTooLarge(),
        );
      }),
};
