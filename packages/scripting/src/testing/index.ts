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
} from "./account.ts";
export {
  createFakeApi,
  DEFAULT_PER_PAGE,
  type FakeApi,
  type Fault,
  FROM_SPEC,
  type LoggedRequest,
  OUTSIDE_ROUTES,
} from "./fake-api/handler.ts";
export * from "./fake-api/seed.ts";
export {
  type MemoryAccount,
  type MemoryStore,
  memoryStore,
} from "./memory/account.ts";
export { memoryEnvironmentRepository } from "./memory/environment-repository.ts";
export { memoryScripting } from "./memory/layer.ts";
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
export { memoryReleaseRepository } from "./memory/release-repository.ts";
export { memoryScriptCode } from "./memory/script-code.ts";
export { memoryScriptRepository } from "./memory/script-repository.ts";
export { memoryStatisticsRepository } from "./memory/statistics-repository.ts";
export {
  MOUNTS,
  type Mount,
  type ScriptingOverFake,
  scriptingOverFake,
  TEST_KEY,
} from "./over-fake.ts";
