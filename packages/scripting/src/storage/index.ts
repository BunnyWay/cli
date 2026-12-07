/**
 * Storage: the files of a storage zone and the assets of a project's
 * directory, and the sync that makes the first hold the second. A context
 * of its own, housed in this package beside pull zones: it imports
 * nothing from the scripting model or from the pull-zone context, and
 * they nothing from it; a command joins them.
 *
 * Its words: an **asset** is a file of the project's directory, or its
 * copy in the zone; the **marker** is the one file of a zone that says
 * which script its assets were last synced for. The ports are
 * `LocalAssets`, `StoredAssets` and `ZoneMarker`, and `StorageZones`, the
 * account's storage zones, which is the one that speaks to the account's
 * API.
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
  shownName,
} from "./domain/asset-path.ts";
// `judged` is left out on purpose: an assets directory comes from the use case `judgedDirectory`, which has just looked at the machine.
export {
  AssetsDirectory,
  AssetsDirectoryRefused,
  type AssetsDirectoryText,
  assetsDirectoryTextFrom,
  type ComponentKind,
  type DirectoryFacts,
  type DirectoryRefusal,
  type DirectoryTextRefusal,
} from "./domain/assets-directory.ts";
export { StorageEndpoint, storageEndpointFrom } from "./domain/endpoint.ts";
export {
  type EndpointRefusal,
  type MarkerFailure,
  StorageAnswerUnread,
  StorageEndpointRefused,
  type StorageFailure,
  StorageRefused,
  StorageRegionUnsupported,
  StorageUnreachable,
  StoredListingTooLarge,
  StoredNameRefused,
  ZoneMarkedForAnother,
  ZoneMarkerUnreadable,
  ZonePasswordRefused,
} from "./domain/failures.ts";
export {
  AssetChanged,
  AssetLinkRefused,
  AssetNameRefused,
  AssetNotAFile,
  type AssetsFailure,
  AssetsTooMany,
  AssetsUnreadable,
  LOCAL_FILES_LIMIT,
} from "./domain/local-failures.ts";
export {
  type MarkedScript,
  type MarkerStanding,
  markedScriptFrom,
  type SyncStanding,
} from "./domain/marker.ts";
export { type Sha256, sha256From } from "./domain/sha256.ts";
export {
  accessTo,
  BINDING_KEY,
  derivedZoneName,
  type StorageZone,
  type StorageZoneId,
  StorageZoneUnread,
  storageZoneIdFrom,
  type ZoneLack,
  ZoneNameNotDerived,
} from "./domain/storage-zone.ts";
export {
  type ConsentReason,
  folded,
  type SyncPlan,
} from "./domain/sync-plan.ts";
export {
  localAssetsLayer,
  type StorageServices,
  storageLayer,
  storageZonesLayer,
} from "./live.ts";
export { LocalAssets, type LocalAssetsService } from "./ports/local-assets.ts";
export {
  StorageZones,
  type StorageZonesService,
} from "./ports/storage-zones.ts";
export {
  StoredAssets,
  type StoredAssetsService,
} from "./ports/stored-assets.ts";
export { ZoneMarker, type ZoneMarkerService } from "./ports/zone-marker.ts";
export {
  carryOutSync,
  type FailedRemoval,
  type FailedUpload,
  SyncNotConsented,
  type SyncOutcome,
  SyncStopped,
} from "./usecases/carry-out-sync.ts";
export {
  createStorageZone,
  StorageZoneCreatedUnread,
} from "./usecases/create-storage-zone.ts";
export { judgedDirectory } from "./usecases/judged-directory.ts";
export {
  type CreatedZoneWait,
  PlannedSync,
  planCreatedZoneSync,
  planZoneSync,
} from "./usecases/plan-zone-sync.ts";
