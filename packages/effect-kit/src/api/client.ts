import {
  BunnyCredentials,
  type ClientOptions,
} from "@bunny.net/api-client-effect-runtime";
import type { HttpClient } from "@effect/platform";
import { Effect } from "effect";
import type { ApiAccess } from "./access.ts";
import { settledOnce } from "./settled-once.ts";

/** What every generated client class offers: a way to build its service for one host. */
export interface ClientFactory<Service> {
  readonly make: (
    options?: ClientOptions,
  ) => Effect.Effect<Service, never, HttpClient.HttpClient | BunnyCredentials>;
}

/**
 * A client, as an effect that yields its service. The credential and the
 * host come from `access`, which is not run until the client is first
 * asked for, and its success or its failure is kept for every use after
 * that. So a command that calls no API needs no login, and one that calls
 * it ten times resolves the credential once, also when the ten are
 * concurrent. A use interrupted from outside (a timeout, Ctrl-C) keeps
 * nothing: the next use runs `access` again.
 *
 * Each client is given its own credential: every generated client reads
 * the same `BunnyCredentials` tag, and one layer under two clients would
 * send the account key to a host whose credential is something else.
 *
 * The base URL is always the one from `access`. Nothing is built on a
 * client's `Default` layer, which would send a test's request to the real
 * host.
 */
export const apiClient = <Service, E, R>(
  factory: ClientFactory<Service>,
  access: Effect.Effect<ApiAccess, E, R>,
): Effect.Effect<Effect.Effect<Service, E>, never, R | HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const context = yield* Effect.context<R | HttpClient.HttpClient>();
    const build = Effect.provide(
      Effect.flatMap(access, ({ credential, baseUrl }) =>
        Effect.provideService(factory.make({ baseUrl }), BunnyCredentials, {
          accessKey: credential,
        }),
      ),
      context,
    );
    // Kept once it has settled, and nothing kept of a use that was interrupted: see `settledOnce`.
    return yield* settledOnce(build);
  });
