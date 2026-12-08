import {
  type ApiAccess,
  apiClient,
  type CredentialFailure,
} from "@bunny.net/effect-kit/api";
import type { HttpClient } from "@effect/platform";
import { Effect, Layer } from "effect";
import { CoreApi } from "./adapters/core-api.ts";
import { httpPullZoneHostnames } from "./adapters/http-pull-zone-hostnames.ts";
import { PullZoneHostnames } from "./ports/pull-zone-hostnames.ts";

/** The ports of the pull-zone context that reach the account. */
export type PullZoneServices = PullZoneHostnames;

/** The context's ports over the bunny.net API. As with scripting, the credential is not asked for until a port is first used. */
export const pullZoneLayer = <R>(
  access: Effect.Effect<ApiAccess, CredentialFailure, R>,
): Layer.Layer<PullZoneServices, never, R | HttpClient.HttpClient> =>
  Layer.effect(
    PullZoneHostnames,
    Effect.map(apiClient(CoreApi, access), httpPullZoneHostnames),
  );
