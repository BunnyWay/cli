// For the one contract run that lives in the CLI: `TemplateSource` on a real `git` and the CLI's own process runner.
export { gitTemplateSource } from "../project/adapters/git-template-source.ts";
export {
  TEMPLATE_FILE,
  type TemplateSourceSubject,
  templateSourceContract,
} from "../project/ports/template-source.contract.ts";
export {
  domainNamed,
  outOfOrder,
  renameOutOfOrder,
  SEEDED,
  SEEDED_ZONES,
  seededAccount,
  seededAttached,
  seededPullZones,
  seededZoneSettings,
} from "./account.ts";
export { assetsDirectoryForTest } from "./assets-directory.ts";
export {
  createFakeApi,
  DEFAULT_PER_PAGE,
  type FakeApi,
  type Fault,
  FROM_SPEC,
  HAND_TYPED,
  type LoggedRequest,
  ZONE_INFERENCES,
} from "./fake-api/handler.ts";
export * from "./fake-api/seed.ts";
export {
  createFakeStorage,
  type FakeStorage,
  type FakeStorageState,
  type FakeStorageZone,
  type FakeStoredFile,
  STORAGE_INFERENCES,
  type StorageFault,
  type StorageLoggedRequest,
  seedStorage,
  sha256Of,
  UNSUPPORTED_REGION,
} from "./fake-api/storage.ts";
export * as MARKED_PULL_ZONE from "./marked-pull-zone.ts";
export * as MARKED_STORAGE_ZONE from "./marked-storage-zone.ts";
export {
  type MemoryAccount,
  type MemoryStore,
  type MemoryZoneSettings,
  type MemoryZonesSettings,
  memoryStore,
} from "./memory/account.ts";
export { memoryEnvironmentRepository } from "./memory/environment-repository.ts";
export { memoryScripting } from "./memory/layer.ts";
export { MemoryAssetTree, memoryLocalAssets } from "./memory/local-assets.ts";
export {
  type MemoryProjectFilesOptions,
  type MemoryTemplates,
  memoryPackageManagers,
  memoryProjectFiles,
  memoryTemplateSource,
  NO_SUCH_REPOSITORY,
} from "./memory/project.ts";
export {
  type MemoryFault,
  type MemoryPullZoneHostnames,
  type MemoryPullZones,
  memoryPullZoneHostnames,
  memoryPullZones,
} from "./memory/pull-zone-hostnames.ts";
export {
  type MemoryPullZonesFault,
  type MemoryPullZonesPort,
  memoryPullZonesPort,
} from "./memory/pull-zones.ts";
export { memoryReleaseRepository } from "./memory/release-repository.ts";
export { memoryScriptCode } from "./memory/script-code.ts";
export { memoryScriptRepository } from "./memory/script-repository.ts";
export { memoryStatisticsRepository } from "./memory/statistics-repository.ts";
export {
  type MemoryStorageZones,
  type MemoryZonesFault,
  memoryStorageZones,
} from "./memory/storage-zones.ts";
export {
  type MemoryStorageFault,
  type MemoryStorageRequest,
  type MemoryStoredAssets,
  type MemoryStoredAssetsOptions,
  memoryStoredAssets,
} from "./memory/stored-assets.ts";
export {
  type AccountOverFake,
  accountOverFake,
  MOUNTS,
  type Mount,
  type PullZonesOverFake,
  pullZonesOverFake,
  type ScriptingOverFake,
  type StorageZonesOverFake,
  scriptingOverFake,
  storageZonesOverFake,
  TEST_KEY,
} from "./over-fake.ts";
export {
  guardedStorage,
  guardedStorageHttp,
  guardedStoredAssets,
  type StoredAssetsOverListener,
  storageEndpointAt,
  storageListener,
  storedAssetsOverListener,
  tracedStorageHttp,
  type ZoneMarkerOverListener,
  zoneMarkerOverListener,
} from "./storage.ts";
