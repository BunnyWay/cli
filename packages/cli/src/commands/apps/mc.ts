import type * as Mc from "@bunny.net/api-client-effect-magic-containers";
import * as api from "./api.ts";
import { runEffect } from "./bridge.ts";

/** The Magic Containers calls the promise workflows make: live through `runEffect`, faked in tests. */
export interface McApi {
  readonly getApp: (appId: string) => Promise<Mc.Application>;
  readonly addApp: (
    body: unknown,
  ) => Promise<Mc.AddApplicationResponse | undefined>;
  readonly patchApp: (appId: string, body: unknown) => Promise<unknown>;
  readonly deployApp: (appId: string) => Promise<unknown>;
  readonly addContainer: (appId: string, body: unknown) => Promise<unknown>;
  readonly patchContainer: (
    appId: string,
    containerId: string,
    body: unknown,
  ) => Promise<unknown>;
  readonly listRegions: () => Promise<ReadonlyArray<Mc.Region>>;
  readonly listRegistries: () => Promise<ReadonlyArray<Mc.ContainerRegistry>>;
  readonly getRegistry: (
    registryId: number,
  ) => Promise<Mc.ContainerRegistry | undefined>;
  readonly addRegistry: (
    body: unknown,
  ) => Promise<Mc.SaveContainerRegistryResult | undefined>;
  readonly configSuggestions: (
    body: Mc.GetContainerConfigSuggestionsRequest,
  ) => Promise<Mc.ContainerConfigSuggestions | undefined>;
  readonly listImages: (
    registryId: string,
  ) => Promise<ReadonlyArray<Mc.ContainerImage>>;
  readonly listImageTags: (
    body: Mc.ListContainerImageTagsPageRequest,
  ) => Promise<ReadonlyArray<Mc.ContainerImageTag>>;
}

/** The live calls, for code running inside `withLegacy`. */
export const liveMc: McApi = {
  getApp: (appId) => runEffect(api.getApp(appId).pipe(api.legacyNotFound)),
  addApp: (body) => runEffect(api.addApp(body)),
  patchApp: (appId, body) => runEffect(api.patchApp(appId, body)),
  deployApp: (appId) => runEffect(api.deployApp(appId)),
  addContainer: (appId, body) => runEffect(api.addContainer(appId, body)),
  patchContainer: (appId, containerId, body) =>
    runEffect(api.patchContainer(appId, containerId, body)),
  listRegions: () => runEffect(api.listRegions()),
  listRegistries: () => runEffect(api.listRegistries()),
  getRegistry: (registryId) => runEffect(api.getRegistry(registryId)),
  addRegistry: (body) => runEffect(api.addRegistry(body)),
  configSuggestions: (body) => runEffect(api.configSuggestions(body)),
  listImages: (registryId) => runEffect(api.listImages(registryId)),
  listImageTags: (body) => runEffect(api.listImageTags(body)),
};
