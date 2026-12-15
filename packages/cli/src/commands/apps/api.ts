import type * as Mc from "@bunny.net/api-client-effect-magic-containers";
import { Data, Effect } from "effect";
import { call as decodedCall } from "@/catalogue/operation.ts";
import { LegacyFailure } from "@/core/effect/legacy.ts";

export type {
  AppListItem,
  Application,
  ContainerConfigSuggestions,
  ContainerEndpoint,
  ContainerImage,
  ContainerRegistry,
  ContainerTemplate,
  EndpointRequest,
  EnvironmentVariableSuggestion,
  Overview,
  Region,
  RegionSettings,
  VolumeInList,
} from "@bunny.net/api-client-effect-magic-containers";

/** The body under a 2xx the spec's schema refused: the parse issue holds the whole input. */
const refusedBody = (
  failure: unknown,
): { readonly body: unknown } | undefined => {
  if (typeof failure !== "object" || failure === null) return undefined;
  const drift = failure as { _tag?: string; cause?: unknown };
  if (drift._tag !== "ApiDrift") return undefined;
  const cause = drift.cause as
    | { _tag?: string; cause?: { issue?: { actual?: unknown } } }
    | undefined;
  if (cause?._tag !== "BunnyDecodeError") return undefined;
  const issue = cause.cause?.issue;
  return issue && "actual" in issue ? { body: issue.actual } : undefined;
};

// The MC spec marks fields non-null that the live API sends as null, so a refused 2xx body is used as sent, as the old client did.
const call = (id: string, input?: Record<string, unknown>) =>
  decodedCall(id, input).pipe(
    Effect.catchIf(
      (failure) => refusedBody(failure) !== undefined,
      (failure) => Effect.succeed(refusedBody(failure)?.body),
    ),
  );

/** No app answers to the ID: the old commands said so in these words. */
export class AppNotFound extends Data.TaggedError("AppNotFound")<{
  readonly appId: string;
}> {}

interface Page<T> {
  readonly items?: ReadonlyArray<T>;
  readonly cursor?: string | null;
}

/** Every item of a cursor-paged list, a thousand at a time. */
const allPages = <T>(id: string) =>
  Effect.gen(function* () {
    const items: T[] = [];
    let cursor: string | undefined;
    do {
      const page = (yield* call(id, {
        query: { limit: 1000, ...(cursor ? { nextCursor: cursor } : {}) },
      })) as Page<T> | undefined;
      items.push(...(page?.items ?? []));
      const next = page?.cursor ?? undefined;
      if (next === cursor) break;
      cursor = next;
    } while (cursor);
    return items;
  });

const notFound =
  (appId: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.catchIf(
      effect,
      (failure) =>
        typeof failure === "object" &&
        failure !== null &&
        (failure as { _tag?: string })._tag === "ApiRejected" &&
        (failure as { status?: number }).status === 404,
      () => Effect.fail(new AppNotFound({ appId })),
    );

/** `AppNotFound` as the `UserError` the promise workflows always threw for it. */
export const legacyNotFound = <A, E, R>(
  effect: Effect.Effect<A, E | AppNotFound, R>,
) =>
  Effect.catchIf(
    effect,
    (failure): failure is AppNotFound => failure instanceof AppNotFound,
    (failure) =>
      Effect.fail(
        new LegacyFailure({ message: `App ${failure.appId} not found.` }),
      ),
  ) as Effect.Effect<A, Exclude<E, AppNotFound> | LegacyFailure, R>;

export const listApps = () => allPages<Mc.AppListItem>("apps.list");

export const listRegions = () => allPages<Mc.Region>("apps.regions.list");

export const getApp = (appId: string) =>
  call("apps.get", { path: { appId } }).pipe(
    Effect.map((app) => app as Mc.Application),
    notFound(appId),
  );

export const getOverview = (appId: string) =>
  call("apps.overview", { path: { appId } }).pipe(
    Effect.map((overview) => overview as Mc.Overview | undefined),
  );

export const addApp = (body: unknown) =>
  call("apps.add", { body }).pipe(
    Effect.map((created) => created as Mc.AddApplicationResponse | undefined),
  );

export const patchApp = (appId: string, body: unknown) =>
  call("apps.patch", { path: { appId }, body });

export const deleteApp = (appId: string) =>
  call("apps.delete", { path: { appId } });

export const restartApp = (appId: string) =>
  call("apps.restart", { path: { appId } });

export const undeployApp = (appId: string) =>
  call("apps.undeploy", { path: { appId } });

export const deployApp = (appId: string) =>
  call("apps.deploy", { path: { appId } });

export const addContainer = (appId: string, body: unknown) =>
  call("apps.containers.add", { path: { appId }, body });

export const patchContainer = (
  appId: string,
  containerId: string,
  body: unknown,
) => call("apps.containers.patch", { path: { appId, containerId }, body });

export const setEnv = (
  appId: string,
  containerId: string,
  body: Readonly<Record<string, string>>,
) => call("apps.env.set", { path: { appId, containerId }, body });

export const addEndpoint = (
  appId: string,
  containerId: string,
  body: unknown,
) => call("apps.endpoints.add", { path: { appId, containerId }, body });

export const removeEndpoint = (appId: string, endpointId: string) =>
  call("sandbox.endpoints.delete", { path: { appId, endpointId } });

export const getRegionSettings = (appId: string) =>
  call("apps.regions.show", { path: { appId } }).pipe(
    Effect.map((settings) => settings as Mc.RegionSettings | undefined),
  );

export const listVolumes = (appId: string) =>
  call("apps.volumes.list", { path: { appId } }).pipe(
    Effect.map(
      (page) => (page as Page<Mc.VolumeInList> | undefined)?.items ?? [],
    ),
  );

export const removeVolume = (appId: string, volumeId: string) =>
  call("apps.volumes.remove", { path: { appId, volumeId } });

export const listRegistries = () =>
  call("apps.registries.list").pipe(
    Effect.map(
      (page) => (page as Page<Mc.ContainerRegistry> | undefined)?.items ?? [],
    ),
  );

export const getRegistry = (registryId: number) =>
  call("apps.registries.get", { path: { registryId } }).pipe(
    Effect.map((registry) => registry as Mc.ContainerRegistry | undefined),
  );

export const addRegistry = (body: unknown) =>
  call("apps.registries.add", { body }).pipe(
    Effect.map((saved) => saved as Mc.SaveContainerRegistryResult | undefined),
  );

export const configSuggestions = (
  body: Mc.GetContainerConfigSuggestionsRequest,
) =>
  call("apps.registries.suggestions", { body }).pipe(
    Effect.map(
      (suggestions) => suggestions as Mc.ContainerConfigSuggestions | undefined,
    ),
  );

export const listImages = (registryId: string) =>
  call("apps.registries.images", { body: { registryId } }).pipe(
    Effect.map((images) => (images as ReadonlyArray<Mc.ContainerImage>) ?? []),
  );

export const listImageTags = (body: Mc.ListContainerImageTagsPageRequest) =>
  call("apps.registries.tags", { body }).pipe(
    Effect.map(
      (page) => (page as Page<Mc.ContainerImageTag> | undefined)?.items ?? [],
    ),
  );
