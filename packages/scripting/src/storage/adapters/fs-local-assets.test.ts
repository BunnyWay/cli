import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  closeSync,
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
  type DirectoryRefusal,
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
          // The control: the locked directory itself is looked at from its parent, which may be read.
          expect(yield* found(join(base, "project"), "locked")).toEqual({
            components: ["directory", "directory"],
          });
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
        });
        expect(yield* found(join(file, "below", "deeper"), "public")).toEqual({
          components: ["absent"],
        });
        // The control: the file under its own name.
        expect(yield* found(file, "public")).toEqual({
          components: ["other"],
        });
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
      mainDirectory: Option.Option<string>,
    ) =>
      Effect.provideService(
        judgedDirectory(
          root,
          Either.getOrThrow(assetsDirectoryTextFrom(text)),
          mainDirectory,
        ),
        LocalAssets,
        fsLocalAssets(),
      );
    return { base, real, judged };
  });

  effectTest(
    "the directory of the deployed file is refused under each spelling of it, and never walked",
    () =>
      Effect.gen(function* () {
        const { real, judged } = yield* project;
        const holdsMain: DirectoryRefusal = { kind: "holds-main" };
        const notPlaced: DirectoryRefusal = { kind: "main-not-placed" };
        const rows: ReadonlyArray<
          readonly [text: string, main: string, reason: DirectoryRefusal]
        > = [
          ["Src", "Src", holdsMain],
          ["src", "Src", holdsMain],
          // Not the plain relative form: compared name by name, each would have been accepted and `main.ts` walked.
          ["Src", join(real, "Src"), notPlaced],
          ["Src", "x/../Src", notPlaced],
          ["Src", "./Src", notPlaced],
          ["Src", "Src/", notPlaced],
        ];
        for (const [text, main, reason] of rows) {
          const refused = yield* Effect.flip(
            judged(real, text, Option.some(main)),
          );
          expect([text, main, refused]).toEqual([
            text,
            main,
            new AssetsDirectoryRefused({ reason }),
          ]);
        }
      }),
  );

  effectTest(
    "the control: the same project with the deployed file's directory beside the assets, or outside the root",
    () =>
      Effect.gen(function* () {
        const { real, judged } = yield* project;
        expect(
          AssetsDirectory.is(yield* judged(real, "public", Option.some("Src"))),
        ).toBe(true);
        const whole = yield* judged(real, "Src", Option.none());
        expect(
          (yield* fsLocalAssets().walk(whole, ownsName)).map(
            (asset) => `${asset.path}`,
          ),
        ).toEqual(["main.ts"]);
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
