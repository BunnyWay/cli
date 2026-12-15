import type { Overlay } from "./types.ts";

/**
 * Magic Containers, called by the hand-written `bunny apps` commands. None
 * is generated as a command: each defaults its app to the linked one in
 * `.bunny/app.json` and keeps the flags and JSON documents it always had,
 * and the API's lists are cursor pages the runner does not page through.
 */
export default {
  api: "magic-containers",
  calls: {
    ListApplications: "apps.list",
    AddApplication: "apps.add",
    GetApplication: "apps.get",
    PatchApplication: "apps.patch",
    DeleteApplication: "apps.delete",
    GetApplicationOverview: "apps.overview",
    RestartApplication: "apps.restart",
    UndeployApplication: "apps.undeploy",
    DeployApplication: "apps.deploy",
    AddApplicationContainerTemplate: "apps.containers.add",
    PatchApplicationContainerTemplate: "apps.containers.patch",
    SetContainerEnvironmentVariables: "apps.env.set",
    AddApplicationEndpoint: "apps.endpoints.add",
    // DeleteApplicationEndpoint is named in sandbox.ts; `apps endpoints remove` calls it as `sandbox.endpoints.delete`.
    GetApplicationRegionSettings: "apps.regions.show",
    ListRegions: "apps.regions.list",
    ListVolumes: "apps.volumes.list",
    DeleteAllVolumeInstances: "apps.volumes.remove",
    ListContainerRegistries: "apps.registries.list",
    GetContainerRegistry: "apps.registries.get",
    AddContainerRegistry: "apps.registries.add",
    GetContainerConfigSuggestions: "apps.registries.suggestions",
    ListContainerImages: "apps.registries.images",
    ListContainerImageTagsPage: "apps.registries.tags",
  },
} satisfies Overlay;
