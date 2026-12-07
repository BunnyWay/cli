import { createHash } from "node:crypto";
import { posix } from "node:path";
import { Effect, Either, Option, Stream } from "effect";
import type { LocalAsset } from "../../storage/domain/asset.ts";
import {
  type AssetPath,
  assetPathIn,
  assetSegmentFrom,
  byPath,
  shownName,
} from "../../storage/domain/asset-path.ts";
import {
  AssetChanged,
  AssetLinkRefused,
  AssetNameRefused,
  AssetNotAFile,
  type AssetsFailure,
  AssetsTooMany,
  AssetsUnreadable,
  LOCAL_FILES_LIMIT,
} from "../../storage/domain/local-failures.ts";
import { sha256From } from "../../storage/domain/sha256.ts";
import type { LocalAssetsService } from "../../storage/ports/local-assets.ts";

type Entry =
  | {
      readonly kind: "file";
      readonly bytes: Uint8Array;
      readonly forbidden: boolean;
    }
  | { readonly kind: "directory" }
  | { readonly kind: "link"; readonly target: string }
  /** Neither a file, a directory nor a link: a pipe, a socket, a device. */
  | { readonly kind: "other" };

const CHUNK = 64 * 1024;

/**
 * A file tree held in memory for the in-memory `LocalAssets`: files as
 * bytes, directories, symbolic links that are never followed, and entries
 * that are none of the three. Paths are absolute and POSIX-shaped; names
 * are kept as they are given, whatever they hold.
 */
export class MemoryAssetTree {
  readonly #entries = new Map<string, Entry>();

  constructor() {
    this.#entries.set("/", { kind: "directory" });
  }

  /** Makes the directories on the way to `path`, as far as nothing else is there. */
  #parents(path: string): void {
    const parent = posix.dirname(path);
    if (parent === path || this.#entries.has(parent)) return;
    this.#parents(parent);
    this.#entries.set(parent, { kind: "directory" });
  }

  #plant(path: string, entry: Entry): void {
    this.#parents(path);
    this.#entries.set(path, entry);
  }

  plantFile(path: string, content: string | Uint8Array): void {
    this.#plant(path, {
      kind: "file",
      bytes:
        typeof content === "string"
          ? new TextEncoder().encode(content)
          : content,
      forbidden: false,
    });
  }

  plantDirectory(path: string): void {
    this.#plant(path, { kind: "directory" });
  }

  /** Makes `path` a symbolic link. Where it leads is kept and never looked at: no link is followed. */
  plantLink(path: string, target: string): void {
    this.#plant(path, { kind: "link", target });
  }

  /** Puts at `path` something that is neither a file, a directory nor a link. */
  plantOther(path: string): void {
    this.#plant(path, { kind: "other" });
  }

  /** Takes every permission off the file at `path`: it is there, and cannot be read. */
  forbid(path: string): void {
    const entry = this.#entries.get(path);
    if (entry?.kind === "file") {
      this.#entries.set(path, { ...entry, forbidden: true });
    }
  }

  /** Removes what is at `path`, and everything under it. */
  remove(path: string): void {
    for (const held of [...this.#entries.keys()]) {
      if (held === path || held.startsWith(`${path}/`)) {
        this.#entries.delete(held);
      }
    }
  }

  at(path: string): Entry | undefined {
    return this.#entries.get(path);
  }

  /** The names directly under a directory, in the order they were planted, which is no order a caller may rely on. */
  namesIn(directory: string): ReadonlyArray<string> {
    const prefix = directory === "/" ? "/" : `${directory}/`;
    return [...this.#entries.keys()]
      .filter(
        (path) =>
          path !== directory &&
          path.startsWith(prefix) &&
          !path.slice(prefix.length).includes("/"),
      )
      .map((path) => path.slice(prefix.length));
  }
}

/** `LocalAssets` over a file tree held in memory. */
export const memoryLocalAssets = (
  tree: MemoryAssetTree,
): LocalAssetsService => {
  const absoluteOf = (directory: string, path: AssetPath): string =>
    posix.join(directory, path);

  /** The bytes of the file at a name, or why it is not one that is read. */
  const fileAt = (
    directory: string,
    path: AssetPath,
  ): Either.Either<Uint8Array, AssetsFailure> => {
    const at = Option.some(path);
    const entry = tree.at(absoluteOf(directory, path));
    if (entry === undefined) {
      return Either.left(new AssetsUnreadable({ path: at, code: "ENOENT" }));
    }
    switch (entry.kind) {
      case "link":
        return Either.left(new AssetLinkRefused({ path: at }));
      case "directory":
      case "other":
        return Either.left(new AssetNotAFile({ path }));
      case "file":
        return entry.forbidden
          ? Either.left(new AssetsUnreadable({ path: at, code: "EACCES" }))
          : Either.right(entry.bytes);
    }
  };

  return {
    walk: (given, owns) =>
      Effect.suspend(() => {
        const directory = posix.resolve(given);
        const root = tree.at(directory);
        if (root === undefined) {
          return Effect.fail(
            new AssetsUnreadable({ path: Option.none(), code: "ENOENT" }),
          );
        }
        if (root.kind === "link") {
          return Effect.fail(new AssetLinkRefused({ path: Option.none() }));
        }
        if (root.kind !== "directory") {
          return Effect.fail(
            new AssetsUnreadable({ path: Option.none(), code: "ENOTDIR" }),
          );
        }
        const assets: LocalAsset[] = [];
        const pending: Option.Option<AssetPath>[] = [Option.none()];
        for (let at = 0; at < pending.length; at += 1) {
          const within = pending[at] ?? Option.none();
          const absolute = Option.match(within, {
            onNone: () => directory,
            onSome: (path) => absoluteOf(directory, path),
          });
          for (const name of tree.namesIn(absolute)) {
            if (!owns(name)) continue;
            const segment = assetSegmentFrom(name);
            if (Either.isLeft(segment)) {
              return Effect.fail(
                new AssetNameRefused({
                  directory: within,
                  name: shownName(name),
                }),
              );
            }
            const path = assetPathIn(within, segment.right);
            const entry = tree.at(
              `${absolute === "/" ? "" : absolute}/${name}`,
            );
            if (entry?.kind === "directory") {
              pending.push(Option.some(path));
              continue;
            }
            const file = fileAt(directory, path);
            if (Either.isLeft(file)) return Effect.fail(file.left);
            if (assets.length >= LOCAL_FILES_LIMIT) {
              return Effect.fail(new AssetsTooMany());
            }
            const sha256 = sha256From(
              createHash("sha256").update(file.right).digest("hex"),
            );
            if (Option.isNone(sha256)) {
              return Effect.dieMessage("A SHA-256 was not 64 characters.");
            }
            assets.push({
              path,
              length: file.right.length,
              sha256: sha256.value,
            });
          }
        }
        return Effect.succeed(assets.sort((a, b) => byPath(a.path, b.path)));
      }),

    read: (given, asset) =>
      Stream.unwrap(
        Effect.map(
          Effect.suspend(() => fileAt(posix.resolve(given), asset.path)),
          (bytes) =>
            Stream.unfoldEffect(0, (position) => {
              if (position >= asset.length) {
                return Effect.succeed(Option.none());
              }
              const end = Math.min(
                position + CHUNK,
                asset.length,
                bytes.length,
              );
              // The file ends before the length it was walked at.
              return end === position
                ? Effect.fail(new AssetChanged({ path: asset.path }))
                : Effect.succeed(
                    Option.some([bytes.subarray(position, end), end] as const),
                  );
            }),
        ),
      ),
  };
};
