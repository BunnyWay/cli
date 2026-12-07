import { describe } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { effectTest, runContract } from "@bunny.net/effect-kit/testing";
import { Effect, Option, type Scope } from "effect";
import {
  MemoryAssetTree,
  memoryLocalAssets,
} from "../../testing/memory/local-assets.ts";
import { fsLocalAssets } from "../adapters/fs-local-assets.ts";
import {
  ASSETS,
  judgedOver,
  type LocalAssetsSubject,
  localAssetsBounds,
  localAssetsContract,
} from "./local-assets.contract.ts";
import type { LocalAssetsService } from "./local-assets.ts";

/** The subject's directory, judged over its own port: a directory that the port does not find is a defect of the fixture. */
const judged = (assets: LocalAssetsService, root: string) =>
  Effect.orDie(judgedOver(assets, root, ASSETS));

const inMemory: Effect.Effect<LocalAssetsSubject> = Effect.gen(function* () {
  const tree = new MemoryAssetTree();
  tree.plantDirectory(`/work/${ASSETS}`);
  tree.plantFile("/elsewhere/secret.txt", "secret");
  const assets = memoryLocalAssets(tree);
  const subject: LocalAssetsSubject = {
    assets,
    root: "/work",
    directory: yield* judged(assets, "/work"),
    outside: "/elsewhere",
    join: posix.join,
    plantFile: (path, content) =>
      Effect.sync(() => tree.plantFile(path, content)),
    plantDirectory: (path) => Effect.sync(() => tree.plantDirectory(path)),
    plantLink: (path, target) =>
      Effect.sync(() => tree.plantLink(path, target)),
    plantOther: (path) => Effect.sync(() => tree.plantOther(path)),
    remove: (path) => Effect.sync(() => tree.remove(path)),
    // The tree keeps cases apart, and does not model a file system that folds them.
    foldsCase: false,
    forbid: Option.some((path) => Effect.sync(() => tree.forbid(path))),
  };
  return subject;
});

/** A socket at a path: neither a file, a directory nor a link, and nothing that an open could wait on. Gone with the scope. */
const socketAt = (path: string): Effect.Effect<void, never, Scope.Scope> =>
  Effect.asVoid(
    Effect.acquireRelease(
      Effect.async<ReturnType<typeof createServer>>((resume) => {
        mkdirSync(dirname(path), { recursive: true });
        const server = createServer();
        server.once("error", (error) => resume(Effect.die(error)));
        server.listen(path, () => resume(Effect.succeed(server)));
      }),
      (server) =>
        Effect.async<void>((resume) => {
          server.close(() => resume(Effect.void));
        }),
    ),
  );

// A short name: the sandbox holds a socket, whose whole path the system bounds.
const onDisk: Effect.Effect<LocalAssetsSubject, never, Scope.Scope> =
  Effect.flatMap(
    Effect.acquireRelease(
      Effect.sync(() => realpathSync(mkdtempSync(join(tmpdir(), "la-")))),
      (sandbox) =>
        Effect.sync(() => rmSync(sandbox, { recursive: true, force: true })),
    ),
    (sandbox) =>
      Effect.gen(function* () {
        // The root is a directory of its own, so that what is outside is not under it.
        const root = join(sandbox, "w");
        const outside = join(sandbox, "elsewhere");
        mkdirSync(join(root, ASSETS), { recursive: true });
        mkdirSync(outside);
        writeFileSync(join(outside, "secret.txt"), "secret");
        const assets = fsLocalAssets();
        // Asked of the disk the sandbox is on: a name planted in lower case is found in upper case, or is not.
        writeFileSync(join(sandbox, "case-probe"), "");
        const foldsCase = existsSync(join(sandbox, "CASE-PROBE"));
        const subject: LocalAssetsSubject = {
          foldsCase,
          assets,
          root,
          directory: yield* judged(assets, root),
          outside,
          join,
          plantFile: (path, content) =>
            Effect.sync(() => {
              mkdirSync(dirname(path), { recursive: true });
              writeFileSync(path, content);
            }),
          plantDirectory: (path) =>
            Effect.sync(() => {
              mkdirSync(path, { recursive: true });
            }),
          plantLink: (path, target) =>
            Effect.sync(() => {
              mkdirSync(dirname(path), { recursive: true });
              symlinkSync(target, path);
            }),
          plantOther: socketAt,
          remove: (path) =>
            Effect.sync(() => rmSync(path, { recursive: true, force: true })),
          // Root reads a file of mode 000 all the same.
          forbid:
            process.getuid?.() === 0
              ? Option.none()
              : Option.some((path) =>
                  Effect.sync(() => chmodSync(path, 0o000)),
                ),
        };
        return subject;
      }),
  );

const IMPLEMENTATIONS = {
  "in memory": inMemory,
  "on disk": onDisk,
};

runContract(localAssetsContract, {
  "in memory": inMemory,
  "on disk": onDisk,
});

// The bound plants ten thousand files, on disk too: a timeout of its own.
const BOUNDS_TIMEOUT = 120_000;

for (const [implementation, subject] of Object.entries(IMPLEMENTATIONS)) {
  describe(`LocalAssets contract, the bound: ${implementation}`, () => {
    for (const [name, run] of Object.entries(localAssetsBounds)) {
      effectTest(name, () => Effect.flatMap(subject, run), BOUNDS_TIMEOUT);
    }
  });
}
