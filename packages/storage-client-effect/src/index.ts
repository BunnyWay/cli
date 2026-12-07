export {
  type Accepted,
  LISTING_LIMIT,
  make,
  type StorageClient,
  type StorageClientOptions,
  type StorageEntry,
} from "./client.ts";
export {
  type DownloadFailure,
  type ListFailure,
  type RemoveFailure,
  StorageClientAnswerUnread,
  type StorageClientFailure,
  StorageClientNotFound,
  StorageClientPathRefused,
  StorageClientRejected,
  StorageClientUnauthorized,
  StorageClientUnreachable,
  type UploadFailure,
} from "./failures.ts";
export { type SegmentRefusal, segmentRefusal, segmentsOf } from "./path.ts";
export { baseOf, regions } from "./regions.ts";
