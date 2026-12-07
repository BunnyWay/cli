import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { effectTest, runEffect } from "@bunny.net/effect-kit/testing";
import {
  Chunk,
  Deferred,
  Effect,
  Either,
  Fiber,
  Option,
  type Scope,
  Stream,
} from "effect";
import { ownsName } from "../domain/asset.ts";
import { assetPathFrom } from "../domain/asset-path.ts";
import {
  AssetsDirectory,
  AssetsDirectoryRefused,
  assetsDirectoryTextFrom,
  type DirectoryFacts,
} from "../domain/assets-directory.ts";
import {
  AssetChanged,
  AssetLinkRefused,
  AssetNotAFile,
  AssetsUnreadable,
} from "../domain/local-failures.ts";
import { LocalAssets } from "../ports/local-assets.ts";
import { judgedDirectory } from "../usecases/judged-directory.ts";
import { fsLocalAssets, type LocalAssetsHost } from "./fs-local-assets.ts";

/**
 * What is the file system adapter's alone, and can only be shown on a
 * disk: a name that changes between the look at it and the open, the
 * descriptors it opens, and a pipe, which an open that waited would hang
 * on. What the port promises is in its contract.
 */

const sandbox: Effect.Effect<string, never, Scope.Scope> =
  Effect.acquireRelease(
    Effect.sync(() => realpathSync(mkdtempSync(join(tmpdir(), "fs-assets-")))),
    (directory) =>
      Effect.sync(() => rmSync(directory, { recursive: true, force: true })),
  );

const path = (text: string) => Either.getOrThrow(assetPathFrom(text));

/** A directory with one walked file, `a/file.txt`, and somewhere outside it. */
const walkedFile = (content: string) =>
  Effect.gen(function* () {
    const root = yield* sandbox;
    const place = join(root, "assets");
    const file = join(place, "a", "file.txt");
    mkdirSync(join(place, "a"), { recursive: true });
    mkdirSync(join(root, "outside"));
    writeFileSync(join(root, "outside", "secret.txt"), "the secret");
    writeFileSync(file, content);
    // Judged on the disk, as a command would have it.
    const directory = yield* Effect.provideService(
      judgedDirectory(
        root,
        Either.getOrThrow(assetsDirectoryTextFrom("assets")),
        Option.none(),
      ),
      LocalAssets,
      fsLocalAssets(),
    );
    const [asset] = yield* fsLocalAssets().walk(directory, ownsName);
    if (asset === undefined) {
      return yield* Effect.dieMessage("the walk found nothing");
    }
    return { root, place, directory, file, asset };
  });

/** A host that counts what it opens and closes, and may do something just before an open. */
const counting = (beforeOpen: (path: string) => void = () => {}) => {
  const open = new Set<number>();
  let opened = 0;
  const host: LocalAssetsHost = {
    open: (at, flags) => {
      beforeOpen(at);
      const descriptor = openSync(at, flags);
      open.add(descriptor);
      opened += 1;
      return descriptor;
    },
    close: (descriptor) => {
      open.delete(descriptor);
      closeSync(descriptor);
    },
  };
  return { host, opened: () => opened, stillOpen: () => open.size };
};

const collected = (stream: Stream.Stream<Uint8Array, unknown>) =>
  Effect.map(Stream.runCollect(stream), (chunks) =>
    new TextDecoder().decode(
      Uint8Array.from(
        Chunk.toReadonlyArray(chunks).flatMap((chunk) => [...chunk]),
      ),
    ),
  );

describe("a name that changes between the look at it and the open", () => {
  effectTest(
    "swapped for a link to a file outside: the open does not follow it, and nothing of that file is read",
    () =>
      Effect.gen(function* () {
        const { root, directory, file, asset } = yield* walkedFile("as walked");
        const swap = counting((at) => {
          if (at !== file) return;
          rmSync(file);
          symlinkSync(join(root, "outside", "secret.txt"), file);
        });
        expect(
          yield* Effect.flip(
            collected(fsLocalAssets(swap.host).read(directory, asset)),
          ),
        ).toEqual(new AssetLinkRefused({ path: Option.some(asset.path) }));
        expect(swap.stillOpen()).toBe(0);
      }),
  );

  effectTest(
    "swapped for a directory: what was opened is judged, and it is no file",
    () =>
      Effect.gen(function* () {
        const { directory, file, asset } = yield* walkedFile("as walked");
        const swap = counting((at) => {
          if (at !== file) return;
          rmSync(file);
          mkdirSync(file);
        });
        expect(
          yield* Effect.flip(
            collected(fsLocalAssets(swap.host).read(directory, asset)),
          ),
        ).toEqual(new AssetNotAFile({ path: asset.path }));
        // The directory was opened, and closed again.
        expect(swap.opened()).toBe(1);
        expect(swap.stillOpen()).toBe(0);
      }),
  );

  effectTest("gone: the system's code, and nothing left open", () =>
    Effect.gen(function* () {
      const { directory, file, asset } = yield* walkedFile("as walked");
      const swap = counting((at) => {
        if (at === file) rmSync(file);
      });
      expect(
        yield* Effect.flip(
          collected(fsLocalAssets(swap.host).read(directory, asset)),
        ),
      ).toEqual(
        new AssetsUnreadable({ path: Option.some(asset.path), code: "ENOENT" }),
      );
      expect(swap.stillOpen()).toBe(0);
    }),
  );

  effectTest(
    "during a walk: a file swapped for a link as it is hashed fails the walk, and is not followed",
    () =>
      Effect.gen(function* () {
        const { root, directory, file } = yield* walkedFile("as walked");
        const swap = counting((at) => {
          if (at !== file) return;
          rmSync(file);
          symlinkSync(join(root, "outside", "secret.txt"), file);
        });
        expect(
          yield* Effect.flip(
            fsLocalAssets(swap.host).walk(directory, ownsName),
          ),
        ).toEqual(
          new AssetLinkRefused({ path: Option.some(path("a/file.txt")) }),
        );
        expect(swap.stillOpen()).toBe(0);
      }),
  );
});

describe("every descriptor that is opened is closed", () => {
  effectTest("when a walk and a read succeed", () =>
    Effect.gen(function* () {
      const { place, directory, asset } = yield* walkedFile("as walked");
      writeFileSync(join(place, "b.txt"), "another");
      const count = counting();
      const assets = fsLocalAssets(count.host);
      expect(yield* assets.walk(directory, ownsName)).toHaveLength(2);
      expect(count.opened()).toBe(2);
      expect(count.stillOpen()).toBe(0);
      expect(yield* collected(assets.read(directory, asset))).toBe("as walked");
      expect(count.opened()).toBe(3);
      expect(count.stillOpen()).toBe(0);
    }),
  );

  effectTest(
    "when a read fails part of the way: the file is shorter than it was walked",
    () =>
      Effect.gen(function* () {
        const { directory, file, asset } = yield* walkedFile(
          "as it was when it was walked",
        );
        writeFileSync(file, "shorter");
        const count = counting();
        expect(
          yield* Effect.flip(
            collected(fsLocalAssets(count.host).read(directory, asset)),
          ),
        ).toEqual(new AssetChanged({ path: asset.path }));
        expect(count.opened()).toBe(1);
        expect(count.stillOpen()).toBe(0);
      }),
  );

  effectTest(
    "when a read is interrupted with the file open, counted once its fiber has ended",
    () =>
      Effect.gen(function* () {
        const { directory, asset } = yield* walkedFile("x".repeat(300_000));
        const count = counting();
        const reading = yield* Deferred.make<void>();
        // The first chunk is taken, and the rest is never asked for.
        const fiber = yield* Effect.fork(
          Stream.runForEach(
            fsLocalAssets(count.host).read(directory, asset),
            () =>
              Effect.zipRight(
                Deferred.succeed(reading, undefined),
                Effect.never,
              ),
          ),
        );
        yield* Deferred.await(reading);
        expect(count.stillOpen()).toBe(1);
        yield* Fiber.interrupt(fiber);
        expect(count.opened()).toBe(1);
        expect(count.stillOpen()).toBe(0);
      }),
  );

  effectTest(
    "when the consumer of a read fails, as an upload that is refused does",
    () =>
      Effect.gen(function* () {
        const { directory, asset } = yield* walkedFile("x".repeat(300_000));
        const count = counting();
        expect(
          yield* Effect.flip(
            Stream.runForEach(
              fsLocalAssets(count.host).read(directory, asset),
              () => Effect.fail("refused"),
            ),
          ),
        ).toBe("refused");
        expect(count.opened()).toBe(1);
        expect(count.stillOpen()).toBe(0);
      }),
  );
});

describe("the code on a failure is the system's, bounded", () => {
  const thrown: ReadonlyArray<
    readonly [what: string, thrown: unknown, code: string]
  > = [
    [
      "a system code",
      Object.assign(new Error("x"), { code: "EMFILE" }),
      "EMFILE",
    ],
    [
      "the runtime's own code",
      Object.assign(new Error("x"), { code: "ERR_INVALID_ARG_TYPE" }),
      "ERR_INVALID_ARG_TYPE",
    ],
    [
      "a code in small letters",
      Object.assign(new Error("x"), { code: "enoent" }),
      "UNKNOWN",
    ],
    [
      "a code that is a sentence",
      Object.assign(new Error("x"), { code: "E: could not open /etc/passwd" }),
      "UNKNOWN",
    ],
    [
      "a code longer than a word",
      Object.assign(new Error("x"), { code: "E".repeat(41) }),
      "UNKNOWN",
    ],
    [
      "a code that is a number",
      Object.assign(new Error("x"), { code: 13 }),
      "UNKNOWN",
    ],
    [
      "an error with no code",
      new Error("EACCES: permission denied, open '/secret/path'"),
      "UNKNOWN",
    ],
    ["something that is no error", "EACCES", "UNKNOWN"],
    ["nothing", undefined, "UNKNOWN"],
  ];

  for (const [what, value, code] of thrown) {
    effectTest(
      `an open that throws ${what} is AssetsUnreadable with ${code}, and nothing else of what was thrown`,
      () =>
        Effect.gen(function* () {
          const { directory, asset } = yield* walkedFile("as walked");
          const assets = fsLocalAssets({
            open: () => {
              throw value;
            },
          });
          const failure = yield* Effect.flip(
            collected(assets.read(directory, asset)),
          );
          expect(failure).toEqual(
            new AssetsUnreadable({ path: Option.some(asset.path), code }),
          );
          expect(JSON.stringify(failure)).not.toContain("/secret/path");
        }),
    );
  }
});

/**
 * A pipe. An open of one that waited would never come back, and it would
 * take the test process with it: so these run in a process of their own,
 * killed if it has not answered in time.
 */
const CHILD = `
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Effect, Stream } from "effect";
import { fsLocalAssets } from ${JSON.stringify(join(import.meta.dir, "fs-local-assets.ts"))};
import { ownsName } from ${JSON.stringify(join(import.meta.dir, "../domain/asset.ts"))};
import { assetsDirectoryForTest } from ${JSON.stringify(join(import.meta.dir, "../../testing/assets-directory.ts"))};

const root = process.env.PIPE_SANDBOX ?? "";
const pipeAt = (path) => {
  const made = Bun.spawnSync(["mkfifo", path]);
  if (made.exitCode !== 0) throw new Error("mkfifo failed");
};
const assets = fsLocalAssets();
const answer = {};

// A pipe in the directory when it is walked.
const met = assetsDirectoryForTest(root, "met");
const metAt = join(root, "met");
mkdirSync(join(metAt, "a"), { recursive: true });
writeFileSync(join(metAt, "a", "file.txt"), "a file");
pipeAt(join(metAt, "a", "pipe"));
answer.walk = await Effect.runPromise(Effect.either(assets.walk(met, ownsName)));

// A pipe put at a walked name before it is read.
const swapped = assetsDirectoryForTest(root, "swapped");
const swappedAt = join(root, "swapped");
mkdirSync(swappedAt, { recursive: true });
writeFileSync(join(swappedAt, "file.txt"), "a file");
const [asset] = await Effect.runPromise(assets.walk(swapped, ownsName));
rmSync(join(swappedAt, "file.txt"));
pipeAt(join(swappedAt, "file.txt"));
answer.read = await Effect.runPromise(
  Effect.either(Stream.runCollect(assets.read(swapped, asset))),
);

// The same pipe met by a walk, which opens what it hashes.
answer.walkSwapped = await Effect.runPromise(
  Effect.either(assets.walk(swapped, ownsName)),
);
console.log(JSON.stringify(answer));
`;

describe("a pipe", () => {
  test.skipIf(process.platform === "win32")(
    "is refused in a walk and at a walked name, and nothing waits on it",
    async () => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), "fs-assets-pipe-")));
      try {
        const child = Bun.spawn([process.execPath, "-e", CHILD], {
          cwd: join(import.meta.dir, "../../.."),
          env: { ...process.env, PIPE_SANDBOX: root },
          stdout: "pipe",
          stderr: "pipe",
        });
        // An adapter that waited on the pipe would never answer: the child is killed, and the test fails on what it did not print.
        const timer = setTimeout(() => child.kill(9), 20_000);
        const [out, err, code] = await Promise.all([
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
          child.exited,
        ]);
        clearTimeout(timer);
        expect([code, err]).toEqual([0, ""]);
        const refused = (at: string) => ({
          _id: "Either",
          _tag: "Left",
          left: { _tag: "AssetNotAFile", path: at },
        });
        expect(JSON.parse(out)).toEqual({
          walk: refused("a/pipe"),
          read: refused("file.txt"),
          walkSwapped: refused("file.txt"),
        });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
    30_000,
  );
});

describe("inspect on a disk", () => {
  const found = (root: string, text: string) =>
    fsLocalAssets().inspect(
      root,
      Either.getOrThrow(assetsDirectoryTextFrom(text)),
    );

  // Root looks into a directory of mode 000 all the same.
  test.skipIf(process.getuid?.() === 0)(
    "a component under a directory that may not be entered is AssetsUnreadable with the system's code and no path, not absent",
    async () => {
      await runEffect(
        Effect.gen(function* () {
          const base = yield* sandbox;
          const locked = join(base, "project", "locked");
          mkdirSync(join(locked, "inner", "public"), { recursive: true });
          const refused = new AssetsUnreadable({
            path: Option.none(),
            code: "EACCES",
          });
          // The control, before the lock: the directory is looked at from its parent, and placed.
          expect(yield* found(join(base, "project"), "locked")).toEqual({
            components: ["directory", "directory"],
            real: Option.some(["locked"]),
          });
          // The mode is given back whatever happens, so that the sandbox can be removed.
          yield* Effect.acquireRelease(
            Effect.sync(() => chmodSync(locked, 0o000)),
            () => Effect.sync(() => chmodSync(locked, 0o700)),
          );
          // The root's own parent: the root itself cannot be looked at.
          const asRoot = yield* Effect.flip(
            found(join(locked, "inner"), "public"),
          );
          expect(asRoot).toEqual(refused);
          // A name of the path: the locked directory is seen, and what is under it is not.
          const onTheWay = yield* Effect.flip(
            found(join(base, "project"), "locked/inner/public"),
          );
          expect(onTheWay).toEqual(refused);
          expect(JSON.stringify([asRoot, onTheWay])).not.toContain(base);
          // The locked directory itself is seen as a directory from its parent. Its real place is then asked of the system, which on some systems opens what it resolves: there it is refused with the same code, and elsewhere it is placed. Either way nothing of it is read as absent.
          const itself = yield* Effect.either(
            found(join(base, "project"), "locked"),
          );
          const either: ReadonlyArray<
            Either.Either<DirectoryFacts, AssetsUnreadable>
          > = [
            Either.right({
              components: ["directory", "directory"],
              real: Option.some(["locked"]),
            }),
            Either.left(refused),
          ];
          expect(either).toContainEqual(itself);
        }),
      );
    },
  );

  effectTest(
    "a root below a regular file has nothing at it: absent, where the file itself is other",
    () =>
      Effect.gen(function* () {
        const base = yield* sandbox;
        const file = join(base, "file.txt");
        writeFileSync(file, "a file");
        expect(yield* found(join(file, "below"), "public")).toEqual({
          components: ["absent"],
          real: Option.none(),
        });
        expect(yield* found(join(file, "below", "deeper"), "public")).toEqual({
          components: ["absent"],
          real: Option.none(),
        });
        // The control: the file under its own name.
        expect(yield* found(file, "public")).toEqual({
          components: ["other"],
          real: Option.none(),
        });
      }),
  );
});

/** Whether the file system under `directory` holds one entry for a name in two cases: a name planted in lower case is found in upper case. */
const foldsCase = (directory: string): boolean => {
  writeFileSync(join(directory, "case-probe"), "");
  const folds = existsSync(join(directory, "CASE-PROBE"));
  rmSync(join(directory, "case-probe"));
  return folds;
};

describe("realPlace on a disk", () => {
  const placed = (root: string, file: string) =>
    fsLocalAssets().realPlace(root, file);

  effectTest(
    "a file is placed where it really is, whatever link it is reached through, on the way or at its name",
    () =>
      Effect.gen(function* () {
        const base = yield* sandbox;
        const real = join(base, "real");
        mkdirSync(join(real, "dist"), { recursive: true });
        mkdirSync(join(base, "elsewhere"));
        writeFileSync(join(real, "dist", "index.js"), "export default {}");
        writeFileSync(join(base, "elsewhere", "out.js"), "export default {}");
        symlinkSync(real, join(base, "rootlink"));
        symlinkSync(join("dist", "index.js"), join(real, "entry.js"));
        symlinkSync(join(real, "dist"), join(real, "alias"));
        symlinkSync(join(base, "elsewhere", "out.js"), join(real, "out.js"));
        symlinkSync(join(base, "elsewhere"), join(real, "away"));
        const inside = Option.some(["dist", "index.js"]);
        const rows: ReadonlyArray<
          readonly [
            what: string,
            root: string,
            file: string,
            place: Option.Option<ReadonlyArray<string>>,
          ]
        > = [
          ["by its own path", real, join(real, "dist", "index.js"), inside],
          ["a link at its name", real, join(real, "entry.js"), inside],
          [
            "a directory link on the way",
            real,
            join(real, "alias", "index.js"),
            inside,
          ],
          [
            "a link to the project on the way",
            real,
            join(base, "rootlink", "dist", "index.js"),
            inside,
          ],
          [
            "the root reached through a link too",
            join(base, "rootlink"),
            join(real, "entry.js"),
            inside,
          ],
          [
            "`..` on the way",
            real,
            join(real, "dist", "..", "entry.js"),
            inside,
          ],
          [
            "a link inside that leads outside",
            real,
            join(real, "out.js"),
            Option.none(),
          ],
          [
            "a directory link inside that leads outside",
            real,
            join(real, "away", "out.js"),
            Option.none(),
          ],
          [
            "a file outside",
            real,
            join(base, "elsewhere", "out.js"),
            Option.none(),
          ],
          ["the root itself", real, real, Option.some([])],
          // A name that starts as the root's does is not below it.
          ["a sibling of the root", join(base, "re"), real, Option.none()],
        ];
        mkdirSync(join(base, "re"));
        for (const [what, root, file, place] of rows) {
          expect([what, yield* placed(root, file)]).toEqual([what, place]);
        }
      }),
  );

  effectTest(
    "nothing at the path, a link to nothing and a link to itself are AssetsUnreadable with the system's code and no path",
    () =>
      Effect.gen(function* () {
        const base = yield* sandbox;
        symlinkSync(join(base, "nothing"), join(base, "dangling"));
        symlinkSync("self", join(base, "self"));
        const failed = (code: string) =>
          new AssetsUnreadable({ path: Option.none(), code });
        expect(yield* Effect.flip(placed(base, join(base, "absent")))).toEqual(
          failed("ENOENT"),
        );
        expect(
          yield* Effect.flip(placed(base, join(base, "dangling"))),
        ).toEqual(failed("ENOENT"));
        expect(yield* Effect.flip(placed(base, join(base, "self")))).toEqual(
          failed("ELOOP"),
        );
        expect(
          yield* Effect.flip(placed(join(base, "absent"), join(base, "self"))),
        ).toEqual(failed("ENOENT"));
      }),
  );

  effectTest(
    "on a file system that folds case, a path typed in another case is placed under the names the file system holds",
    () =>
      Effect.gen(function* () {
        const base = yield* sandbox;
        // Said, not skipped in silence: where names in two cases are two entries, there is no other spelling of a path to place, and the control below is all that can be held.
        const folds = foldsCase(base);
        const real = join(base, "Project");
        mkdirSync(join(real, "Dist"), { recursive: true });
        writeFileSync(join(real, "Dist", "Index.js"), "export default {}");
        expect(yield* placed(real, join(real, "Dist", "Index.js"))).toEqual(
          Option.some(["Dist", "Index.js"]),
        );
        if (!folds) {
          expect(
            (yield* Effect.flip(placed(real, join(real, "dist", "index.js"))))
              .code,
          ).toBe("ENOENT");
          return;
        }
        for (const [root, file] of [
          [real, join(real, "dist", "index.js")],
          [real, join(base, "PROJECT", "DIST", "INDEX.JS")],
          [join(base, "project"), join(real, "Dist", "Index.js")],
          [join(base, "PROJECT"), join(base, "project", "dist", "index.js")],
        ] as const) {
          expect([root, file, yield* placed(root, file)]).toEqual([
            root,
            file,
            Option.some(["Dist", "Index.js"]),
          ]);
        }
      }),
  );
});

describe("judgedDirectory on a disk", () => {
  /** A project at `real` whose deployed file is `Src/main.ts`, and `rootlink`, a symbolic link to it. */
  const project = Effect.gen(function* () {
    const base = yield* sandbox;
    const real = join(base, "real");
    mkdirSync(join(real, "Src"), { recursive: true });
    mkdirSync(join(real, "public"));
    writeFileSync(join(real, "Src", "main.ts"), "export default {}");
    writeFileSync(join(real, "public", "index.html"), "<p>a page</p>");
    symlinkSync(real, join(base, "rootlink"));
    const judged = (
      root: string,
      text: string,
      deployed: Option.Option<string>,
    ) =>
      Effect.provideService(
        judgedDirectory(
          root,
          Either.getOrThrow(assetsDirectoryTextFrom(text)),
          deployed,
        ),
        LocalAssets,
        fsLocalAssets(),
      );
    return { base, real, judged };
  });

  effectTest(
    "the directory of the deployed file is refused however the file is reached, and never walked",
    () =>
      Effect.gen(function* () {
        const { base, real, judged } = yield* project;
        symlinkSync(join("Src", "main.ts"), join(real, "entry.ts"));
        symlinkSync(join(real, "Src"), join(real, "alias"));
        const rows: ReadonlyArray<readonly [text: string, file: string]> = [
          ["Src", join(real, "Src", "main.ts")],
          // The directory in another case: one directory where the file system folds, and refused under `folded` where it does not, since it is not there.
          ...(foldsCase(base)
            ? ([["src", join(real, "Src", "main.ts")]] as const)
            : []),
          // A link at the file's name: as text, the file is in the root.
          ["Src", join(real, "entry.ts")],
          // A directory link on the way: as text, the file is in `alias`.
          ["Src", join(real, "alias", "main.ts")],
          // A link to the project on the way: as text, the file is outside the root.
          ["Src", join(base, "rootlink", "Src", "main.ts")],
          ["Src", join(base, "rootlink", "entry.ts")],
          ["Src", join(real, "public", "..", "Src", "main.ts")],
        ];
        for (const [text, file] of rows) {
          const refused = yield* Effect.flip(
            judged(real, text, Option.some(file)),
          );
          expect([text, file, refused]).toEqual([
            text,
            file,
            new AssetsDirectoryRefused({ reason: { kind: "holds-main" } }),
          ]);
        }
      }),
  );

  effectTest(
    "on a file system that folds case, the project's directory or the file spelled in another case is refused the same",
    () =>
      Effect.gen(function* () {
        const { base, real, judged } = yield* project;
        // Where the file system keeps cases apart, those spellings name nothing: there is no row to hold, and the rows of the test above are the whole of it.
        if (!foldsCase(base)) return;
        for (const file of [
          join(base, "REAL", "Src", "main.ts"),
          join(real, "SRC", "MAIN.TS"),
          join(base, "Real", "src", "Main.ts"),
        ]) {
          for (const root of [real, join(base, "REAL")]) {
            expect([
              root,
              file,
              yield* Effect.flip(judged(root, "Src", Option.some(file))),
            ]).toEqual([
              root,
              file,
              new AssetsDirectoryRefused({ reason: { kind: "holds-main" } }),
            ]);
          }
        }
      }),
  );

  effectTest(
    "the control: the same project with the deployed file beside the assets, outside the root, or reached through a link that leads out of the assets",
    () =>
      Effect.gen(function* () {
        const { base, real, judged } = yield* project;
        writeFileSync(join(base, "out.ts"), "export default {}");
        // In the assets directory by its text, and really in the root: what counts is where it is.
        symlinkSync(join(base, "out.ts"), join(real, "public", ".entry.ts"));
        for (const file of [
          join(real, "Src", "main.ts"),
          join(base, "out.ts"),
          join(real, "public", ".entry.ts"),
        ]) {
          expect([
            file,
            AssetsDirectory.is(
              yield* judged(real, "public", Option.some(file)),
            ),
          ]).toEqual([file, true]);
        }
        const whole = yield* judged(real, "Src", Option.none());
        expect(
          (yield* fsLocalAssets().walk(whole, ownsName)).map(
            (asset) => `${asset.path}`,
          ),
        ).toEqual(["main.ts"]);
      }),
  );

  effectTest(
    "a deployed file that is not there is AssetsUnreadable, and a root that is no directory is refused before the file is placed",
    () =>
      Effect.gen(function* () {
        const { base, real, judged } = yield* project;
        expect(
          yield* Effect.flip(
            judged(real, "public", Option.some(join(real, "absent.ts"))),
          ),
        ).toEqual(
          new AssetsUnreadable({ path: Option.none(), code: "ENOENT" }),
        );
        expect(
          yield* Effect.flip(
            judged(
              join(base, "absent"),
              "public",
              Option.some(join(real, "absent.ts")),
            ),
          ),
        ).toEqual(
          new AssetsDirectoryRefused({ reason: { kind: "absent", at: [] } }),
        );
      }),
  );

  for (const ending of ["", "/", "/.", "/./"]) {
    effectTest(
      `a root whose own name is a symbolic link is refused, spelled with ${JSON.stringify(ending)} at its end`,
      () =>
        Effect.gen(function* () {
          const { base, judged } = yield* project;
          expect(
            yield* Effect.flip(
              judged(
                `${join(base, "rootlink")}${ending}`,
                "public",
                Option.none(),
              ),
            ),
          ).toEqual(
            new AssetsDirectoryRefused({ reason: { kind: "link", at: [] } }),
          );
        }),
    );
  }

  effectTest(
    "the control: the root under its own name is accepted in the same spellings, and walked",
    () =>
      Effect.gen(function* () {
        const { real, judged } = yield* project;
        for (const ending of ["", "/", "/.", "/./"]) {
          const directory = yield* judged(
            `${real}${ending}`,
            "public",
            Option.none(),
          );
          expect(
            (yield* fsLocalAssets().walk(directory, ownsName)).map(
              (asset) => `${asset.path}`,
            ),
          ).toEqual(["index.html"]);
        }
      }),
  );
});
