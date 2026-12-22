/**
 * A storage zone's files. The object itself (its actions, fields, that
 * `upload` reads local files and `download` writes them, that `delete` is
 * destructive) is data in generator/overlay/storage.ts → the IR. What data
 * can't say is here:
 *
 * - `storage.files.list`: a folder's listing, or everything under it.
 * - `storage.files.upload`: a file or a folder's files, each with its SHA-256.
 * - `storage.files.download`: a file, or every file under a folder, with
 *   where each goes locally. The interface writes them (`writes: files`).
 * - `storage.files.remove`: a file, or a folder and everything under it.
 *
 * They go through the `Files` port, which reaches the zone's storage API
 * host with its password; the zone (and so both) is read with the account
 * key. Why these are actions over the port, not generated commands: see
 * docs/architecture.md, "Storage files".
 */
import type { Handlers } from "../kernel/from-ir.ts";
import { DeletedFiles, DownloadedFiles, UploadedFiles, ZoneFiles } from "./model.ts";
import { downloadFiles, listFiles, removeFiles, uploadFiles } from "./usecases.ts";

export * from "./model.ts";
export { downloadFiles, listFiles, removeFiles, uploadFiles } from "./usecases.ts";

export const handlers: Handlers = {
  outputs: { ZoneFiles, UploadedFiles, DownloadedFiles, DeletedFiles },
  actions: {
    "storage.files.list": (_, id, input) => listFiles(id, input),
    "storage.files.upload": (_, id, input) => uploadFiles(id, input),
    "storage.files.download": (_, id, input) => downloadFiles(id, input),
    "storage.files.remove": (_, id, input) => removeFiles(id, input),
  },
};
