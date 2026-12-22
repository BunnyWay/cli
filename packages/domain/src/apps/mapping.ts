/**
 * From Magic Containers' resources to an app: the anti-corruption layer.
 * API quirks are named here, once:
 *
 * - An app's regions are two lists (`allowedRegionIds`, `requiredRegionIds`),
 *   and what runs in each is only in the overview, keyed by region id.
 * - An endpoint's public port is `exposedPort`.
 * - Variables come as `[{ name, value }]`, a value left out meaning empty;
 *   the API takes them back as one `{ name: value }` object.
 */
import type {
  Application,
  ContainerTemplate,
  EnvironmentVariable,
  Overview,
} from "@bunny.net/api-client-effect-v4-magic-containers";
import { decodeObject } from "../kernel/errors.ts";
import { App, AppContainers, AppEnv, DeployedApp } from "./model/app.ts";
import { AppDeploy, BUNNY, BUNNY_REGISTRY_ID } from "./model/images.ts";

const OBJECT = "App";

/** The parts of a container template an app shows. */
export type ContainerWire = Pick<ContainerTemplate, "id" | "name" | "image" | "endpoints" | "environmentVariables"> &
  Partial<Pick<ContainerTemplate, "imageRegistryId" | "entryPoint">>;

/** The parts of the app it's read from. */
export type AppWire = Pick<
  Application,
  "id" | "name" | "status" | "displayEndpoint" | "regionSettings" | "autoScaling"
> & {
  readonly containerTemplates: ReadonlyArray<ContainerWire>;
};

/** The parts of the overview it adds. */
export type OverviewWire = Pick<Overview, "activeInstances" | "desiredInstances" | "monthlyCost" | "regions">;

const regionsOf = (app: AppWire, overview: OverviewWire | undefined) => {
  const live = new Map((overview?.regions ?? []).map((region) => [region.region ?? "", region]));
  const required = new Set(app.regionSettings.requiredRegionIds);
  // Required regions first, then the others it may run in, each once.
  const ids = [...new Set([...app.regionSettings.requiredRegionIds, ...app.regionSettings.allowedRegionIds])];

  return ids.map((id) => {
    const running = live.get(id);
    return {
      id,
      required: required.has(id),
      ...(running?.instances !== undefined ? { instances: running.instances } : {}),
      ...(running?.status !== undefined ? { status: running.status } : {}),
    };
  });
};

const containerOf = (container: ContainerWire) => ({
  id: container.id,
  name: container.name,
  image: container.image,
  endpoints: container.endpoints.map((endpoint) => ({
    id: endpoint.id,
    name: endpoint.displayName,
    type: endpoint.type,
    host: endpoint.publicHost,
    ssl: endpoint.isSslEnabled === true,
    ports: endpoint.portMappings.map((port) => ({
      ...(typeof port.exposedPort === "number" ? { public: port.exposedPort } : {}),
      container: port.containerPort,
    })),
  })),
  variables: container.environmentVariables.map((variable) => variable.name),
});

/** The app, from the app and, when there is one, its overview. */
export const appFromResources = (app: AppWire, overview: OverviewWire | undefined) => {
  const active = overview?.activeInstances?.indicator;
  const encoded: typeof App.Encoded = {
    id: app.id,
    name: app.name,
    status: app.status,
    ...(app.displayEndpoint?.address ? { address: app.displayEndpoint.address } : {}),
    regions: regionsOf(app, overview),
    ...(app.autoScaling ? { scaling: { min: app.autoScaling.min, max: app.autoScaling.max } } : {}),
    ...(active !== undefined && overview?.desiredInstances !== undefined
      ? { instances: { active, desired: overview.desiredInstances } }
      : {}),
    ...(overview?.monthlyCost !== undefined ? { monthlyCost: overview.monthlyCost } : {}),
    containers: app.containerTemplates.map(containerOf),
  };

  return decodeObject(App, OBJECT, app.id)(encoded);
};

/** A container's variables as the API lists them, by name. */
export const variablesOf = (variables: ReadonlyArray<EnvironmentVariable>): Record<string, string> =>
  Object.fromEntries(variables.map((variable) => [variable.name, variable.value ?? ""]));

/** The body `apps.containers.set-env` takes: every variable the container keeps. */
export const envBody = (variables: Readonly<Record<string, string>>): Record<string, string> => ({ ...variables });

/** A container's variables, as `apps env` shows them. */
export const appEnvFromResources = (
  app: Pick<AppWire, "id" | "name">,
  container: Pick<ContainerWire, "id" | "name">,
  variables: Readonly<Record<string, string>>,
) => {
  const encoded: typeof AppEnv.Encoded = {
    app: { id: app.id, name: app.name },
    container: { id: container.id, name: container.name },
    names: Object.keys(variables).sort(),
    variables: { ...variables },
  };

  return decodeObject(AppEnv, OBJECT, app.id)(encoded);
};

/** Its public address as a URL: a CDN hostname is served over HTTPS. */
const urlOf = (address: string | undefined) =>
  address ? (address.includes("://") ? address : `https://${address}`) : undefined;

/** The container port its first CDN endpoint serves, and where: what bunny.jsonc's `port` is. */
const servedOn = (container: ContainerWire) => {
  const cdn = container.endpoints.find((endpoint) => endpoint.type.toLowerCase() === "cdn");
  const port = cdn?.portMappings[0]?.containerPort;
  return { ...(port !== undefined ? { port } : {}), ...(cdn?.publicHost ? { host: cdn.publicHost } : {}) };
};

/** The command it runs instead of the image's: the entry point's words, then its arguments'. */
export const commandOf = (container: ContainerWire): ReadonlyArray<string> | undefined => {
  const words = [...(container.entryPoint?.commandArray ?? []), ...(container.entryPoint?.argumentsArray ?? [])];
  return words.length > 0 ? words : undefined;
};

/** The app as bunny.jsonc's `apps` section has it: its containers by name, regions and scaling. */
export const deployedAppFromResources = (app: AppWire) => {
  const url = urlOf(app.displayEndpoint?.address);
  const encoded: typeof DeployedApp.Encoded = {
    id: app.id,
    name: app.name,
    status: app.status,
    containers: app.containerTemplates.map((container) => {
      const { port } = servedOn(container);
      const command = commandOf(container);
      return {
        name: container.name,
        image: container.image,
        // bunny.net's registry by the name bunny.jsonc gives it, so a build pushed there compares equal.
        registry: container.imageRegistryId === BUNNY_REGISTRY_ID ? BUNNY : (container.imageRegistryId ?? ""),
        ...(port !== undefined ? { port } : {}),
        ...(command ? { command: [...command] } : {}),
        env: variablesOf(container.environmentVariables),
      };
    }),
    regions: [...app.regionSettings.requiredRegionIds],
    scaling: { min: app.autoScaling?.min ?? 1, max: app.autoScaling?.max ?? app.autoScaling?.min ?? 1 },
    ...(url ? { url } : {}),
  };

  return decodeObject(DeployedApp, OBJECT, app.id)(encoded);
};

/** The app's containers, as `apps containers list` shows them. */
export const containersFromResources = (app: AppWire) => {
  const encoded: typeof AppContainers.Encoded = app.containerTemplates.map((container) => ({
    id: container.id,
    name: container.name,
    image: container.image,
    registry: container.imageRegistryId ?? "",
    ...servedOn(container),
    variables: container.environmentVariables.map((variable) => variable.name),
  }));

  return decodeObject(AppContainers, OBJECT, app.id)(encoded);
};

/** What a deploy did, as `apps deploy` shows it. */
export const appDeployOf = (encoded: typeof AppDeploy.Encoded) =>
  decodeObject(AppDeploy, OBJECT, encoded.app.id)(encoded);
