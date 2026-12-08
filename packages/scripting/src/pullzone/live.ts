import {
  type ApiAccess,
  apiClient,
  type CredentialFailure,
} from "@bunny.net/effect-kit/api";
import type { HttpClient } from "@effect/platform";
import { Context, Effect, Layer } from "effect";
import { CoreApi } from "./adapters/core-api.ts";
import { corePullZones } from "./adapters/core-pull-zones.ts";
import { httpPullZoneHostnames } from "./adapters/http-pull-zone-hostnames.ts";
import { PullZoneHostnames } from "./ports/pull-zone-hostnames.ts";
import { PullZones } from "./ports/pull-zones.ts";

/** The ports of the pull-zone context that reach the account. */
export type PullZoneServices = PullZoneHostnames | PullZones;

/**
 * The context's ports over the bunny.net API, both over one client: one
 * credential asked for, once, by whichever port is used first. As with
 * scripting, it is not asked for until then.
 */
export const pullZoneLayer = <R>(
  access: Effect.Effect<ApiAccess, CredentialFailure, R>,
): Layer.Layer<PullZoneServices, never, R | HttpClient.HttpClient> =>
  Layer.effectContext(
    Effect.map(apiClient(CoreApi, access), (core) =>
      Context.make(PullZoneHostnames, httpPullZoneHostnames(core)).pipe(
        Context.add(PullZones, corePullZones(core)),
      ),
    ),
  );
