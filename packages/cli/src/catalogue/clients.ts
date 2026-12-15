import { BunnyCompute } from "@bunny.net/api-client-effect-compute";
import { BunnyCore } from "@bunny.net/api-client-effect-core";
import { BunnyDatabase } from "@bunny.net/api-client-effect-database";
import { BunnyMagicContainers } from "@bunny.net/api-client-effect-magic-containers";
import { apiClient, type CredentialFailure } from "@bunny.net/effect-kit/api";
import type { HttpClient } from "@effect/platform";
import { Context, Effect, Layer } from "effect";
import {
  type ApiCredential,
  accountAccess,
  BUNNY_API_URL,
} from "@/core/effect/credential.ts";
import { edgeLayer } from "@/core/effect/layer.ts";
import type { GlobalArgs } from "@/core/types.ts";

/** The APIs the catalogue calls, each with its generated Effect client and the URL it answers on. */
export type ApiName = "core" | "compute" | "magic-containers" | "database";

const BUILDERS = {
  core: () => apiClient(BunnyCore, accountAccess(BUNNY_API_URL)),
  compute: () => apiClient(BunnyCompute, accountAccess(BUNNY_API_URL)),
  "magic-containers": () =>
    apiClient(BunnyMagicContainers, accountAccess(`${BUNNY_API_URL}/mc`)),
  database: () =>
    apiClient(BunnyDatabase, accountAccess(`${BUNNY_API_URL}/database`)),
} as const;

// `apiClient` answers with the effect that builds the client, so the client is the success of that inner effect.
type Built = {
  readonly [K in ApiName]: ReturnType<
    (typeof BUILDERS)[K]
  > extends Effect.Effect<Effect.Effect<infer S, any>, any, any>
    ? S
    : never;
};

export interface ClientsService {
  /** The client for one API, built on first use and reused for the rest of the run. */
  readonly get: <K extends ApiName>(
    api: K,
  ) => Effect.Effect<Built[K], CredentialFailure>;
}

export class Clients extends Context.Tag("@bunny.net/cli/Clients")<
  Clients,
  ClientsService
>() {}

/** Clients for this run, over the account's credential and the edge's HTTP client. */
export const clientsLayer: Layer.Layer<
  Clients,
  never,
  ApiCredential | HttpClient.HttpClient
> = Layer.effect(
  Clients,
  Effect.gen(function* () {
    const context = yield* Effect.context<
      ApiCredential | HttpClient.HttpClient
    >();
    const cache = new Map<ApiName, Effect.Effect<unknown, CredentialFailure>>();
    return {
      get: <K extends ApiName>(api: K) => {
        let built = cache.get(api);
        if (!built) {
          built = memoized(
            Effect.flatten(
              Effect.provide(
                BUILDERS[api]() as Effect.Effect<
                  Effect.Effect<unknown, CredentialFailure>,
                  never,
                  ApiCredential | HttpClient.HttpClient
                >,
                context,
              ),
            ),
          );
          cache.set(api, built);
        }
        return built as Effect.Effect<Built[K], CredentialFailure>;
      },
    };
  }),
);

// `Effect.cached` builds its memo synchronously; the client itself is built on first use.
const memoized = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.runSync(Effect.cached(effect));

/** A family's layer when its commands call the API through `call()`: the edge, plus the clients. */
export const withClients = (args: GlobalArgs) =>
  Layer.provideMerge(clientsLayer, edgeLayer(args));
