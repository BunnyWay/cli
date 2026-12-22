/**
 * Magic Containers: apps, their containers, endpoints, volumes, scaling and
 * regions, the container registries they pull from, and log forwarding.
 * Command names follow the current CLI's `bunny apps` where it has one.
 * The app business object adds `apps show`, `apps deploy` (docker build and
 * push, then a rollout) and bunny.jsonc's `apps` section.
 *
 * Owner: the Magic Containers team (see .github/CODEOWNERS).
 * Spec: specs/containers.json (api.bunny.net/mc).
 */
import type { BusinessObject } from "@bunny.net/ir";
import { readLines, readTable } from "./content.ts";
import type { FieldOverlay, ObjectOverlay, ProductOverlay } from "./types.ts";

/** The languages `apps init` writes a Dockerfile for, each with its template: content/apps/dockerfiles. */
const DOCKERFILES = readTable<ReadonlyArray<{ readonly key: string }>>("apps/dockerfiles/languages.jsonc").map(
  (language) => ({ ...language, dockerfile: readLines(`apps/dockerfiles/${language.key}.Dockerfile`) }),
);

/** An app, picked from the account's apps, or the one bunny.jsonc's `apps` section links. */
const appId: BusinessObject["id"] = {
  name: "app",
  schema: "AppId",
  choices: { from: "apps.list", value: "id", title: "{name} ({id})" },
};

/** The bunny.jsonc section a project declares and links its apps in: `"apps": { "api": { "id": "…", "image": "…" } }`. */
const APPS_SECTION = "apps";

const containerField: FieldOverlay = {
  key: "container",
  type: "string",
  description: "The container, by name or id. Default: the app's only container",
};

/** A registry by id, or `bunny` for bunny.net's own (the registry `bunny registry` lists). */
const REGISTRY_PATTERN = { regex: "[0-9]+|bunny", message: "a registry's id (bunny apps registries list), or bunny" };
const APP_NAME = { regex: "[A-Za-z0-9 -]+", message: "an app's name: letters, digits, spaces and '-'" };
const CONTAINER_NAME = {
  regex: "[a-z0-9]([a-z0-9-]{0,48}[a-z0-9])?",
  message: "a container's name: lowercase letters, digits and '-'",
};
/** An image tag, as `apps deploy` and `registry push` take one. */
const TAG = {
  regex: "[A-Za-z0-9_][A-Za-z0-9._-]{0,127}",
  message: "a tag: letters, digits, '.', '_' and '-', at most 128",
};

const IMAGE_OR_DOCKERFILE = {
  when: [
    { field: "image", set: true },
    { field: "dockerfile", set: true },
  ],
  message: "Give an image to run or a Dockerfile to build, not both",
};

const registry: FieldOverlay = {
  key: "registry",
  type: "string",
  pattern: REGISTRY_PATTERN,
  description:
    "The registry the image is pulled through, by id, or bunny. Default: the one connected for the image's host",
};
const regions = (required: boolean): FieldOverlay => ({
  key: "regions",
  type: "list",
  ...(required ? { required } : {}),
  description: "Regions it always runs in, e.g. DE,UK (bunny apps regions list)",
});
const scaling: ReadonlyArray<FieldOverlay> = [
  { key: "min", type: "integer", description: "The fewest instances it runs. Default: 1" },
  { key: "max", type: "integer", description: "The most instances it scales to. Default: its minimum" },
];

/**
 * bunny.jsonc's `apps.<key>.containers.<name>`: the released CLI's
 * per-container config, without probes, volumes and endpoints beyond the
 * one port (set with `apps endpoints` and `apps volumes`).
 */
const containerRecord: FieldOverlay = {
  key: "containers",
  type: "records",
  description: "The app's containers, by name",
  fields: [
    {
      key: "image",
      type: "string",
      toAdd: true,
      description:
        "The image it runs, e.g. ghcr.io/acme/api:v1.2. Needed to add the container; leave it out of one `bunny apps deploy` builds, so deploy doesn't roll a build back",
    },
    {
      key: "registry",
      type: "string",
      pattern: REGISTRY_PATTERN,
      description:
        "The registry it's pulled through and pushed to, by id, or bunny. Default: the one connected for the image's host",
    },
    {
      key: "dockerfile",
      type: "string",
      local: true,
      description: "The Dockerfile `bunny apps deploy` builds it from, relative to bunny.jsonc",
    },
    {
      key: "context",
      type: "string",
      local: true,
      description: "The directory `bunny apps deploy` builds in. Default: .",
    },
    {
      key: "port",
      type: "integer",
      once: true,
      description:
        "The port it listens on, served over HTTPS by a CDN endpoint. Set when it's added (change it with bunny apps endpoints)",
    },
    {
      key: "command",
      type: "list",
      description: 'The command it runs instead of the image\'s, as words: ["node", "server.js"]',
    },
    {
      key: "env",
      type: "map",
      description: "Environment variables by name, set to these values; others the container has are kept",
    },
  ],
};

/**
 * bunny.jsonc's `apps` section manages the app's containers by name, where
 * it runs and how it scales. Containers the app has and bunny.jsonc doesn't
 * are left alone; endpoints beyond each container's port, volumes and probes
 * are the API's to hold, changed with `apps endpoints` and `apps volumes`.
 */
const app: ObjectOverlay = {
  path: ["apps"],
  singular: "app",
  description: "Magic Containers apps",
  id: appId,
  actions: [
    {
      name: "show",
      summary: "Show one app: its status, regions, scaling and cost, and each container with its image and endpoints",
      target: "one",
      readOnly: true,
      handler: "apps.show",
      output: "App",
    },
    // Deploy-only: the generated `apps create` and `apps update` keep the commands and tools.
    {
      name: "create",
      summary: "Create an app with its containers, each served over HTTPS when it has a port, and roll it out",
      target: "none",
      readOnly: false,
      fields: [
        { key: "name", type: "string", required: true, pattern: APP_NAME, description: "App name" },
        { ...containerRecord, required: true },
        regions(true),
        ...scaling,
      ],
      handler: "apps.create",
      output: "DeployedApp",
    },
    {
      name: "update",
      summary: "Add or change an app's containers, regions or scaling, and roll it out once",
      target: "one",
      readOnly: false,
      fields: [containerRecord, regions(false), ...scaling],
      handler: "apps.update",
      output: "DeployedApp",
    },
    {
      name: "deploy",
      summary:
        "Build and push images with docker (or take a prebuilt one), roll the app out to them, and wait until it runs",
      target: "one",
      readOnly: false,
      fields: [
        {
          key: "image",
          type: "string",
          positional: true,
          description: "A prebuilt image to run instead of building one, e.g. ghcr.io/acme/api:v1.2",
        },
        {
          key: "dockerfile",
          type: "string",
          description:
            "The Dockerfile to build for one container. Default: each container's in bunny.jsonc, else Dockerfile",
        },
        {
          key: "context",
          type: "string",
          description:
            "The build context, the directory docker builds in. Default: the container's in bunny.jsonc, else .",
        },
        {
          key: "tag",
          type: "string",
          pattern: TAG,
          description:
            "The new images' tag, the same for every container. Default: <commit>-<unix time>, or the time outside a git repository",
        },
        {
          ...registry,
          description:
            "The registry to push to and pull from, by id (bunny apps registries list), or bunny for bunny.net's. Default: the container's own; for an image, the one connected for its host",
        },
        {
          key: "repository",
          type: "string",
          pattern: { regex: "[a-z0-9]+([._/-][a-z0-9]+)*", message: "a repository path: lowercase, e.g. acme/api" },
          description:
            "Where the build goes on the registry, e.g. acme/api. Default: <registry user>/<app>-<container>",
        },
        {
          ...containerField,
          description:
            "The container to deploy, by name or id. Default: every container bunny.jsonc builds, else the app's only one",
        },
        { ...containerRecord, description: "The containers bunny.jsonc builds (their dockerfile and context)" },
        {
          key: "push",
          type: "boolean",
          default: true,
          description: "Push the builds and roll them out; without, they're only built",
        },
        {
          key: "wait",
          type: "boolean",
          default: true,
          description: "Wait until the app runs the new images; without, it returns once the rollout starts",
        },
      ],
      rules: [
        IMAGE_OR_DOCKERFILE,
        {
          when: [
            { field: "image", set: true },
            { field: "push", equals: false },
          ],
          message: "--no-push is for builds: a prebuilt image is in its registry already",
        },
      ],
      handler: "apps.deploy",
      output: "AppDeploy",
      needs: ["process", "git"],
    },
    {
      name: "init",
      summary:
        "Set up an app here: a Dockerfile for the project's language when it has none, the app in bunny.jsonc, and with --deploy, the app itself",
      target: "none",
      readOnly: false,
      // The released CLI's first-run walkthrough, as questions: each is asked at a terminal when its flag
      // is missing, in this order, and an empty answer skips an optional one.
      fields: [
        {
          key: "image",
          type: "string",
          positional: true,
          description:
            "A prebuilt image to run, e.g. ghcr.io/acme/api:v1. Without one, the app is built from this directory",
          ask: { message: "A prebuilt image to run (leave blank to build this directory)" },
        },
        {
          key: "name",
          type: "string",
          pattern: APP_NAME,
          description: "The app's name, and its entry in bunny.jsonc. Default: the project's, from its manifest",
          ask: { message: "App name (leave blank for the project's)" },
        },
        {
          key: "region",
          type: "string",
          description: "The region it runs in, e.g. DE (bunny apps regions list). Needed for a new entry",
          ask: { message: "Region", choices: { from: "apps.regions.list", value: "id", title: "{name} ({id})" } },
        },
        {
          key: "dockerfile",
          type: "string",
          description:
            "The Dockerfile to build. Default: Dockerfile, written for the project's language when there's none",
        },
        {
          key: "language",
          type: "choice",
          values: DOCKERFILES.map((language) => language.key),
          description: "The language to write a Dockerfile for. Default: the one the project's files show",
        },
        {
          key: "port",
          type: "integer",
          description:
            "The port it listens on, served over HTTPS. Default: the language's (Node.js 3000, Python 8000, Go 8080, ...), or the Dockerfile's EXPOSE",
        },
        {
          key: "container",
          type: "string",
          pattern: CONTAINER_NAME,
          description: "The container's name. Default: the app's, in lowercase",
        },
        {
          ...registry,
          description:
            "Where builds are pushed and pulled from, by id (bunny apps registries list), or bunny for bunny.net's. Default: bunny",
        },
        {
          key: "deploy",
          type: "boolean",
          default: false,
          description:
            "Then create the app and roll it out: built and pushed with docker as `bunny apps deploy` does, or the image given",
          ask: { message: "Deploy it now?", initial: true },
        },
      ],
      rules: [
        IMAGE_OR_DOCKERFILE,
        {
          when: [
            { field: "image", set: true },
            { field: "language", set: true },
          ],
          message: "--language is for the Dockerfile a build needs; a prebuilt image has none",
        },
      ],
      args: { languages: DOCKERFILES },
      handler: "apps.init",
      output: "AppInit",
      link: true,
      needs: ["process", "git", "workspace"],
    },
    {
      name: "console",
      summary:
        "Open a shell in a running container, or run one command there with `-- <command>` and exit with its code",
      target: "one",
      readOnly: false,
      fields: [
        {
          key: "pod",
          type: "string",
          description: "The instance (pod), by name. Default: the only one; picked from a list at a terminal",
        },
        {
          key: "container",
          type: "string",
          description: "The container, by name or id. Default: the pod's only one; picked from a list at a terminal",
        },
        {
          key: "command",
          type: "list",
          positional: true,
          description:
            "A command to run instead of a shell, after `--`: its output on stdout, and the CLI exits with its code. Typed into the container's shell as one line (about 1 KB, no newlines)",
        },
      ],
      handler: "apps.console",
      output: "AppConsole",
      needs: ["terminal"],
      exitCode: "exitCode",
      streams: true,
    },
  ],
  deploy: {
    section: APPS_SECTION,
    order: 6,
    read: "apps.deployed",
    document: "DeployedApp",
    create: "create",
    update: "update",
    name: "name",
    fields: [
      // By name: added, or changed key by key. May hold another entry's output (a database's url), so an
      // entry can wait for objects made later.
      { key: "containers", input: "containers", at: "containers", records: { key: "name" }, late: true },
      { key: "regions", input: "regions", at: "regions" },
      { key: "scaling.min", input: "min", at: "scaling.min" },
      { key: "scaling.max", input: "max", at: "scaling.max" },
    ],
    outputs: { id: "id", name: "name", url: "url" },
  },
};

/**
 * The app's containers. The API has no listing of its own (they're the
 * app's), so `list` reads the app. `add` stands in for the generated
 * command, whose body wants the image cut into name, namespace and tag and
 * a registry id: it takes the image as people write it and adds the
 * container as `bunny deploy` does. `get`, `update` and `remove` stay
 * generated.
 */
const containers: ObjectOverlay = {
  path: ["apps", "containers"],
  singular: "app",
  description: "An app's containers",
  id: appId,
  section: APPS_SECTION,
  replaces: { add: "apps.containers.add" },
  actions: [
    {
      name: "list",
      summary: "List an app's containers: name, image, registry and the ports they're served on",
      target: "one",
      readOnly: true,
      handler: "apps.containers.list",
      output: "AppContainers",
    },
    {
      name: "add",
      summary: "Add a container to an app, served over HTTPS when it has a port, and roll the app out",
      target: "one",
      readOnly: false,
      fields: [
        {
          key: "name",
          type: "string",
          required: true,
          positional: true,
          pattern: CONTAINER_NAME,
          description: "The container's name",
        },
        {
          key: "image",
          type: "string",
          required: true,
          description: "The image it runs, e.g. ghcr.io/acme/worker:v1 or redis:7",
        },
        registry,
        { key: "port", type: "integer", description: "The port it listens on, served over HTTPS by a CDN endpoint" },
        { key: "command", type: "list", description: "The command it runs instead of the image's, as words" },
        { key: "env", type: "map", description: "Environment variables" },
        {
          key: "rollout",
          type: "boolean",
          default: true,
          description: "Roll the app out so the container starts; without, it starts with the next rollout",
        },
      ],
      handler: "apps.containers.add",
      output: "AppContainers",
      secrets: ["containers.env"],
    },
  ],
};

/** The env file `apps env pull` and `push` read and write: the project's own, in the working directory. */
const envFile: FieldOverlay = {
  key: "file",
  type: "string",
  default: ".env",
  description: "The env file, in this directory",
};

const variableName: FieldOverlay = {
  key: "name",
  type: "string",
  required: true,
  positional: true,
  description: "The variable's name",
  pattern: { regex: "[^=\\s]+", message: "A variable's name can't be empty, or hold = or spaces" },
};

/**
 * A container's environment variables, as one setting each. The API only
 * replaces a container's whole list (`apps containers set-env`), so setting
 * or removing one reads the list first and sends it back changed: a handler,
 * like a settings group's, but per variable.
 */
const env: ObjectOverlay = {
  path: ["apps", "env"],
  singular: "app",
  description: "An app's environment variables, per container",
  id: appId,
  section: APPS_SECTION,
  actions: [
    {
      name: "list",
      summary: "List a container's environment variables",
      target: "one",
      readOnly: true,
      fields: [containerField],
      handler: "apps.env.list",
      output: "AppEnv",
      secrets: ["variables"],
    },
    {
      name: "set",
      summary: "Set one of a container's environment variables, keeping the others",
      target: "one",
      readOnly: false,
      fields: [
        variableName,
        { key: "value", type: "string", required: true, positional: true, description: "Its value" },
        containerField,
      ],
      handler: "apps.env.set",
      output: "AppEnv",
      secrets: ["variables"],
    },
    {
      name: "remove",
      summary: "Remove one of a container's environment variables",
      target: "one",
      readOnly: false,
      destructive: true,
      fields: [variableName, containerField],
      handler: "apps.env.remove",
      output: "AppEnv",
      secrets: ["variables"],
    },
    {
      name: "pull",
      summary: "Write a container's environment variables into the project's .env",
      target: "one",
      // It changes nothing on the account, but it writes a file here, so it plans with --dry-run.
      readOnly: false,
      fields: [envFile, containerField],
      needs: ["workspace"],
      handler: "apps.env.pull",
      output: "AppEnvPull",
    },
    {
      name: "push",
      summary: "Set a container's environment variables from the project's .env, and keep the others",
      target: "one",
      readOnly: false,
      fields: [
        envFile,
        containerField,
        { key: "only", type: "list", description: "Push only these names. Default: every variable in the file" },
        {
          key: "replace",
          type: "boolean",
          default: false,
          description: "Make the container's variables exactly the file's: the ones the file doesn't set are removed",
        },
      ],
      rules: [
        {
          when: [
            { field: "only", set: true },
            { field: "replace", equals: true },
          ],
          message: "--replace makes the variables the whole file's; --only picks some of them. Give one",
        },
      ],
      needs: ["workspace"],
      handler: "apps.env.push",
      output: "AppEnvPush",
    },
  ],
};

/** Said wherever the registry is: it's behind a feature flag for now. */
const REGISTRY_PREVIEW = "Preview: available to accounts with the registry feature enabled";

/**
 * bunny.net's own container registry (registry.bunny.net), where `apps
 * deploy` pushes builds by default when an app pulls from it. It isn't
 * public yet: accounts with the registry feature have it, others get a
 * clear "not enabled" from every action. Its API is the OCI distribution
 * API on the registry's own host, with the account key as the password,
 * which no pinned spec describes, so the `Registry` port reaches it
 * (`@bunny.net/catalogue`'s `registry.ts`), not generated commands.
 * Repositories live under the account's id, which people never type.
 */
const registryObject: ObjectOverlay = {
  path: ["registry"],
  singular: "registry",
  description: `bunny.net's container registry: its repositories and tags, and pushing images to it. ${REGISTRY_PREVIEW}`,
  id: { name: "registry", schema: "TextId" },
  actions: [
    {
      name: "list",
      summary: `List the repositories in bunny.net's container registry. ${REGISTRY_PREVIEW}`,
      target: "none",
      readOnly: true,
      handler: "registry.list",
      output: "RegistryRepositories",
    },
    {
      name: "tags",
      summary: `List one repository's tags in bunny.net's container registry. ${REGISTRY_PREVIEW}`,
      target: "none",
      readOnly: true,
      fields: [
        {
          key: "repository",
          type: "string",
          required: true,
          positional: true,
          description: "The repository, as `bunny registry list` shows it, e.g. myapp",
        },
      ],
      handler: "registry.tags",
      output: "RegistryTags",
    },
    {
      name: "push",
      summary: `Push a local image to bunny.net's container registry with docker. ${REGISTRY_PREVIEW}`,
      target: "none",
      readOnly: false,
      fields: [
        {
          key: "image",
          type: "string",
          required: true,
          positional: true,
          description: "The local image to push, e.g. myapp:latest",
        },
        {
          key: "repository",
          type: "string",
          pattern: { regex: "/*[A-Za-z0-9]+([._/-]+[A-Za-z0-9]+)*/*", message: "a repository path, e.g. team/myapp" },
          description: "The repository to push to. Default: the image's name",
        },
        { key: "tag", type: "string", pattern: TAG, description: "The tag to push as. Default: the image's tag" },
      ],
      handler: "registry.push",
      output: "RegistryPush",
      needs: ["process"],
    },
  ],
};

const APPS = "Manage Magic Containers apps: containers, endpoints, volumes, scaling, regions and registries";

export const overlay: ProductOverlay = {
  // `bunny open apps <app>`. The list page's path isn't known yet, so the group has none.
  dashboard: { AppId: "/magic-containers/apps/{id}/overview" },

  undeclaredNulls: [
    // Found by reading every app on a real account (GET /mc/apps, GET /mc/apps/{id}):
    // an app with no endpoint (a sandbox, a worker) has no display endpoint,
    "AppListItem.displayEndpoint",
    "Application.displayEndpoint",
    // an image not yet pulled has no digest,
    "ContainerTemplate.imageDigest",
    // a probe that isn't set is null, and so are the kinds a probe doesn't use,
    "ContainerProbes.liveness",
    "ContainerProbes.readiness",
    "ContainerProbes.startup",
    "ContainerProbe.grpc",
    "ContainerProbe.httpGet",
    "ContainerProbe.tcpSocket",
    "HttpGetProbeResponseDetails.expectedStatusCode",
    // and endpoints leave out what doesn't apply to their type.
    "ContainerEndpoint.isSslEnabled",
    "ContainerEndpoint.pullZoneId",
    "ContainerEndpoint.stickySessions",
    "EndpointListItem.isSslEnabled",
    "EndpointListItem.pullZoneId",
    "EndpointListItem.stickySessions",
    "EndpointPortMapping.exposedPort",
    // An overview's latency has no grade until there's traffic to grade.
    "DoubleStatusIndicator.statusGrade",
  ],

  groups: {
    Applications: { name: "apps", description: APPS },
    AutoscalingSettings: { name: "apps", description: APPS },
    ContainerRegistries: { name: "apps", description: APPS },
    Containers: { name: "apps", description: APPS },
    Endpoints: { name: "apps", description: APPS },
    Limits: { name: "apps", description: APPS },
    Nodes: { name: "apps", description: APPS },
    Pods: { name: "apps", description: APPS },
    Regions: { name: "apps", description: APPS },
    RegionSettings: { name: "apps", description: APPS },
    Volumes: { name: "apps", description: APPS },
    "Log Forwarding": { name: "apps", description: APPS },
  },

  commands: {
    // The app. `apps show` is the business object's: the app with what it's running and where.
    ListApplications: "apps list",
    GetApplication: "apps get",
    AddApplication: "apps create",
    PatchApplication: "apps update",
    UpdateApplication: "apps replace",
    DeleteApplication: "apps delete",
    // The API's deploy rolls out the saved configuration. `apps deploy` is left for building and
    // pushing an image first, as the current CLI's does.
    DeployApplication: "apps rollout",
    UndeployApplication: "apps undeploy",
    RestartApplication: "apps restart",
    GetApplicationOverview: "apps overview",
    GetApplicationStatistics: "apps statistics",
    GetApplicationStatisticsCharts: "apps statistics-charts",
    GetApplicationUsageSummary: "apps usage",
    GetApplicationLogs: "apps logs",
    ListApplicationLogLabels: "apps log-labels",
    GetApplicationLogLabelValues: "apps log-label-values",
    GetApplicationAutoscaling: "apps scaling",
    UpdateApplicationAutoscaling: "apps scale",
    GetLimits: "apps limits",

    // Containers and their endpoints. Variables are the `apps env` business object's.
    AddApplicationContainerTemplate: "apps containers add",
    GetApplicationContainerTemplate: "apps containers get",
    PatchApplicationContainerTemplate: "apps containers update",
    DeleteApplicationContainerTemplate: "apps containers remove",
    SetContainerEnvironmentVariables: "apps containers set-env",
    RecreatePod: "apps pods recreate",
    ListApplicationEndpoints: "apps endpoints list",
    AddApplicationEndpoint: "apps endpoints add",
    UpdateApplicationEndpoint: "apps endpoints update",
    DeleteApplicationEndpoint: "apps endpoints remove",

    ListRegions: "apps regions list",
    GetOptimalBaseRegion: "apps regions optimal",
    GetApplicationRegionSettings: "apps regions show",
    UpdateApplicationRegionSettings: "apps regions set",
    ListNodes: "apps nodes list",
    ListNodesPlain: "apps nodes ips",

    ListVolumes: "apps volumes list",
    UpdateVolume: "apps volumes update",
    DeleteAllVolumeInstances: "apps volumes remove",
    DeleteVolumeInstance: "apps volumes remove-instance",
    DetachVolume: "apps volumes detach",
    SetVolumeMounts: "apps volumes set-mounts",

    ListContainerRegistries: "apps registries list",
    GetContainerRegistry: "apps registries get",
    AddContainerRegistry: "apps registries add",
    UpdateContainerRegistry: "apps registries update",
    DeleteContainerRegistry: "apps registries remove",
    ListContainerImages: "apps registries images",
    ListContainerImageTags: "apps registries tags",
    ListContainerImageTagsPage: "apps registries tags-page",
    FindContainerImage: "apps registries find-image",
    GetContainerImageTagDigest: "apps registries digest",
    GetImageConfig: "apps registries image-config",
    GetContainerConfigSuggestions: "apps registries suggestions",
    SearchForPublicContainerImages: "apps registries search-public",

    // Log forwarding, one configuration per app.
    ListLogForwardingConfigurations: "apps log-forwarding list",
    GetLogForwardingConfiguration: "apps log-forwarding get",
    CreateLogForwardingConfiguration: "apps log-forwarding create",
    UpdateLogForwardingConfiguration: "apps log-forwarding update",
    DeleteLogForwardingConfiguration: "apps log-forwarding remove",
  },

  hidden: [
    // A shell in a running container: a WebSocket session's URL and token. `apps console` asks for it
    // through the Terminal port, which keeps the token to itself; as a command or tool it would hand an
    // agent a shell. The spec gives it no operationId either.
    "POST /apps/{appId}/exec",
    // Not in the published client (@bunny.net/api-client-effect-v4-magic-containers 1.5.202611300846) yet.
    // Unhide, and name it `apps get-by-slug`, once the client has it.
    "GetApplicationBySlug",
  ],

  destructive: [
    // Stops every instance; the app stays, with nothing running.
    "apps.undeploy",
    // PUT: the body replaces the whole app, and what it leaves out is gone.
    "apps.replace",
    // Replaces every variable of the container: one left out is removed.
    "apps.containers.set-env",
    // Replaces the volume's mounts, and kills the pod it names.
    "apps.volumes.set-mounts",
    "apps.volumes.detach",
    "apps.pods.recreate",
  ],

  views: {
    AppListItem: ["id", "name", "status", "displayEndpoint.address"],
    Application: [
      "id",
      "name",
      "status",
      "runtimeType",
      "displayEndpoint.address",
      "regionSettings.requiredRegionIds",
      "autoScaling.min",
      "autoScaling.max",
      "containerTemplates.name",
      "containerTemplates.image",
    ],
    ContainerTemplate: ["id", "name", "image", "imageRegistryId"],
    EndpointListItem: ["id", "displayName", "type", "publicHost", "containerName", "isSslEnabled"],
    Region: ["id", "name", "group", "hasCapacity", "hasAnycastSupport"],
    RegionSettings: ["allowedRegionIds", "requiredRegionIds", "maxAllowedRegions"],
    ContainerRegistry: ["id", "displayName", "hostName", "userName", "isPublic", "isPlatformManaged"],
    VolumeInList: ["id", "name", "size", "totalUsage", "attachedInstancesCount"],
    LogForwardingConfiguration: ["id", "app", "type", "endpoint", "port", "format", "enabled"],
    Overview: ["status", "activeInstances", "desiredInstances", "activeRegions", "monthlyCost"],
  },

  sections: {
    "apps containers": "An app's containers: add, change, remove, and replace their variables",
    "apps endpoints": "Where an app's containers are reached: CDN and Anycast endpoints",
    "apps regions": "Regions apps can run in, and where one app runs",
    "apps volumes": "An app's persistent volumes",
    "apps registries": "Container registries apps pull images from, and the images in them",
    "apps log-forwarding": "Forwarding an app's logs to a syslog or HTTP destination",
    "apps nodes": "The nodes apps run on, and their IP addresses",
    "apps pods": "An app's running instances",
  },

  agentTools: { "apps.list": "List Magic Containers apps, with their status and public address." },

  // A container's variables are a free-form `{ NAME: value }` body, so no field name can mark them.
  withheldBodies: ["apps.containers.set-env"],

  secretFields: [
    // A registry's credentials as sent, and the ends of its password as answered.
    "password",
    "firstPasswordSymbols",
    "lastPasswordSymbols",
    // A log-forwarding destination's token.
    "token",
    // A container's variables, which hold its secrets. `bunny apps env list` shows them on purpose.
    "environmentVariables",
  ],

  // `bunny apps show shop`. App ids have no shape of their own, so an id is told from a name by the list itself.
  idLookups: { AppId: { from: "apps.list", name: "name", value: "id" } },

  objects: [app, env, containers, registryObject],
};
