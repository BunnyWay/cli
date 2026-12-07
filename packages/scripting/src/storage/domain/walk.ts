import { Either, Option } from "effect";
import {
  type AssetPath,
  assetPathIn,
  assetSegmentFrom,
  shownName,
} from "./asset-path.ts";
import {
  AssetLinkRefused,
  AssetNameRefused,
  AssetNotAFile,
} from "./local-failures.ts";

/** What is at a name of the assets directory, looked at by that name and never through a link. */
export type EntryKind = "file" | "directory" | "link" | "other";

/** What the walk does with an entry it has looked at. */
export type Walked =
  /** A directory: its entries are walked in turn. */
  | { readonly step: "enter"; readonly path: AssetPath }
  /** A regular file: it is hashed and is an asset. */
  | { readonly step: "take"; readonly path: AssetPath }
  /** A link, or something that is none of the three: the walk fails. */
  | {
      readonly step: "fail";
      readonly failure: AssetLinkRefused | AssetNotAFile;
    };

/** What the walk does with a name, before anything of the entry is looked at. */
export type Walkable =
  /** Not the sync's: the entry is not looked at, whatever it is. */
  | { readonly step: "skip" }
  /** The sync's, and not one segment of a path: the walk fails, and the entry is not looked at. */
  | { readonly step: "fail"; readonly failure: AssetNameRefused }
  /** The sync's: the entry is looked at, and `seenAs` says what is done with what was seen. */
  | {
      readonly step: "look";
      readonly path: AssetPath;
      readonly seenAs: (kind: EntryKind) => Walked;
    };

/**
 * **The one rule of the walk**, for one entry of a directory, in the
 * order it holds:
 *
 * 1. `owns` is asked of the name as the system gave it, before anything
 *    else. What it refuses is skipped: not looked at, not entered, not
 *    hashed, not counted, whatever it is.
 * 2. An owned name must be one segment of a path, else the walk fails
 *    with `AssetNameRefused`, before the entry is looked at. So a link
 *    whose name is no segment is refused for its name.
 * 3. Then the entry is looked at, and by what it is: a directory is
 *    entered, a regular file is taken, **every symbolic link fails the
 *    walk** wherever it leads, and anything else fails it too.
 *
 * It is pure: looking is the caller's, between the two steps. Both
 * implementations of `LocalAssets` walk by it, so neither has a rule of
 * its own.
 */
export const walkable = (entry: {
  /** The directory the name is in; none is the assets directory. */
  readonly within: Option.Option<AssetPath>;
  /** The name, as the system gave it. */
  readonly name: string;
  readonly owns: (name: string) => boolean;
}): Walkable => {
  if (!entry.owns(entry.name)) return { step: "skip" };
  const segment = assetSegmentFrom(entry.name);
  if (Either.isLeft(segment)) {
    return {
      step: "fail",
      failure: new AssetNameRefused({
        directory: entry.within,
        name: shownName(entry.name),
      }),
    };
  }
  const path = assetPathIn(entry.within, segment.right);
  return {
    step: "look",
    path,
    seenAs: (kind) => {
      switch (kind) {
        case "directory":
          return { step: "enter", path };
        case "file":
          return { step: "take", path };
        case "link":
          return {
            step: "fail",
            failure: new AssetLinkRefused({ path: Option.some(path) }),
          };
        case "other":
          return { step: "fail", failure: new AssetNotAFile({ path }) };
      }
    },
  };
};
