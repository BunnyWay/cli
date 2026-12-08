import { describe, expect, test } from "bun:test";
import { Either, Option } from "effect";
import type { LocalAsset, StoredAsset } from "./asset.ts";
import { type AssetPath, assetPathFrom } from "./asset-path.ts";
import { type Sha256, sha256From } from "./sha256.ts";
import { folded, type SyncPlan, syncPlan, unverified } from "./sync-plan.ts";

const path = (text: string): AssetPath =>
  Either.getOrThrow(assetPathFrom(text));
const sha = (digit: string): Sha256 =>
  Option.getOrThrow(sha256From(digit.repeat(64)));

const A = sha("A");
const B = sha("B");

const local = (text: string, sha256 = A, length = 3): LocalAsset => ({
  path: path(text),
  length,
  sha256,
});
const stored = (
  text: string,
  sha256: Sha256 | null = A,
  length = 3,
): StoredAsset => ({
  path: path(text),
  length,
  sha256: Option.fromNullable(sha256),
});

/** A plan as lists of paths, so that a row reads as what happens to each name. */
const told = (plan: SyncPlan) => ({
  upload: plan.upload.map((asset) => `${asset.path}`),
  remove: plan.remove.map(String),
  unchanged: plan.unchanged.map(String),
  keptForFolding: plan.keptForFolding.map(String),
  keptAsDirectory: plan.keptAsDirectory.map(String),
  foldedTogether: plan.foldedTogether.map((group) => group.map(String)),
});

const NOTHING = {
  upload: [],
  remove: [],
  unchanged: [],
  keptForFolding: [],
  keptAsDirectory: [],
  foldedTogether: [],
};

const point = (code: number) => String.fromCodePoint(code);
/** One name in its two Unicode forms: composed, and as a letter followed by a combining accent. */
const NFC = `caf${point(0xe9)}.txt`;
const NFD = `cafe${point(0x301)}.txt`;

describe("syncPlan", () => {
  const rows: ReadonlyArray<
    readonly [
      what: string,
      local: ReadonlyArray<LocalAsset>,
      stored: ReadonlyArray<StoredAsset>,
      plan: Partial<ReturnType<typeof told>>,
    ]
  > = [
    ["nothing on either side", [], [], {}],
    [
      "a file that is not stored is uploaded",
      [local("index.html")],
      [],
      { upload: ["index.html"] },
    ],
    [
      "a file stored with the same length and checksum is unchanged",
      [local("index.html")],
      [stored("index.html")],
      { unchanged: ["index.html"] },
    ],
    [
      "a file stored with another checksum is uploaded",
      [local("index.html", A)],
      [stored("index.html", B)],
      { upload: ["index.html"] },
    ],
    [
      "a file stored with another length is uploaded, though the checksum is the same",
      [local("index.html", A, 3)],
      [stored("index.html", A, 4)],
      { upload: ["index.html"] },
    ],
    [
      "a file stored with no checksum is uploaded",
      [local("index.html")],
      [stored("index.html", null)],
      { upload: ["index.html"] },
    ],
    [
      "a stored file that is not local is removed",
      [],
      [stored("old.css")],
      { remove: ["old.css"] },
    ],
    [
      "each of the three, in one plan, and every list in order of path",
      [local("b/new.js"), local("a/same.css"), local("B.txt"), local("a.txt")],
      [stored("z/old.png"), stored("a/same.css"), stored("a/old.png")],
      {
        upload: ["B.txt", "a.txt", "b/new.js"],
        unchanged: ["a/same.css"],
        remove: ["a/old.png", "z/old.png"],
      },
    ],
    [
      "the same content under another path is an upload and a removal: nothing is moved",
      [local("new/logo.png")],
      [stored("old/logo.png")],
      { upload: ["new/logo.png"], remove: ["old/logo.png"] },
    ],
    // What the sync does not own is in no list, on either side.
    [
      "a local dot path is not uploaded, though it was handed in",
      [local(".env"), local("a/.env"), local(".git/config"), local("a.txt")],
      [],
      { upload: ["a.txt"] },
    ],
    [
      "a stored dot path is not removed, though it was handed in",
      [],
      [
        stored(".bunny/assets.json"),
        stored("a/.cache/x"),
        stored(".env"),
        stored("old.css"),
      ],
      { remove: ["old.css"] },
    ],
    [
      "a dot path on both sides is in no list, unchanged included",
      [local(".env")],
      [stored(".env")],
      {},
    ],
    [
      ".well-known is owned on both sides",
      [local(".well-known/security.txt")],
      [stored(".well-known/old.txt")],
      {
        upload: [".well-known/security.txt"],
        remove: [".well-known/old.txt"],
      },
    ],
    // The folding fence.
    [
      "Logo.png against stored logo.png: uploaded, and the stored one is kept, not removed",
      [local("Logo.png")],
      [stored("logo.png")],
      { upload: ["Logo.png"], keptForFolding: ["logo.png"] },
    ],
    [
      "the fence holds for an unchanged file too",
      [local("Logo.png")],
      [stored("Logo.png"), stored("logo.png"), stored("LOGO.PNG")],
      { unchanged: ["Logo.png"], keptForFolding: ["LOGO.PNG", "logo.png"] },
    ],
    [
      "the fence is on the whole path: a directory's case counts",
      [local("img/logo.png")],
      [stored("IMG/logo.png"), stored("img/other.png")],
      {
        upload: ["img/logo.png"],
        keptForFolding: ["IMG/logo.png"],
        remove: ["img/other.png"],
      },
    ],
    [
      "a local name in NFD against its stored NFC form: uploaded, and the stored one is kept",
      [local(NFD)],
      [stored(NFC)],
      { upload: [NFD], keptForFolding: [NFC] },
    ],
    [
      "a local name in NFC against its stored NFD form: the same, the other way",
      [local(NFC)],
      [stored(NFD)],
      { upload: [NFC], keptForFolding: [NFD] },
    ],
    [
      "A.txt beside a.txt, neither stored: both are uploaded, and reported together",
      [local("a.txt"), local("A.txt")],
      [],
      { upload: ["A.txt", "a.txt"], foldedTogether: [["A.txt", "a.txt"]] },
    ],
    [
      "A.txt beside a.txt, both stored as they are: unchanged, and still reported together",
      [local("a.txt"), local("A.txt")],
      [stored("a.txt"), stored("A.txt")],
      { unchanged: ["A.txt", "a.txt"], foldedTogether: [["A.txt", "a.txt"]] },
    ],
    [
      "A.txt beside a.txt, one stored: the other is uploaded, and nothing is removed",
      [local("a.txt"), local("A.txt", B)],
      [stored("a.txt")],
      {
        upload: ["A.txt"],
        unchanged: ["a.txt"],
        foldedTogether: [["A.txt", "a.txt"]],
      },
    ],
    [
      "two groups that fold together, each in order, and a third name that does not",
      [local("b/X"), local("a/Y"), local("B/x"), local("a/y"), local("c")],
      [],
      {
        upload: ["B/x", "a/Y", "a/y", "b/X", "c"],
        foldedTogether: [
          ["B/x", "b/X"],
          ["a/Y", "a/y"],
        ],
      },
    ],
    // A file on one side and a directory of that name on the other.
    [
      "a local file where the zone has a directory of that name",
      [local("docs")],
      [stored("docs/index.html")],
      { upload: ["docs"], remove: ["docs/index.html"] },
    ],
    [
      "a local directory where the zone has a file of that name",
      [local("docs/index.html")],
      [stored("docs")],
      // Not removed: by then `docs` may be a directory on the host, holding the file just sent.
      { upload: ["docs/index.html"], keptAsDirectory: ["docs"] },
    ],
    [
      "the same two levels up, and under another case",
      [local("Docs/guide/index.html")],
      [stored("docs"), stored("docs/guide")],
      {
        upload: ["Docs/guide/index.html"],
        keptAsDirectory: ["docs", "docs/guide"],
      },
    ],
    [
      "a stored file whose name only begins like a local directory's is removed",
      [local("docs/index.html")],
      [stored("doc"), stored("docs.txt")],
      { upload: ["docs/index.html"], remove: ["doc", "docs.txt"] },
    ],
  ];

  test.each(rows)("%s", (_what, mine, theirs, plan) => {
    expect(told(syncPlan(mine, theirs))).toEqual({ ...NOTHING, ...plan });
  });

  test("an uploaded asset is the local one, whole: its length and checksum go with it", () => {
    const asset = local("index.html", B, 12);
    expect(syncPlan([asset], [stored("index.html", A, 3)]).upload).toEqual([
      asset,
    ]);
  });

  test("planning again after the plan was carried out is empty", () => {
    const mine = [local("a.txt"), local("b/c.txt", B, 9), local("same")];
    const before = [stored("same"), stored("old"), stored("b/c.txt", A, 9)];
    const plan = syncPlan(mine, before);
    expect(told(plan)).toEqual({
      ...NOTHING,
      upload: ["a.txt", "b/c.txt"],
      unchanged: ["same"],
      remove: ["old"],
    });
    // The zone once every upload is stored and every removal made.
    const after: ReadonlyArray<StoredAsset> = [
      ...before.filter(
        (asset) =>
          !plan.remove.includes(asset.path) &&
          !plan.upload.some((uploaded) => uploaded.path === asset.path),
      ),
      ...plan.upload.map((asset) => ({
        path: asset.path,
        length: asset.length,
        sha256: Option.some(asset.sha256),
      })),
    ];
    expect(told(syncPlan(mine, after))).toEqual({
      ...NOTHING,
      unchanged: ["a.txt", "b/c.txt", "same"],
    });
  });
});

describe("folded", () => {
  test.each([
    ["Logo.PNG", "logo.png"],
    ["IMG/Logo.png", "img/logo.png"],
    [NFD, NFC],
    [`CAFE${point(0x301)}`, `caf${point(0xe9)}`],
    ["ÀÉÎ", "àéî"],
    ["Ω", "ω"],
    ["already.lower", "already.lower"],
  ])("%p folds to %p", (text, to) => {
    expect(folded(text)).toBe(to);
  });

  test("it is not full case folding: ß and SS stay apart", () => {
    expect(folded("straße")).toBe("straße");
    expect(folded("STRASSE")).toBe("strasse");
    expect(folded("straße")).not.toBe(folded("STRASSE"));
  });

  test("no locale: the dotted capital I keeps its dot, and the dotless i is no i", () => {
    // U+0130 lowers to `i` and a combining dot above, whatever the machine's language is.
    expect(folded(point(0x130))).toBe(`i${point(0x307)}`);
    expect(folded("I")).toBe("i");
    expect(folded(point(0x131))).toBe(point(0x131));
    expect(folded(point(0x130))).not.toBe(folded("I"));
    expect(folded(point(0x131))).not.toBe(folded("I"));
  });

  test("compatibility forms are not folded: only composition is", () => {
    // The ligature of f and i, and a full-width capital A.
    expect(folded(`${point(0xfb01)}le`)).not.toBe(folded("file"));
    expect(folded(point(0xff21))).not.toBe(folded("A"));
  });
});

describe("unverified", () => {
  const uploaded = local("index.html", A, 3);

  const rows: ReadonlyArray<
    readonly [string, ReadonlyArray<StoredAsset>, boolean]
  > = [
    ["absent", [], true],
    ["absent, among others", [stored("other.html")], true],
    ["listed with another checksum", [stored("index.html", B, 3)], true],
    ["listed with no checksum", [stored("index.html", null, 3)], true],
    ["listed with another length", [stored("index.html", A, 4)], true],
    ["listed under another case", [stored("Index.html", A, 3)], true],
    [
      "listed with its length and checksum",
      [stored("index.html", A, 3)],
      false,
    ],
    [
      "listed with its length and checksum, among others",
      [stored("a"), stored("index.html", A, 3), stored("z", B)],
      false,
    ],
  ];

  test.each(rows)("an upload that is %s", (_what, listed, isUnverified) => {
    expect(unverified([uploaded], listed)).toEqual(
      isUnverified ? [uploaded] : [],
    );
  });

  test("each upload is judged for itself, and the order is the uploads'", () => {
    const b = local("b", B, 1);
    const a = local("a", A, 2);
    const c = local("c", A, 3);
    expect(
      unverified([b, a, c], [stored("a", A, 2), stored("c", B, 3)]),
    ).toEqual([b, c]);
    expect(unverified([], [stored("a")])).toEqual([]);
  });
});
