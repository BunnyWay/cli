/**
 * The app's containers (`apps containers list` and `add`), and what adding
 * one takes: the registry serving its image, and the request the API takes
 * for a new container. Creating, updating and deploying an app add
 * containers the same way.
 */
import { CommandInputError, Registry, read, run } from "@bunny.net/catalogue";
import { Effect } from "effect";
import type { AppsContainersAddInput } from "../../generated/inputs.ts";
import { stoppedAt } from "../../kernel/errors.ts";
import type { AppId } from "../../kernel/ids.ts";
import { containersFromResources } from "../mapping.ts";
import { BUNNY, BUNNY_REGISTRY_ID, imageHost, imageParts, registryFor } from "../model/images.ts";
import { readWire } from "./app.ts";

/** `apps containers list`: the app's containers. */
export const listContainers = (id: AppId) => Effect.flatMap(readWire(id), containersFromResources);

/** The registry bunny.net runs (registry.bunny.net): the platform's own record, which has no user of its own. */
export const platformRegistry = Effect.gen(function* () {
  const { items = [] } = yield* read("apps.registries.list", { params: {} });
  const { host } = yield* Registry;
  const found =
    items.find((registry) => registry.isPlatformManaged === true && !registry.userName) ??
    items.find((registry) => registry.hostName?.toLowerCase() === host.toLowerCase());
  return found?.id !== undefined ? String(found.id) : BUNNY_REGISTRY_ID;
});

/** The id of the registry serving an image's host, for an image given without one. */
export const registryServing = (ref: string) =>
  Effect.gen(function* () {
    const { items = [] } = yield* read("apps.registries.list", { params: {} });
    const found = registryFor(items, ref);
    if (found?.id === undefined) {
      return yield* new CommandInputError({
        message: `No registry is connected for ${imageHost(ref) ?? "docker.io"}, where ${ref} is`,
        hint: "Connect one with `bunny apps registries add`, or give its id as registry (bunny apps registries list).",
      });
    }
    return String(found.id);
  });

/** A registry as given (an id, or `bunny`), else the one serving the image's host. */
export const registryOf = (given: string | undefined, image: string) =>
  given === BUNNY ? platformRegistry : given !== undefined ? Effect.succeed(given) : registryServing(image);

/** A container's variables as the API takes them on a new container. */
const variableRows = (env: Readonly<Record<string, string>> | undefined) =>
  Object.entries(env ?? {}).map(([name, value]) => ({ name, value }));

/** The command as the API takes it: the words, and no arguments of the image's left over. */
export const entryPointOf = (command: ReadonlyArray<string>) => ({ commandArray: [...command], argumentsArray: [] });

/** What a new container is: its name, image, registry, command and variables, and the port served over HTTPS. */
interface NewContainer {
  readonly image: string;
  readonly port?: number | undefined;
  readonly command?: ReadonlyArray<string> | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
}

/** One container from an image, served over HTTPS at its port when it has one. */
export const containerRequest = (name: string, container: NewContainer, registry: string) => ({
  name,
  ...imageParts(container.image),
  imageRegistryId: registry,
  imagePullPolicy: "always" as const,
  ...(container.command && container.command.length > 0 ? { entryPoint: entryPointOf(container.command) } : {}),
  environmentVariables: variableRows(container.env),
  endpoints:
    container.port === undefined
      ? []
      : [{ displayName: "cdn", cdn: { isSslEnabled: true, portMappings: [{ containerPort: container.port }] } }],
});

/**
 * `apps containers add`: add one container to the app, and roll it out so
 * it starts. bunny.jsonc isn't changed: it says what `bunny deploy` keeps
 * the app to, and a container it doesn't list is left alone.
 */
export const addContainer = (id: AppId, input: AppsContainersAddInput) =>
  Effect.gen(function* () {
    const app = yield* readWire(id);
    if (app.containerTemplates.some((container) => container.name === input.name)) {
      return yield* new CommandInputError({
        message: `${app.name} already has a container ${input.name}`,
        hint: "Change it with `bunny apps containers update`, or pick another name.",
      });
    }
    const registry = yield* registryOf(input.registry, input.image);
    yield* run("apps.containers.add", { params: { appId: id }, body: containerRequest(input.name, input, registry) });
    if (input.rollout) {
      yield* run("apps.rollout", { params: { appId: id } }).pipe(
        Effect.mapError(
          stoppedAt("Rolling the app out", {
            [`container ${input.name}`]: "added",
            "to start it": `bunny apps rollout ${id}`,
          }),
        ),
      );
    }
    return yield* listContainers(id);
  });
