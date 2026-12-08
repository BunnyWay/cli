import { createHash } from "node:crypto";
import { posix } from "node:path";
import { Effect, Either, Option, Stream } from "effect";
import type { LocalAsset } from "../../storage/domain/asset.ts";
import { type AssetPath, byPath } from "../../storage/domain/asset-path.ts";
import {
  type AssetsDirectory,
  type ComponentKind,
  directoryNames,
  placedBelow,
  rootItself,
} from "../../storage/domain/assets-directory.ts";
import {
  AssetChanged,
  AssetLinkRefused,
  AssetNotAFile,
  type AssetsFailure,
  AssetsTooMany,
  AssetsUnreadable,
  LOCAL_FILES_LIMIT,
} from "../../storage/domain/local-failures.ts";
import { sha256From } from "../../storage/domain/sha256.ts";
import { type EntryKind, walkable } from "../../storage/domain/walk.ts";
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
 * bytes, directories, symbolic links, and entries that are none of the
 * three. Paths are absolute and POSIX-shaped; names are kept as they are
 * given, whatever they hold.
 *
 * A link is followed by `real` alone, as the system's real path follows
 * one; everything else looks at a name and never through it. The tree
 * keeps cases apart, as a file system that does not fold names does: a
 * name in another case is another name, and nothing is at it. What a
 * folding file system does with such a name is not modelled here, and is
 * held on a disk that folds.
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

  /**
   * The real path of what is at `path`, or the code a system gives when
   * there is none: every link followed, on the way and at the name, a
   * relative target read against the directory the link is in. `ENOENT`
   * for a name with nothing at it, `ENOTDIR` for a name below something
   * that is no directory, `ELOOP` for links that never end.
   */
  real(path: string): Either.Either<string, "ENOENT" | "ENOTDIR" | "ELOOP"> {
    let followed = 0;
    let at = "/";
    const pending = path.split("/").filter(Boolean);
    while (pending.length > 0) {
      const name = pending.shift() ?? "";
      if (name === ".") continue;
      if (name === "..") {
        at = posix.dirname(at);
        continue;
      }
      const held = this.#entries.get(at);
      if (held?.kind !== "directory") return Either.left("ENOTDIR");
      const next = posix.join(at, name);
      const entry = this.#entries.get(next);
      if (entry === undefined) return Either.left("ENOENT");
      if (entry.kind !== "link") {
        at = next;
        continue;
      }
      followed += 1;
      if (followed > 40) return Either.left("ELOOP");
      if (entry.target.startsWith("/")) at = "/";
      pending.unshift(...entry.target.split("/").filter(Boolean));
    }
    return Either.right(at);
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

  /** Where the assets directory is in the tree: the root, then each name of the relative path. */
  const placeOf = (directory: AssetsDirectory): string =>
    posix.join(directory.root, ...directoryNames(directory.relative));

  /** What an entry is, as the walk's rule names it: the tree's kinds are the rule's. */
  const kindOf = (entry: Entry): EntryKind => entry.kind;

  const namesOf = (path: string): ReadonlyArray<string> =>
    path.split("/").filter(Boolean);

  /** Where a path really is against where the root really is, as on disk: the rule is the domain's. */
  const placed = (
    root: string,
    path: string,
  ): Effect.Effect<Option.Option<ReadonlyArray<string>>, AssetsUnreadable> =>
    Either.match(Either.all({ root: tree.real(root), path: tree.real(path) }), {
      onLeft: (code) =>
        Effect.fail(new AssetsUnreadable({ path: Option.none(), code })),
      onRight: (real) =>
        Effect.succeed(placedBelow(namesOf(real.root), namesOf(real.path))),
    });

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
    inspect: (root, relative) =>
      Effect.suspend(() => {
        const components: ComponentKind[] = [];
        // The root by its own name, as on disk: the rule is the domain's.
        let at = posix.join(rootItself(root));
        // The root, then one name more each time, until something is not a directory.
        for (const name of [undefined, ...directoryNames(relative)]) {
          if (name !== undefined) at = posix.join(at, name);
          const entry = tree.at(at);
          const kind: ComponentKind =
            entry === undefined
              ? "absent"
              : entry.kind === "link"
                ? "link"
                : entry.kind === "directory"
                  ? "directory"
                  : "other";
          components.push(kind);
          if (kind !== "directory") break;
        }
        if (components.some((kind) => kind !== "directory")) {
          return Effect.succeed({ components, real: Option.none() });
        }
        return Effect.map(placed(rootItself(root), at), (real) => ({
          components,
          real,
        }));
      }),

    realPlace: (root, file) => Effect.suspend(() => placed(root, file)),

    walk: (given, owns) =>
      Effect.suspend(() => {
        const directory = placeOf(given);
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
            // The rule's first step is on the name as it is held, before anything of the entry is looked at.
            const named = walkable({ within, name, owns });
            if (named.step === "skip") continue;
            if (named.step === "fail") return Effect.fail(named.failure);
            const entry = tree.at(
              `${absolute === "/" ? "" : absolute}/${name}`,
            );
            if (entry === undefined) {
              return Effect.fail(
                new AssetsUnreadable({
                  path: Option.some(named.path),
                  code: "ENOENT",
                }),
              );
            }
            const walked = named.seenAs(kindOf(entry));
            if (walked.step === "fail") return Effect.fail(walked.failure);
            if (walked.step === "enter") {
              pending.push(Option.some(walked.path));
              continue;
            }
            const file = fileAt(directory, walked.path);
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
              path: walked.path,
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
          Effect.suspend(() => fileAt(placeOf(given), asset.path)),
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
