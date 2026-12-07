/**
 * Storage: the files of a storage zone and the assets of a project's
 * directory, and the sync that makes the first hold the second. A context
 * of its own, housed in this package beside pull zones: it imports
 * nothing from the scripting model or from the pull-zone context, and
 * they nothing from it; a command joins them.
 *
 * Its words: an **asset** is a file of the project's directory, or its
 * copy in the zone. The ports are `LocalAssets` and `StoredAssets`.
 */
export { STORAGE_REGIONS } from "./adapters/http-stored-assets.ts";
export {
  type RegionCode,
  regionCodeFrom,
  type StorageAccess,
  type ZoneName,
  type ZonePassword,
  zoneNameFrom,
  zonePasswordFrom,
} from "./domain/access.ts";
export {
  type LocalAsset,
  ownsName,
  STORED_DIRECTORIES_LIMIT,
  STORED_ENTRIES_LIMIT,
  type StoredAsset,
} from "./domain/asset.ts";
export {
  type AssetPath,
  type AssetSegment,
  assetPathFrom,
  assetSegmentFrom,
  type SegmentRefusal,
  type ShownName,
} from "./domain/asset-path.ts";
export { StorageEndpoint, storageEndpointFrom } from "./domain/endpoint.ts";
export {
  type EndpointRefusal,
  StorageAnswerUnread,
  StorageEndpointRefused,
  type StorageFailure,
  StorageRefused,
  StorageRegionUnsupported,
  StorageUnreachable,
  StoredListingTooLarge,
  StoredNameRefused,
  ZonePasswordRefused,
} from "./domain/failures.ts";
export {
  AssetChanged,
  AssetLinkRefused,
  AssetNameRefused,
  AssetNotAFile,
  type AssetsDirectory,
  type AssetsFailure,
  AssetsTooMany,
  AssetsUnreadable,
  assetsDirectoryFrom,
  LOCAL_FILES_LIMIT,
} from "./domain/local-failures.ts";
export { type Sha256, sha256From } from "./domain/sha256.ts";
export { folded, type SyncPlan } from "./domain/sync-plan.ts";
export {
  localAssetsLayer,
  type StorageServices,
  storageLayer,
} from "./live.ts";
export { LocalAssets, type LocalAssetsService } from "./ports/local-assets.ts";
export {
  StoredAssets,
  type StoredAssetsService,
} from "./ports/stored-assets.ts";
export {
  carryOutSync,
  type FailedRemoval,
  type FailedUpload,
  type SyncOutcome,
  SyncStopped,
} from "./usecases/carry-out-sync.ts";
export { PlannedSync, planAssets } from "./usecases/plan-assets.ts";
