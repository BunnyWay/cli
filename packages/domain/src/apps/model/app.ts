/**
 * A Magic Containers app as a person means it: what it runs, where, how it
 * scales and what it costs, and where each container is reached.
 *
 * | Business object | Resources                                                   |
 * | --------------- | ----------------------------------------------------------- |
 * | App             | Application (`apps.get`)                                    |
 * | regions         | its region settings, and the instances live in each region  |
 * | instances, cost | its overview (`apps.overview`): what's running, per month   |
 * | containers      | its container templates, each with its image and endpoints  |
 */
import { Schema } from "effect";
import { AppId } from "../../kernel/ids.ts";

/** One way into a container: a CDN or Anycast endpoint, or a public IP. */
export const Endpoint = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  type: Schema.String,
  /** Where it answers: a hostname, or an address. */
  host: Schema.String,
  ssl: Schema.Boolean,
  /** Public port → the container's port. A CDN endpoint has no public port of its own (it's 443). */
  ports: Schema.Array(Schema.Struct({ public: Schema.optionalKey(Schema.Int), container: Schema.Int })),
});
export type Endpoint = typeof Endpoint.Type;

export const Container = Schema.Struct({
  id: Schema.String,
  name: Schema.NonEmptyString,
  image: Schema.String,
  endpoints: Schema.Array(Endpoint),
  /** The names of its environment variables. Values are `bunny apps env list`'s to show. */
  variables: Schema.Array(Schema.String),
});
export type Container = typeof Container.Type;

/** A region the app may run in, and what runs there now (none when the overview isn't there yet). */
export const AppRegion = Schema.Struct({
  id: Schema.NonEmptyString,
  /** Always has instances, rather than only when traffic calls for it. */
  required: Schema.Boolean,
  instances: Schema.optionalKey(Schema.Int),
  status: Schema.optionalKey(Schema.String),
});
export type AppRegion = typeof AppRegion.Type;

const unique = (values: ReadonlyArray<string>) => new Set(values).size === values.length;

export const App = Schema.Struct({
  id: AppId,
  name: Schema.NonEmptyString,
  status: Schema.String,
  /** Its public address, when it has one. */
  address: Schema.optionalKey(Schema.String),
  regions: Schema.Array(AppRegion),
  scaling: Schema.optionalKey(Schema.Struct({ min: Schema.Int, max: Schema.Int })),
  /** Running now, and wanted. From the overview. */
  instances: Schema.optionalKey(Schema.Struct({ active: Schema.Int, desired: Schema.Int })),
  /** What it costs a month at the current scale, in US dollars. From the overview. */
  monthlyCost: Schema.optionalKey(Schema.Number),
  containers: Schema.Array(Container),
}).check(
  Schema.makeFilter((app) =>
    app.scaling && app.scaling.min > app.scaling.max ? "an app scales to at least its minimum" : undefined,
  ),
  Schema.makeFilter((app) => (unique(app.regions.map((region) => region.id)) ? undefined : "a region is listed twice")),
  Schema.makeFilter((app) =>
    unique(app.containers.map((container) => container.name)) ? undefined : "two containers share a name",
  ),
);
export type App = typeof App.Type;

/** A container's variables: names, for anyone, and values, which agents don't see. */
export const AppEnv = Schema.Struct({
  app: Schema.Struct({ id: AppId, name: Schema.String }),
  container: Schema.Struct({ id: Schema.String, name: Schema.String }),
  names: Schema.Array(Schema.String),
  variables: Schema.Record(Schema.String, Schema.String),
}).check(
  Schema.makeFilter((env) =>
    env.names.length === Object.keys(env.variables).length && env.names.every((name) => name in env.variables)
      ? undefined
      : "names and variables disagree",
  ),
);
export type AppEnv = typeof AppEnv.Type;

/** What `apps env pull` did to the env file: names only, never values. */
export const AppEnvPull = Schema.Struct({
  app: Schema.Struct({ id: AppId, name: Schema.String }),
  container: Schema.Struct({ id: Schema.String, name: Schema.String }),
  file: Schema.String,
  /** Names added to the file, and names whose value changed. The rest were already there as they are. */
  added: Schema.Array(Schema.String),
  changed: Schema.Array(Schema.String),
});
export type AppEnvPull = typeof AppEnvPull.Type;

/** What `apps env push` did to the container's variables: names only, never values. */
export const AppEnvPush = Schema.Struct({
  app: Schema.Struct({ id: AppId, name: Schema.String }),
  container: Schema.Struct({ id: Schema.String, name: Schema.String }),
  file: Schema.String,
  added: Schema.Array(Schema.String),
  changed: Schema.Array(Schema.String),
  /** With `--replace`: the variables the file doesn't set, gone. */
  removed: Schema.Array(Schema.String),
  /** Nothing differed, so nothing was sent (and the container wasn't restarted). */
  unchanged: Schema.Boolean,
});
export type AppEnvPush = typeof AppEnvPush.Type;

/**
 * The container's variables once `apps env push` has set the file's on
 * them: merged (or, with `replace`, the file's alone), and what that adds,
 * changes and removes. Pure, so a dry run and a test see the same diff.
 */
export const pushedVariables = (
  current: Readonly<Record<string, string>>,
  file: ReadonlyArray<readonly [string, string]>,
  replace: boolean,
) => {
  const fromFile = Object.fromEntries(file);
  const next: Record<string, string> = replace ? { ...fromFile } : { ...current, ...fromFile };
  const added = Object.keys(next).filter((name) => !(name in current));
  const changed = Object.keys(next).filter((name) => name in current && current[name] !== next[name]);
  const removed = replace ? Object.keys(current).filter((name) => !(name in next)) : [];

  return { next, added, changed, removed };
};

/**
 * A container of the app, by name or id, or its only one. A pure choice, so
 * the use cases and their tests agree on it: `undefined` with the names to
 * pick from when it can't choose.
 */
export const pickContainer = <C extends { readonly id: string; readonly name: string }>(
  containers: ReadonlyArray<C>,
  wanted: string | undefined,
): { readonly found?: C; readonly problem?: string } => {
  if (wanted !== undefined) {
    const found = containers.find((container) => container.name === wanted || container.id === wanted);
    return found
      ? { found }
      : { problem: `The app has no container "${wanted}". It has: ${containers.map((c) => c.name).join(", ")}` };
  }
  if (containers.length === 1) return { found: containers[0] as C };
  if (containers.length === 0) return { problem: "The app has no containers" };

  return {
    problem: `The app has ${containers.length} containers. Pick one with --container: ${containers.map((c) => c.name).join(", ")}`,
  };
};

/**
 * One container as bunny.jsonc's `apps.<key>.containers.<name>` describes
 * it: its image, the registry it's pulled through, the port its CDN
 * endpoint serves, its command and its variables.
 */
export const DeployedContainer = Schema.Struct({
  name: Schema.NonEmptyString,
  image: Schema.String,
  /** The registry the image is pulled through, by id, or bunny for bunny.net's. */
  registry: Schema.String,
  /** The container port its first CDN endpoint serves, when it has one. */
  port: Schema.optionalKey(Schema.Int),
  /** The command it runs instead of the image's, when it's set. */
  command: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Its variables. Agents don't see them. */
  env: Schema.Record(Schema.String, Schema.String),
});
export type DeployedContainer = typeof DeployedContainer.Type;

/**
 * An app as bunny.jsonc's `apps` section describes it: its containers by
 * name, where it runs and how it scales. What `bunny deploy` compares.
 */
export const DeployedApp = Schema.Struct({
  id: AppId,
  name: Schema.NonEmptyString,
  status: Schema.String,
  containers: Schema.Array(DeployedContainer),
  /** Where it always runs. */
  regions: Schema.Array(Schema.String),
  scaling: Schema.Struct({ min: Schema.Int, max: Schema.Int }),
  /** Its public address, when it has one. */
  url: Schema.optionalKey(Schema.String),
}).check(
  Schema.makeFilter((app) => (app.scaling.min > app.scaling.max ? "an app scales to at least its minimum" : undefined)),
  Schema.makeFilter((app) =>
    unique(app.containers.map((container) => container.name)) ? undefined : "two containers share a name",
  ),
);
export type DeployedApp = typeof DeployedApp.Type;

/** An app's containers, as `apps containers list` shows them. */
export const AppContainer = Schema.Struct({
  id: Schema.String,
  name: Schema.NonEmptyString,
  image: Schema.String,
  /** The registry it's pulled through, by id. */
  registry: Schema.String,
  /** The container port its first CDN endpoint serves, and where. */
  port: Schema.optionalKey(Schema.Int),
  host: Schema.optionalKey(Schema.String),
  /** Its variables' names. `bunny apps env list` shows their values. */
  variables: Schema.Array(Schema.String),
});
export type AppContainer = typeof AppContainer.Type;

export const AppContainers = Schema.Array(AppContainer);
export type AppContainers = typeof AppContainers.Type;
