/**
 * From Magic Containers' resources to a sandbox: the anti-corruption layer.
 * The quirks, named once:
 *
 * - A sandbox is an app named `<prefix><name>`; other apps aren't sandboxes.
 * - Its SSH address is its Anycast endpoint's `publicHost`, which may carry
 *   the port (`host:8023`); without one, the port is the image's.
 * - Its agent token is its container's `AGENT_TOKEN` variable: never shown,
 *   and kept when the others are replaced.
 * - A public URL is a CDN endpoint, named by `displayName`, its port the
 *   first `containerPort` it maps; the image's own endpoints aren't shown.
 */
import type { Application, EndpointListItem } from "@bunny.net/api-client-effect-v4-magic-containers";
import { Sandbox, type SandboxSpec, SandboxUrls } from "./model.ts";

/** The parts of an app a sandbox is read from. */
export type SandboxAppWire = Pick<Application, "id" | "name" | "status" | "regionSettings" | "containerTemplates">;

/** The sandbox's name, when the app is one. */
export const sandboxNameOf = (appName: string | undefined, spec: SandboxSpec) =>
  appName?.startsWith(spec.prefix) ? appName.slice(spec.prefix.length) : undefined;

/** Its container: the agent, or the app's first. */
export const agentOf = (app: Pick<Application, "containerTemplates">, spec: SandboxSpec) =>
  app.containerTemplates.find((container) => container.name === spec.container) ?? app.containerTemplates[0];

/** Where its SSH server answers, as `host:port`, once assigned. */
export const sshAddressOf = (app: Pick<Application, "containerTemplates">, spec: SandboxSpec) => {
  for (const container of app.containerTemplates) {
    for (const endpoint of container.endpoints ?? []) {
      if (endpoint.type === "anycast" && endpoint.publicHost) {
        return endpoint.publicHost.includes(":") ? endpoint.publicHost : `${endpoint.publicHost}:${spec.sshPort}`;
      }
    }
  }
  return undefined;
};

export const sandboxFrom = (app: SandboxAppWire, spec: SandboxSpec, next?: ReadonlyArray<string>) => {
  const name = sandboxNameOf(app.name, spec) ?? app.name;
  const ssh = sshAddressOf(app, spec);
  const region = app.regionSettings?.requiredRegionIds?.[0] ?? app.regionSettings?.allowedRegionIds?.[0];
  return Sandbox.make({
    name,
    id: app.id,
    ...(app.status ? { status: app.status } : {}),
    ...(region ? { region } : {}),
    ...(ssh ? { ssh } : {}),
    workplace: spec.workplace,
    ...(next ? { next: [...next] } : {}),
  });
};

/** Its variables, `{ name: value }`, a value left out being empty: every one, the token included. */
export const variablesOf = (app: Pick<Application, "containerTemplates">, spec: SandboxSpec) =>
  Object.fromEntries(
    (agentOf(app, spec)?.environmentVariables ?? []).map((variable) => [variable.name, variable.value ?? ""]),
  ) as Record<string, string>;

/** What people see of them: all but the token. */
export const shownVariables = (variables: Readonly<Record<string, string>>, spec: SandboxSpec) =>
  Object.fromEntries(Object.entries(variables).filter(([name]) => name !== spec.tokenVariable));

/** Its public URLs: CDN endpoints, without the image's own. */
export const urlsFrom = (
  sandbox: string,
  endpoints: ReadonlyArray<
    Pick<EndpointListItem, "id" | "displayName" | "type" | "publicHost"> & {
      readonly portMappings: ReadonlyArray<{ readonly containerPort: number }>;
    }
  >,
  spec: SandboxSpec,
) =>
  SandboxUrls.make({
    sandbox,
    urls: endpoints
      .filter((endpoint) => endpoint.type === "cdn" && !spec.hiddenEndpoints.includes(endpoint.displayName))
      .map((endpoint) => {
        const port = endpoint.portMappings[0]?.containerPort;
        return {
          name: endpoint.displayName || endpoint.id,
          ...(typeof port === "number" ? { port } : {}),
          ...(endpoint.publicHost ? { url: `http://${endpoint.publicHost}` } : {}),
        };
      }),
  });
