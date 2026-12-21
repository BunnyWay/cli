/**
 * The storage API's listing entries to `ZoneFile`s. The `Files` port has
 * already turned the wire's `StorageObject` (`ObjectName`, `IsDirectory`,
 * `Length`) into entries; here they get their place in the zone.
 */
import type { ZoneFile } from "./model.ts";

/** A listing entry, as the `Files` port gives it. */
export interface ListedEntry {
  readonly name: string;
  readonly directory: boolean;
  readonly size: number;
  readonly changed?: string;
  readonly checksum?: string;
}

/** An entry of `folder` (`""` or ending in `/`), as a path from the zone's root. */
export const zoneFileFrom = (folder: string, entry: ListedEntry): ZoneFile => ({
  path: `${folder}${entry.name}${entry.directory ? "/" : ""}`,
  directory: entry.directory,
  size: entry.directory ? 0 : entry.size,
  ...(entry.changed !== undefined ? { changed: entry.changed } : {}),
  ...(entry.checksum !== undefined ? { checksum: entry.checksum } : {}),
});

/** Folders first, then by path: how a listing reads. */
export const byPath = (a: ZoneFile, b: ZoneFile) =>
  a.directory !== b.directory ? (a.directory ? -1 : 1) : a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
