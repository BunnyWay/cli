/**
 * Files in a storage zone, as a person means them: paths from the zone's
 * root, a folder ending in `/`, and what went up, came down or went away.
 *
 * | Business object | Resources                                                   |
 * | --------------- | ----------------------------------------------------------- |
 * | ZoneFiles       | Storage zone (`storage.zones.get`), then its folder listings |
 * | UploadedFiles   | The files sent (Edge Storage `PUT`), each with its SHA-256   |
 * | DownloadedFiles | The files fetched (Edge Storage `GET`), with their bytes     |
 * | DeletedFiles    | The file or folder deleted (Edge Storage `DELETE`)          |
 *
 * The zone's storage API host and password come from the storage zone
 * object (`Storage.readStorageZone`), so the account key is enough.
 */
import { Schema } from "effect";
import { StorageZoneId } from "../kernel/ids.ts";

/** Which zone, for every result: its id and its name (the storage API addresses it by name). */
export const ZoneRef = Schema.Struct({ id: StorageZoneId, name: Schema.NonEmptyString });

export const ZoneFile = Schema.Struct({
  /** From the zone's root: `assets/app.js`, or `assets/` for a folder. */
  path: Schema.String,
  directory: Schema.Boolean,
  /** Bytes; 0 for a folder. */
  size: Schema.Number,
  changed: Schema.optionalKey(Schema.String),
  checksum: Schema.optionalKey(Schema.String),
});
export type ZoneFile = typeof ZoneFile.Type;

export const ZoneFiles = Schema.Struct({
  zone: ZoneRef,
  /** The folder listed: `""` for the root, else ending in `/`. */
  folder: Schema.String,
  recursive: Schema.Boolean,
  files: Schema.Array(ZoneFile),
});
export type ZoneFiles = typeof ZoneFiles.Type;

export const UploadedFiles = Schema.Struct({
  zone: ZoneRef,
  files: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      size: Schema.Number,
      /** What the storage API checked it against. Absent in a dry run, which reads nothing. */
      sha256: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type UploadedFiles = typeof UploadedFiles.Type;

export const DownloadedFiles = Schema.Struct({
  zone: ZoneRef,
  files: Schema.Array(
    Schema.Struct({
      /** Where on this machine: what the interface writes. */
      path: Schema.String,
      /** Where in the zone. */
      remote: Schema.String,
      size: Schema.Number,
      /** The content. The interface writes it and leaves it out of what it prints. */
      bytes: Schema.Uint8Array,
    }),
  ),
});
export type DownloadedFiles = typeof DownloadedFiles.Type;

export const DeletedFiles = Schema.Struct({
  zone: ZoneRef,
  /** The file, or the folder (ending in `/`) and everything under it. */
  deleted: Schema.String,
  directory: Schema.Boolean,
});
export type DeletedFiles = typeof DeletedFiles.Type;

/**
 * A path in a zone, checked: no `.` or `..` segment (the storage API would
 * resolve it, and a download would write outside where it was asked to).
 * Leading slashes go; a trailing one (a folder) stays.
 */
export const remotePath = (given: string): { readonly path: string } | { readonly problem: string } => {
  const path = given.replace(/^\/+/, "").replace(/\/{2,}/g, "/");
  const segments = path.split("/").filter((segment) => segment !== "");
  if (segments.some((segment) => segment === "." || segment === "..")) {
    return { problem: `${given}: a path in a zone can't have . or .. in it` };
  }

  return { path };
};

export const isFolder = (path: string) => path === "" || path.endsWith("/");

/** `a/b/` → `b`; `a/b.txt` → `b.txt`; the root → the zone's name. */
export const lastSegment = (path: string, zone: string) =>
  path
    .split("/")
    .filter((segment) => segment !== "")
    .at(-1) ?? zone;

/**
 * Where each local file goes in the zone. One file: to its own name at the
 * root, into `to` when it ends in `/`, else to `to` itself. A folder's files
 * keep their place under `to` (the root by default).
 */
export const uploadTargets = (
  files: ReadonlyArray<{ readonly path: string }>,
  folder: boolean,
  to: string | undefined,
): ReadonlyArray<string> => {
  const base = to === undefined ? "" : to.replace(/^\/+/, "");
  if (!folder) {
    const file = files[0]?.path ?? "";
    return [base === "" ? file : isFolder(base) ? `${base}${file}` : base];
  }
  const prefix = base === "" || base.endsWith("/") ? base : `${base}/`;

  return files.map((file) => `${prefix}${file.path}`);
};

/**
 * Where a downloaded file goes on this machine. One file: `out`, or its
 * own name here. A folder's files keep their place under `out` (the
 * folder's own name here by default). Always with `/`: the interface joins.
 */
export const downloadTarget = (remote: string, root: string, out: string | undefined, zone: string) => {
  if (!isFolder(root)) return out ?? lastSegment(remote, zone);
  const base = (out ?? lastSegment(root, zone)).replace(/\/+$/, "");

  return `${base}/${remote.slice(root.length)}`;
};
