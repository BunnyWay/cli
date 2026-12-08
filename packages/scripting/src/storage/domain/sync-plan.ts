import { Option } from "effect";
import { type LocalAsset, ownsPath, type StoredAsset } from "./asset.ts";
import { type AssetPath, byPath } from "./asset-path.ts";
import type { SyncStanding } from "./marker.ts";

/**
 * A path as a server that folds names might hold it: composed (NFC), then
 * in lower case with no locale. Defined once, here. Whether storage folds
 * names, by case or by Unicode form, is not known; this is the widest
 * folding the plan guards against, not a claim about the server. It is not
 * full case folding: `ß` and `SS` stay apart.
 */
export const folded = (path: string): string =>
  path.normalize("NFC").toLowerCase();

/** What a sync would do to a zone to make it hold the local assets, and nothing else the sync owns. */
export interface SyncPlan {
  /** Sent: not stored, stored with another length or checksum, or stored with no checksum. */
  readonly upload: ReadonlyArray<LocalAsset>;
  /** Stored, not local, and equal to nothing that is kept under `folded`. */
  readonly remove: ReadonlyArray<AssetPath>;
  /** Stored under the same path with the same length and checksum. */
  readonly unchanged: ReadonlyArray<AssetPath>;
  /** Stored, not local, and **not removed**: equal under `folded` to a path that is uploaded or unchanged. A stale copy may remain. */
  readonly keptForFolding: ReadonlyArray<AssetPath>;
  /** Stored, not local, and **not removed**: a stored file whose path is a directory of something that is kept (`docs`, when `docs/index.html` is local). What a host does with a deletion of a name that is by then a directory is not known. */
  readonly keptAsDirectory: ReadonlyArray<AssetPath>;
  /** Local paths that are equal under `folded`, in groups: a server that folds names would hold one file for each group. */
  readonly foldedTogether: ReadonlyArray<ReadonlyArray<AssetPath>>;
}

const sameContent = (local: LocalAsset, stored: StoredAsset): boolean =>
  stored.length === local.length &&
  Option.isSome(stored.sha256) &&
  stored.sha256.value === local.sha256;

/**
 * The plan that makes the zone hold the local assets.
 *
 * Nothing `ownsName` refuses is in it, on either side, whatever the lists
 * handed in hold. Each local asset is unchanged or uploaded. A stored path
 * that is not local is removed, **except one that equals an uploaded or
 * unchanged path under `folded`**: if the server folds names, that removal
 * would delete the file just uploaded. This is the folding fence; what it
 * spares is listed in `keptForFolding`.
 *
 * Nor is a stored file removed whose path is, under `folded`, a directory
 * of a local path: once `docs/index.html` is uploaded, `docs` may be a
 * directory on the host, and what a deletion of that name then does is
 * not known (it could take the file just uploaded). Those are listed in
 * `keptAsDirectory`.
 *
 * Two local paths equal under `folded` are each planned as any other and
 * reported in `foldedTogether`. Every list is in order of path.
 */
export const syncPlan = (
  local: ReadonlyArray<LocalAsset>,
  stored: ReadonlyArray<StoredAsset>,
): SyncPlan => {
  const mine = new Map(
    local.filter((asset) => ownsPath(asset.path)).map((a) => [a.path, a]),
  );
  const theirs = new Map(
    stored.filter((asset) => ownsPath(asset.path)).map((a) => [a.path, a]),
  );
  const locals = [...mine.values()].sort((a, b) => byPath(a.path, b.path));

  const upload: LocalAsset[] = [];
  const unchanged: AssetPath[] = [];
  for (const asset of locals) {
    const held = theirs.get(asset.path);
    if (held !== undefined && sameContent(asset, held)) {
      unchanged.push(asset.path);
    } else {
      upload.push(asset);
    }
  }

  const kept = new Set(locals.map((asset) => folded(asset.path)));
  const keptPaths = [...kept];
  const remove: AssetPath[] = [];
  const keptForFolding: AssetPath[] = [];
  const keptAsDirectory: AssetPath[] = [];
  for (const path of [...theirs.keys()].sort(byPath)) {
    if (mine.has(path)) continue;
    const under = `${folded(path)}/`;
    if (kept.has(folded(path))) keptForFolding.push(path);
    else if (keptPaths.some((held) => held.startsWith(under))) {
      keptAsDirectory.push(path);
    } else remove.push(path);
  }

  const groups = new Map<string, AssetPath[]>();
  for (const asset of locals) {
    const key = folded(asset.path);
    groups.set(key, [...(groups.get(key) ?? []), asset.path]);
  }
  const foldedTogether = [...groups.values()]
    .filter((group) => group.length > 1)
    .sort((a, b) => byPath(a[0] ?? "", b[0] ?? ""));

  return {
    upload,
    remove,
    unchanged,
    keptForFolding,
    keptAsDirectory,
    foldedTogether,
  };
};

/**
 * The uploaded assets a listing does not show with their length and their
 * checksum: absent, another length, another checksum, or none. An upload
 * that storage accepted is not known to be there until it is not in this
 * list.
 */
export const unverified = (
  uploaded: ReadonlyArray<LocalAsset>,
  listed: ReadonlyArray<StoredAsset>,
): ReadonlyArray<LocalAsset> => {
  const shown = new Map(listed.map((asset) => [asset.path, asset]));
  return uploaded.filter((asset) => {
    const held = shown.get(asset.path);
    return held === undefined || !sameContent(asset, held);
  });
};

/**
 * Something a planned sync would do that is asked about first.
 *
 * - `unmarked-zone-with-files`: the zone has no marker and holds files the
 *   sync owns. Nothing says they are this script's, and the sync removes
 *   or writes over them.
 * - `removes-everything`: the plan uploads nothing, keeps nothing and
 *   removes something. That is what an empty or mistaken assets directory
 *   looks like, and such a plan goes straight to its removals with no
 *   listing in between to verify anything. A plan that removes some files
 *   beside others that stay is an ordinary deploy, and is not asked about:
 *   a question on every deleted file would make the flag that answers it
 *   a habit.
 */
export type ConsentReason = "unmarked-zone-with-files" | "removes-everything";

/**
 * What of a plan needs a yes before it is carried out, in the order
 * above. `held` is how many files the zone holds that the sync owns. A
 * zone marked for this script asks nothing for the files it holds; an
 * unmarked zone that holds none asks nothing either.
 */
export const consentOf = (
  standing: SyncStanding,
  plan: SyncPlan,
  held: number,
): ReadonlyArray<ConsentReason> => {
  const reasons: ConsentReason[] = [];
  if (standing === "unmarked" && held > 0) {
    reasons.push("unmarked-zone-with-files");
  }
  if (
    plan.upload.length === 0 &&
    plan.unchanged.length === 0 &&
    plan.remove.length > 0
  ) {
    reasons.push("removes-everything");
  }
  return reasons;
};
