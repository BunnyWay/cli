/**
 * An Edge Script's static assets: a directory of files kept in a storage
 * zone, served by the script's pull zone, with the script run for what no
 * file answers. The business's part, pure: names, what the sync owns, the
 * sync plan, and what a deploy did. What lands on the account (the marker,
 * the zone's checksums, the pull zone's origin and rules) is `mapping/assets.ts`.
 *
 * Everything here is the released CLI's (BunnyWay/cli, `scripts deploy` with
 * `scripts.assets`), so either CLI can deploy a project the other set up:
 *
 * - The storage zone is `assets.binding`, else `sz-<8 hex>-<script>`: the
 *   first 8 hex of the SHA-256 of the account's id, and the script's name
 *   as a slug.
 * - The sync owns every path none of whose parts start with a dot, except
 *   `.well-known`: anything else dotted is never listed, uploaded or removed.
 * - A file is unchanged when its size and SHA-256 are the stored ones.
 */
import { Schema } from "effect";

// Names ----------------------------------------------------------------------

/** The region a storage zone the deploy makes lives in. */
export const ASSETS_REGION = "DE";

/** A script's name as a zone name's part: lowercase, runs of anything else as `-`, at most 40, no `-` at either end. */
export const nameSlug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 40)
    .replace(/^-+|-+$/g, "");

/** The storage zone a script's assets go in when no binding names one: `sz-<8 hex of the account's hash>-<slug>`. */
export const derivedZoneName = (accountHash: string, scriptName: string) => {
  const slug = nameSlug(scriptName);
  return slug === "" ? undefined : `sz-${accountHash.slice(0, 8).toLowerCase()}-${slug}`;
};

/** Control characters, and characters that show as nothing (zero-width, direction marks, separators). */
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this refuses.
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2064\ufeff]/u;

/** Why a binding can't be a storage zone's name, if it can't. */
export const bindingProblem = (binding: string) => {
  if (binding === "." || binding === "..") return `"${binding}" isn't a storage zone's name`;
  if (/[/\\]/.test(binding)) return "a storage zone's name has no / or \\";
  if (INVISIBLE.test(binding)) return "a storage zone's name has no invisible or control characters";
  if (!binding.isWellFormed()) return "a storage zone's name is well-formed text";
  return undefined;
};

// What the sync owns ---------------------------------------------------------------

/** A name the sync owns: not dotted, but for `.well-known`. */
export const ownsName = (name: string) => !name.startsWith(".") || name === ".well-known";

/** A path the sync owns: every part of it is owned. */
export const ownsPath = (path: string) => path.split("/").every(ownsName);

/** The most files either side may have. */
export const FILES_LIMIT = 10_000;

/** The most folders a zone's listing walks. */
export const FOLDERS_LIMIT = 1_000;

// The sync plan ----------------------------------------------------------------

export interface LocalAsset {
  readonly path: string;
  readonly size: number;
  /** Upper-case hex. */
  readonly sha256: string;
}

export interface StoredAsset {
  readonly path: string;
  readonly size: number;
  /** Upper-case hex, when the zone keeps one. */
  readonly checksum?: string;
}

export interface SyncPlan {
  readonly upload: ReadonlyArray<LocalAsset>;
  readonly unchanged: ReadonlyArray<LocalAsset>;
  readonly remove: ReadonlyArray<string>;
  /** Stored files kept although the directory lacks them: they differ from a kept file only in case or form. */
  readonly keptForFolding: ReadonlyArray<string>;
  /** Stored files kept because a kept file is under a folder of that name, in another case or form. */
  readonly keptAsDirectory: ReadonlyArray<string>;
  /** Local files whose paths are one path to a zone that folds case. */
  readonly foldedTogether: ReadonlyArray<ReadonlyArray<string>>;
}

const fold = (path: string) => path.normalize("NFC").toLowerCase();

/** What makes the zone the directory: upload what differs, remove what the directory lacks. */
export const syncPlan = (local: ReadonlyArray<LocalAsset>, stored: ReadonlyArray<StoredAsset>): SyncPlan => {
  const byPath = new Map(stored.map((file) => [file.path, file]));
  const upload: LocalAsset[] = [];
  const unchanged: LocalAsset[] = [];
  for (const file of local) {
    const there = byPath.get(file.path);
    if (there && there.size === file.size && there.checksum !== undefined && there.checksum === file.sha256) {
      unchanged.push(file);
    } else {
      upload.push(file);
    }
  }
  const localPaths = new Set(local.map((file) => file.path));
  const folded = new Map<string, string[]>();
  for (const file of local) folded.set(fold(file.path), [...(folded.get(fold(file.path)) ?? []), file.path]);
  const foldedPaths = [...folded.keys()];
  const remove: string[] = [];
  const keptForFolding: string[] = [];
  const keptAsDirectory: string[] = [];
  for (const file of stored) {
    if (localPaths.has(file.path)) continue;
    const key = fold(file.path);
    if (folded.has(key)) keptForFolding.push(file.path);
    else if (foldedPaths.some((path) => path.startsWith(`${key}/`))) keptAsDirectory.push(file.path);
    else remove.push(file.path);
  }

  return {
    upload,
    unchanged,
    remove,
    keptForFolding,
    keptAsDirectory,
    foldedTogether: [...folded.values()].filter((paths) => paths.length > 1),
  };
};

// What the deploy did ----------------------------------------------------------

export const ScriptAssets = Schema.Struct({
  storageZone: Schema.Struct({ id: Schema.Int, name: Schema.String, created: Schema.Boolean }),
  pullZone: Schema.Struct({
    id: Schema.Int,
    name: Schema.String,
    url: Schema.String,
    originChanged: Schema.Boolean,
  }),
  uploaded: Schema.Int,
  removed: Schema.Int,
  unchanged: Schema.Int,
  notRemoved: Schema.Array(Schema.String),
  /** Rules that ran another script and now run this one: that script's id. */
  rulesTakenOver: Schema.Array(Schema.Int),
});
export type ScriptAssets = typeof ScriptAssets.Type;
