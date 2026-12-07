import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  type Stats,
} from "node:fs";
import { join, sep } from "node:path";
import { Effect, Option, type Scope, Stream } from "effect";
import type { LocalAsset } from "../domain/asset.ts";
import { type AssetPath, byPath, segmentsOf } from "../domain/asset-path.ts";
import {
  type AssetsDirectory,
  type ComponentKind,
  directoryNames,
  placedBelow,
  rootItself,
} from "../domain/assets-directory.ts";
import {
  AssetChanged,
  AssetLinkRefused,
  AssetNotAFile,
  type AssetsFailure,
  AssetsTooMany,
  AssetsUnreadable,
  boundedCode,
  LOCAL_FILES_LIMIT,
} from "../domain/local-failures.ts";
import { sha256From } from "../domain/sha256.ts";
import { type EntryKind, walkable } from "../domain/walk.ts";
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

/** The system's codes for a name with nothing at it: the name is gone, or what was to hold it is no directory. */
const ABSENT_CODES: ReadonlySet<string> = new Set(["ENOENT", "ENOTDIR"]);

/** Where the assets directory is on this machine: the root, then each name of the relative path. No trailing separator, so that a look is at the directory's own name and a link there is seen as one. */
const placeOf = (directory: AssetsDirectory): string =>
  join(directory.root, ...directoryNames(directory.relative));

/**
 * The names of the real path of what is at `path`, from the top down. The
 * system's own call: every link is resolved, and each name is the one the
 * file system holds, which a resolution name by name in this process
 * would not learn of a name typed in another case. It throws what the
 * system throws.
 */
const realNames = (path: string): ReadonlyArray<string> =>
  realpathSync
    .native(path)
    .split(sep)
    .filter((name) => name !== "");

/** What an entry is, as the walk's rule names it. */
const kindOf = (entry: Stats): EntryKind => {
  if (entry.isSymbolicLink()) return "link";
  if (entry.isDirectory()) return "directory";
  if (entry.isFile()) return "file";
  return "other";
};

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
    inspect: (root, relative) =>
      Effect.gen(function* () {
        const components: ComponentKind[] = [];
        // The root by its own name: with a separator or a `.` after it, the system would follow a link there.
        let at = rootItself(root);
        // The root, then one name more each time, until something is not a directory.
        for (const name of [undefined, ...directoryNames(relative)]) {
          if (name !== undefined) at = join(at, name);
          const place = at;
          const kind = yield* Effect.try({
            try: (): ComponentKind => {
              const seen = lstatSync(place);
              if (seen.isSymbolicLink()) return "link";
              return seen.isDirectory() ? "directory" : "other";
            },
            catch: (thrown) => codeOf(thrown),
          }).pipe(
            Effect.catchAll((code) =>
              ABSENT_CODES.has(code)
                ? Effect.succeed<ComponentKind>("absent")
                : Effect.fail(
                    new AssetsUnreadable({ path: Option.none(), code }),
                  ),
            ),
          );
          components.push(kind);
          if (kind !== "directory") break;
        }
        if (components.some((kind) => kind !== "directory")) {
          return { components, real: Option.none() };
        }
        // Every component is a directory: no link from the root down is followed here.
        const directory = at;
        const real = yield* Effect.try({
          try: () =>
            placedBelow(realNames(rootItself(root)), realNames(directory)),
          catch: (thrown) =>
            new AssetsUnreadable({ path: Option.none(), code: codeOf(thrown) }),
        });
        return { components, real };
      }),

    realPlace: (root, file) =>
      Effect.try({
        try: () => placedBelow(realNames(root), realNames(file)),
        catch: (thrown) =>
          new AssetsUnreadable({ path: Option.none(), code: codeOf(thrown) }),
      }),

    walk: (given, owns) =>
      Effect.gen(function* () {
        const directory = placeOf(given);
        // Looked at again: the name may have been swapped since the directory was judged.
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
            // The rule's first step is on the name as the system gave it, before anything of the entry is looked at.
            const named = walkable({ within, name, owns });
            if (named.step === "skip") continue;
            if (named.step === "fail") return yield* Effect.fail(named.failure);
            const entry = yield* lookedAt(
              join(absolute, name),
              Option.some(named.path),
            );
            const walked = named.seenAs(kindOf(entry));
            switch (walked.step) {
              case "fail":
                return yield* Effect.fail(walked.failure);
              case "enter":
                pending.push(Option.some(walked.path));
                continue;
              case "take":
                if (assets.length >= LOCAL_FILES_LIMIT) {
                  return yield* Effect.fail(new AssetsTooMany());
                }
                assets.push(yield* hashed(join(absolute, name), walked.path));
                continue;
            }
            // Every case above leaves the loop's turn, so only a step with no case arrives here, and there is none: a step added to the rule does not compile until it has one.
            walked satisfies never;
          }
        }
        return assets.sort((a, b) => byPath(a.path, b.path));
      }),

    read: (given, asset) =>
      Stream.unwrapScoped(
        Effect.map(
          opened(join(placeOf(given), ...segmentsOf(asset.path)), asset.path),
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
