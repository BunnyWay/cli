import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  type Stats,
} from "node:fs";
import { join, resolve } from "node:path";
import { Effect, Either, Option, type Scope, Stream } from "effect";
import type { LocalAsset } from "../domain/asset.ts";
import {
  type AssetPath,
  assetPathIn,
  assetSegmentFrom,
  byPath,
  segmentsOf,
  shownName,
} from "../domain/asset-path.ts";
import {
  AssetChanged,
  AssetLinkRefused,
  AssetNameRefused,
  AssetNotAFile,
  type AssetsFailure,
  AssetsTooMany,
  AssetsUnreadable,
  boundedCode,
  LOCAL_FILES_LIMIT,
} from "../domain/local-failures.ts";
import { sha256From } from "../domain/sha256.ts";
import type { LocalAssetsService } from "../ports/local-assets.ts";

/** What the adapter asks of the system to open and close a file: handed in so that a test can stand between a check and the open, and count. */
export interface LocalAssetsHost {
  /** Opens a path with flags and answers its descriptor. `openSync`. */
  readonly open: (path: string, flags: number) => number;
  /** Closes a descriptor. `closeSync`. */
  readonly close: (descriptor: number) => void;
}

const HOST: LocalAssetsHost = { open: openSync, close: closeSync };

// Not followed at the name, not waited for, never a controlling terminal. A system without a flag has zero for it (Windows has no open without following): there the look at the name before the open is what holds.
const READ =
  constants.O_RDONLY |
  (constants.O_NOFOLLOW ?? 0) |
  (constants.O_NONBLOCK ?? 0) |
  (constants.O_NOCTTY ?? 0);

/** How much of a file is read at a time, in bytes. */
const CHUNK = 64 * 1024;

/** The code on what the system threw, bounded; `UNKNOWN` for anything else thrown. Nothing else of it is kept. */
const codeOf = (thrown: unknown): string =>
  boundedCode(
    typeof thrown === "object" && thrown !== null && "code" in thrown
      ? thrown.code
      : undefined,
  );

/** The system's codes for a link met where the open does not follow one. */
const LINK_CODES: ReadonlySet<string> = new Set(["ELOOP", "EMLINK"]);

/**
 * `LocalAssets` on the file system.
 *
 * Every entry is looked at by its own name (`lstat`), never through a
 * link. A file is opened without following a link at its name and without
 * waiting, and judged again on the descriptor: the name may have been
 * swapped since it was looked at. That covers the last component of a
 * path; a parent directory swapped for a link in between is followed.
 */
export const fsLocalAssets = (
  given: Partial<LocalAssetsHost> = {},
): LocalAssetsService => {
  const host: LocalAssetsHost = { ...HOST, ...given };

  /** What is at a name, the name itself. */
  const lookedAt = (
    absolute: string,
    path: Option.Option<AssetPath>,
  ): Effect.Effect<Stats, AssetsUnreadable> =>
    Effect.try({
      try: () => lstatSync(absolute),
      catch: (thrown) => new AssetsUnreadable({ path, code: codeOf(thrown) }),
    });

  /** A regular file, open: its descriptor, closed with the scope whatever happens next. */
  const opened = (
    absolute: string,
    path: AssetPath,
  ): Effect.Effect<number, AssetsFailure, Scope.Scope> =>
    Effect.gen(function* () {
      const at = Option.some(path);
      const entry = yield* lookedAt(absolute, at);
      if (entry.isSymbolicLink()) {
        return yield* Effect.fail(new AssetLinkRefused({ path: at }));
      }
      if (!entry.isFile()) {
        return yield* Effect.fail(new AssetNotAFile({ path }));
      }
      const descriptor = yield* Effect.acquireRelease(
        Effect.try({
          try: () => host.open(absolute, READ),
          catch: (thrown) => {
            const code = codeOf(thrown);
            // A link put there since the look: the open does not follow it.
            return LINK_CODES.has(code)
              ? new AssetLinkRefused({ path: at })
              : new AssetsUnreadable({ path: at, code });
          },
        }),
        (open) => Effect.sync(() => host.close(open)),
      );
      const facts = yield* Effect.try({
        try: () => fstatSync(descriptor),
        catch: (thrown) =>
          new AssetsUnreadable({ path: at, code: codeOf(thrown) }),
      });
      // Judged on what was opened, which is what will be read.
      if (!facts.isFile()) {
        return yield* Effect.fail(new AssetNotAFile({ path }));
      }
      return descriptor;
    });

  /** Reads up to `CHUNK` bytes at a position; an empty answer is the end of the file. */
  const chunkAt = (
    descriptor: number,
    position: number,
    most: number,
    path: AssetPath,
  ): Effect.Effect<Uint8Array, AssetsUnreadable> =>
    Effect.try({
      try: () => {
        const bytes = new Uint8Array(Math.min(CHUNK, most));
        const read = readSync(descriptor, bytes, 0, bytes.length, position);
        return bytes.subarray(0, read);
      },
      catch: (thrown) =>
        new AssetsUnreadable({
          path: Option.some(path),
          code: codeOf(thrown),
        }),
    });

  /** A file's length and checksum, from the bytes read: the two are of one reading. */
  const hashed = (
    absolute: string,
    path: AssetPath,
  ): Effect.Effect<LocalAsset, AssetsFailure> =>
    Effect.scoped(
      Effect.gen(function* () {
        const descriptor = yield* opened(absolute, path);
        const hash = createHash("sha256");
        let length = 0;
        while (true) {
          const bytes = yield* chunkAt(descriptor, length, CHUNK, path);
          if (bytes.length === 0) break;
          hash.update(bytes);
          length += bytes.length;
        }
        const sha256 = sha256From(hash.digest("hex"));
        if (Option.isNone(sha256)) {
          return yield* Effect.dieMessage("A SHA-256 was not 64 characters.");
        }
        return { path, length, sha256: sha256.value };
      }),
    );

  return {
    walk: (given, owns) =>
      Effect.gen(function* () {
        // No trailing separator: the look is at the directory's own name, and a link there is seen as one.
        const directory = resolve(given);
        const root = yield* lookedAt(directory, Option.none());
        if (root.isSymbolicLink()) {
          return yield* Effect.fail(
            new AssetLinkRefused({ path: Option.none() }),
          );
        }
        if (!root.isDirectory()) {
          return yield* Effect.fail(
            new AssetsUnreadable({ path: Option.none(), code: "ENOTDIR" }),
          );
        }
        const assets: LocalAsset[] = [];
        const pending: Option.Option<AssetPath>[] = [Option.none()];
        for (let at = 0; at < pending.length; at += 1) {
          const within = pending[at] ?? Option.none();
          const absolute = Option.match(within, {
            onNone: () => directory,
            onSome: (path) => join(directory, ...segmentsOf(path)),
          });
          const names = yield* Effect.try({
            try: () => readdirSync(absolute),
            catch: (thrown) =>
              new AssetsUnreadable({ path: within, code: codeOf(thrown) }),
          });
          for (const name of names) {
            // Asked of the name as the system gave it, before anything of the entry is looked at.
            if (!owns(name)) continue;
            const segment = assetSegmentFrom(name);
            if (Either.isLeft(segment)) {
              return yield* Effect.fail(
                new AssetNameRefused({
                  directory: within,
                  name: shownName(name),
                }),
              );
            }
            const path = assetPathIn(within, segment.right);
            const entry = yield* lookedAt(
              join(absolute, name),
              Option.some(path),
            );
            if (entry.isSymbolicLink()) {
              return yield* Effect.fail(
                new AssetLinkRefused({ path: Option.some(path) }),
              );
            }
            if (entry.isDirectory()) {
              pending.push(Option.some(path));
              continue;
            }
            if (!entry.isFile()) {
              return yield* Effect.fail(new AssetNotAFile({ path }));
            }
            if (assets.length >= LOCAL_FILES_LIMIT) {
              return yield* Effect.fail(new AssetsTooMany());
            }
            assets.push(yield* hashed(join(absolute, name), path));
          }
        }
        return assets.sort((a, b) => byPath(a.path, b.path));
      }),

    read: (given, asset) =>
      Stream.unwrapScoped(
        Effect.map(
          opened(join(resolve(given), ...segmentsOf(asset.path)), asset.path),
          (descriptor) =>
            Stream.unfoldEffect(0, (position) =>
              position >= asset.length
                ? Effect.succeed(Option.none())
                : Effect.flatMap(
                    chunkAt(
                      descriptor,
                      position,
                      asset.length - position,
                      asset.path,
                    ),
                    (bytes) =>
                      bytes.length === 0
                        ? // The file ends before the length it was walked at.
                          Effect.fail(new AssetChanged({ path: asset.path }))
                        : Effect.succeed(
                            Option.some([
                              bytes,
                              position + bytes.length,
                            ] as const),
                          ),
                  ),
            ),
        ),
      ),
  };
};
