/**
 * What you can do with a storage zone's files, through the `Files` port.
 *
 * The zone is read first (`Storage.readStorageZone`, through the `Api`
 * port with the account key): its name, storage API host and password
 * address the files. A folder recurses by walking its listings. Uploads
 * carry their SHA-256, so the storage API refuses a damaged one.
 */
import { type ApiFailure, CommandInputError, Files, type ZoneAddress } from "@bunny.net/catalogue";
import { Effect, Option } from "effect";
import type {
  StorageFilesDownloadInput,
  StorageFilesListInput,
  StorageFilesRemoveInput,
  StorageFilesUploadInput,
} from "../generated/inputs.ts";
import { notFoundAs, ObjectNotFound } from "../kernel/errors.ts";
import type { StorageZoneId } from "../kernel/ids.ts";
import { hashFile, localPath, Planning, uploadBody } from "../kernel/ports/index.ts";
import * as Storage from "../storage/index.ts";
import { byPath, zoneFileFrom } from "./mapping.ts";
import {
  type DeletedFiles,
  type DownloadedFiles,
  downloadTarget,
  isFolder,
  remotePath,
  type UploadedFiles,
  uploadTargets,
  type ZoneFile,
  type ZoneFiles,
} from "./model.ts";

/** Files at once, either way. */
const CONCURRENCY = 8;

interface Zone {
  readonly ref: { readonly id: StorageZoneId; readonly name: string };
  readonly where: ZoneAddress;
}

const openZone = (id: StorageZoneId) =>
  Effect.map(
    Storage.readStorageZone(id),
    (zone): Zone => ({
      ref: { id: zone.id, name: zone.name },
      where: Storage.zoneAddress(zone),
    }),
  );

const checked = (given: string) => {
  const result = remotePath(given);
  return "problem" in result
    ? Effect.fail(new CommandInputError({ message: result.problem }))
    : Effect.succeed(result.path);
};

/** `a/b` or `a/b/` → `a/b/`; `""` stays the root. */
const asFolder = (path: string) => (path === "" || path.endsWith("/") ? path : `${path}/`);

/** What's in `folder`, and under it when `recursive`. A name with `.`/`..` in it is refused, never followed. */
const walk = (
  where: ZoneAddress,
  folder: string,
  recursive: boolean,
): Effect.Effect<ReadonlyArray<ZoneFile>, ApiFailure | CommandInputError, Files> =>
  Effect.gen(function* () {
    const files = yield* Files;
    const entries = (yield* files.list(where, folder)).map((entry) => zoneFileFrom(folder, entry));
    for (const entry of entries) yield* checked(entry.path);
    if (!recursive) return entries;
    const deeper = yield* Effect.forEach(
      entries.filter((entry) => entry.directory),
      (entry) => walk(where, entry.path, true),
      { concurrency: CONCURRENCY },
    );

    return [...entries, ...deeper.flat()];
  });

export const listFiles = (id: StorageZoneId, input: StorageFilesListInput) =>
  Effect.gen(function* () {
    const zone = yield* openZone(id);
    const folder = asFolder(yield* checked(input.path ?? ""));
    const files = yield* walk(zone.where, folder, input.recursive);

    return { zone: zone.ref, folder, recursive: input.recursive, files: [...files].sort(byPath) } satisfies ZoneFiles;
  });

export const uploadFiles = (id: StorageZoneId, input: StorageFilesUploadInput) =>
  Effect.gen(function* () {
    const folder = input.dir !== undefined;
    // Listed, not read: each file is read when its turn comes, hashed and sent as it's read.
    const local = input.dir
      ? input.dir.files.map((file) => ({
          path: file.path,
          size: file.size,
          from: localPath(input.dir?.path ?? ".", file.path),
        }))
      : input.file
        ? [{ path: input.file.name, size: input.file.size, from: input.file.path }]
        : [];
    if (local.length === 0) return yield* new CommandInputError({ message: "Nothing to upload: the folder is empty" });
    const zone = yield* openZone(id);
    const targets = yield* Effect.forEach(uploadTargets(local, folder, input.to), checked);
    const files = yield* Files;
    const planning = (yield* Planning) !== undefined;
    const sent = yield* Effect.forEach(
      local,
      (file, index) =>
        Effect.gen(function* () {
          const path = targets[index] as string;
          // A dry run reads nothing: no hash, and a body that's never run.
          const hash = planning ? undefined : yield* hashFile(file.from);
          yield* files.put(zone.where, path, yield* uploadBody(file.from, file.size), hash);
          return { path, size: file.size, ...(hash ? { sha256: hash } : {}) };
        }),
      { concurrency: CONCURRENCY },
    );

    return { zone: zone.ref, files: sent } satisfies UploadedFiles;
  });

export const downloadFiles = (id: StorageZoneId, input: StorageFilesDownloadInput) =>
  Effect.gen(function* () {
    const zone = yield* openZone(id);
    const root = yield* checked(input.path);
    const files = yield* Files;
    const remotes = isFolder(root)
      ? (yield* walk(zone.where, root, true)).filter((entry) => !entry.directory).map((entry) => entry.path)
      : [root];
    if (remotes.length === 0) {
      return yield* new ObjectNotFound({ object: "Folder", id: root, reason: "nothing is in it" });
    }
    const fetched = yield* Effect.forEach(
      [...remotes].sort(),
      (remote) =>
        Effect.gen(function* () {
          const bytes = yield* files.get(zone.where, remote);
          if (Option.isNone(bytes)) return yield* new ObjectNotFound({ object: "File", id: remote });
          return {
            path: downloadTarget(remote, root, input.out, zone.ref.name),
            remote,
            size: bytes.value.length,
            bytes: bytes.value,
          };
        }),
      { concurrency: CONCURRENCY },
    );

    return { zone: zone.ref, files: fetched } satisfies DownloadedFiles;
  });

export const removeFiles = (id: StorageZoneId, input: StorageFilesRemoveInput) =>
  Effect.gen(function* () {
    const zone = yield* openZone(id);
    const path = yield* checked(input.path);
    if (path === "")
      return yield* new CommandInputError({ message: "Name a file or folder: this doesn't empty a whole zone" });
    const files = yield* Files;
    yield* files.remove(zone.where, path).pipe(notFoundAs(isFolder(path) ? "Folder" : "File", path));

    return { zone: zone.ref, deleted: path, directory: isFolder(path) } satisfies DeletedFiles;
  });
