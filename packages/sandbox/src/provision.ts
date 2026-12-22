import { createMcClient, type McClient } from "./api.ts";
import { SandboxError } from "./errors.ts";
import type { SandboxAuth, SandboxImage } from "./types.ts";

export const WORKPLACE = "/workplace";
export const SSH_PORT = 8023;

const POLL_INTERVAL_MS = 3000;
const PROVISION_TIMEOUT_MS = 120_000;
const PUBLIC_HOST_TIMEOUT_MS = 60_000;
const REGISTRY_RETRIES = 3;
const REGISTRY_RETRY_DELAY_MS = 4000;

interface AppContainer {
  id?: string;
  environmentVariables?: Array<{ name?: string; value?: string }>;
  endpoints?: Array<{
    type?: string;
    publicHost?: string;
    portMappings?: Array<{ containerPort?: number }>;
  }>;
}

interface App {
  id?: string;
  status?: string;
  containerTemplates?: AppContainer[];
}

export function resolveApiKey(auth: SandboxAuth): string {
  const apiKey = auth.apiKey ?? process.env.BUNNYNET_API_KEY;
  if (!apiKey) {
    throw new SandboxError(
      "No API key. Pass { apiKey } or set BUNNYNET_API_KEY.",
    );
  }
  return apiKey;
}

export function mcClient(auth: SandboxAuth): McClient {
  return createMcClient({
    apiKey: resolveApiKey(auth),
    baseUrl: auth.apiUrl,
    onDebug: auth.verbose ? auth.onDebug : undefined,
  });
}

export function extractAnycastHost(app: App): string | null {
  for (const ct of app.containerTemplates ?? []) {
    for (const ep of ct.endpoints ?? []) {
      if (ep.type === "anycast" && ep.publicHost) return ep.publicHost;
    }
  }
  return null;
}

export function extractAgentToken(app: App): string | null {
  for (const ct of app.containerTemplates ?? []) {
    for (const env of ct.environmentVariables ?? []) {
      if (env.name === "AGENT_TOKEN" && env.value) return env.value;
    }
  }
  return null;
}

/** Read the first container template's environment variables into a map. */
export function extractEnv(app: App): Record<string, string> {
  const env: Record<string, string> = {};
  for (const { name, value } of app.containerTemplates?.[0]
    ?.environmentVariables ?? []) {
    if (name) env[name] = value ?? "";
  }
  return env;
}

/**
 * Replace a container template's environment variables with the given map.
 * The MC endpoint is a full replacement, so callers must pass the complete
 * desired set (including reserved keys like AGENT_TOKEN).
 */
export async function setContainerEnv(
  client: McClient,
  appId: string,
  containerId: string,
  env: Record<string, string>,
): Promise<void> {
  await client(
    "PUT",
    `${appPath(appId)}/containers/${encodeURIComponent(containerId)}/env`,
    env,
  );
}

/** Map each CDN-exposed container port to its public host. */
export function extractCdnPorts(app: App): Record<number, string> {
  const ports: Record<number, string> = {};
  for (const ct of app.containerTemplates ?? []) {
    for (const ep of ct.endpoints ?? []) {
      if (ep.type !== "cdn" || !ep.publicHost) continue;
      for (const pm of ep.portMappings ?? []) {
        if (pm.containerPort != null) ports[pm.containerPort] = ep.publicHost;
      }
    }
  }
  return ports;
}

export function firstContainerId(app: App): string | null {
  return app.containerTemplates?.[0]?.id ?? null;
}

/** Split a host:port string into a host and a port, defaulting to SSH_PORT. */
export function splitHost(host: string): { host: string; port: number } {
  if (!host.includes(":")) return { host, port: SSH_PORT };
  const [h, p] = host.split(":") as [string, string];
  return { host: h, port: Number(p) };
}

const appPath = (appId: string) => `/apps/${encodeURIComponent(appId)}`;

export async function getApp(client: McClient, appId: string): Promise<App> {
  const app = await client<App>("GET", appPath(appId));
  if (!app) throw new SandboxError("Failed to fetch app: empty response.");
  return app;
}

export async function deleteApp(
  client: McClient,
  appId: string,
): Promise<void> {
  await client("DELETE", appPath(appId));
}

export async function createApp(
  client: McClient,
  params: {
    name: string;
    region: string;
    agentToken: string;
    volumeSize: number;
    env: Record<string, string>;
    image: SandboxImage;
  },
): Promise<string> {
  const environmentVariables = [
    { name: "AGENT_TOKEN", value: params.agentToken },
    ...Object.entries(params.env).map(([name, value]) => ({ name, value })),
  ];

  const body = {
    name: params.name,
    runtimeType: "shared",
    autoScaling: { min: 1, max: 1 },
    regionSettings: {
      allowedRegionIds: [params.region],
      requiredRegionIds: [params.region],
    },
    volumes: [{ name: "workplace", size: params.volumeSize }],
    containerTemplates: [
      {
        name: "agent",
        imageRegistryId: params.image.registryId,
        imageNamespace: params.image.namespace,
        imageName: params.image.name,
        imageTag: params.image.tag,
        // A pinned digest lets MC skip its flaky create-time registry lookup.
        ...(params.image.digest ? { imageDigest: params.image.digest } : {}),
        imagePullPolicy: "always",
        environmentVariables,
        volumeMounts: [{ name: "workplace", mountPath: WORKPLACE }],
        endpoints: [
          {
            displayName: "ssh",
            anycast: {
              type: "iPv4",
              portMappings: [
                {
                  containerPort: SSH_PORT,
                  exposedPort: SSH_PORT,
                  protocols: ["tcp"],
                },
              ],
            },
          },
        ],
      },
    ],
  };

  const data = await withRegistryRetry(() =>
    client<App>("POST", "/apps", body),
  );

  const appId = data?.id;
  if (!appId) throw new SandboxError("Create returned no app ID.");
  return appId;
}

/** Retry the transient MC registry error, which asks the caller to try again. */
async function withRegistryRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; attempt <= REGISTRY_RETRIES; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (!isRegistryError(err) || attempt === REGISTRY_RETRIES) throw err;
      await sleep(REGISTRY_RETRY_DELAY_MS * attempt);
    }
  }
  // Unreachable: the final attempt always rethrows above.
  throw new SandboxError("Registry retry exhausted.");
}

/** Detect the catch-all MC registry error so it can be retried. */
function isRegistryError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return message.toLowerCase().includes("container registry");
}

export async function waitForSshHost(
  client: McClient,
  appId: string,
  signal?: AbortSignal,
): Promise<string> {
  const deadline = Date.now() + PROVISION_TIMEOUT_MS;
  await sleep(POLL_INTERVAL_MS, signal);
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    const app = await getApp(client, appId);
    if (app.status === "failing" || app.status === "suspended") {
      throw new SandboxError(`Sandbox entered terminal state: ${app.status}`);
    }
    const host = extractAnycastHost(app);
    if (host) return host;
    await sleep(POLL_INTERVAL_MS, signal);
  }
  throw new SandboxError(
    `SSH endpoint was not assigned within ${PROVISION_TIMEOUT_MS / 1000}s`,
  );
}

export async function addCdnEndpoint(
  client: McClient,
  appId: string,
  containerId: string,
  port: number,
  label?: string,
): Promise<string> {
  const displayName = label ?? `port-${port}`;
  // Reuse an endpoint of the same name so retries after a slow host assignment do not conflict.
  const existing = await findEndpointId(client, appId, displayName);
  if (existing) return existing;

  const created = await client<{ id?: string }>(
    "POST",
    `${appPath(appId)}/containers/${encodeURIComponent(containerId)}/endpoints`,
    {
      displayName,
      cdn: {
        isSslEnabled: false,
        portMappings: [{ containerPort: port, protocols: ["Tcp"] }],
      },
    },
  );
  const id = created?.id;
  if (!id) throw new SandboxError("Endpoint creation returned no ID.");
  return id;
}

/** Poll for the endpoint's public host. Returns null if it is not assigned within the window. */
export async function waitForPublicHost(
  client: McClient,
  appId: string,
  endpointId: string,
): Promise<string | null> {
  const deadline = Date.now() + PUBLIC_HOST_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(2000);
    const app = await getApp(client, appId);
    if (app.status === "failing" || app.status === "suspended") {
      throw new SandboxError(`Sandbox entered terminal state: ${app.status}`);
    }
    const items = await listEndpoints(client, appId);
    const found = items.find((e) => e.id === endpointId);
    if (found?.publicHost) return found.publicHost;
  }
  return null;
}

interface Endpoint {
  id?: string;
  type?: string;
  displayName?: string;
  publicHost?: string;
}

async function listEndpoints(
  client: McClient,
  appId: string,
): Promise<Endpoint[]> {
  const page = await client<{ items?: Endpoint[] }>(
    "GET",
    `${appPath(appId)}/endpoints`,
  );
  return page?.items ?? [];
}

/** Find an existing CDN endpoint by display name, returning its ID or null. */
async function findEndpointId(
  client: McClient,
  appId: string,
  displayName: string,
): Promise<string | null> {
  const items = await listEndpoints(client, appId);
  return (
    items.find((e) => e.type === "cdn" && e.displayName === displayName)?.id ??
    null
  );
}

async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  await new Promise((resolve) => setTimeout(resolve, ms));
}
