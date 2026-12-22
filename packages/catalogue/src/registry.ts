/**
 * The port to bunny.net's container registry (registry.bunny.net), beside
 * `Api` and `Files`.
 *
 * Why a third port, and not a spec: the registry speaks the OCI
 * distribution API (`/v2/_catalog`, `/v2/<repository>/tags/list`) on its
 * own host, with the account key as a basic-auth password for the user
 * `token`, as the released CLI reaches it. No pinned spec describes it, and
 * the generator only takes an API key in a header or the query, and can't
 * keep a repository's slashes in one path parameter, so a hand-written
 * spec fragment would have needed both bent. Repositories are stored under
 * the account's id (`<account id>/<name>`), which comes from `GET /user`
 * (not in the pinned core spec either), sent with the run's credential like
 * `bunny api` sends a request.
 *
 * The registry is in preview, behind a feature flag: an account without it
 * gets 403 or 404, which is `RegistryFailed` saying so.
 *
 * - `registryLive`: over the run's transport (`--verbose` traces it; the
 *   header carrying the key is never printed) and credential.
 *   `BUNNYNET_REGISTRY_URL` points it at another registry (staging), as in
 *   the released CLI.
 * - `registryInMemory`: repositories and tags, for tests.
 */
import { BunnyCredentials } from "@bunny.net/api-client-effect-v4-runtime";
import { Config, Context, Data, Effect, Layer, Option, Redacted } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { type ApiFailure, ApiUnreachable } from "./failures.ts";
import { ClientSettings } from "./operation.ts";
import { sendRaw } from "./raw.ts";

/** The registry's host when nothing says otherwise. */
export const DEFAULT_REGISTRY_HOST = "registry.bunny.net";

/** The user the account key logs in as: the key itself is the password. */
export const REGISTRY_USER = "token";

/** What to say when the account doesn't have the registry. */
export const REGISTRY_PREVIEW_HINT =
  "bunny.net's container registry is in preview, available to accounts with the registry feature enabled. Ask bunny.net support to enable it.";

/** The registry said no, or isn't enabled on this account. */
export class RegistryFailed extends Data.TaggedError("RegistryFailed")<{
  readonly reason: string;
  readonly status?: number;
  readonly hint?: string;
}> {
  override get message() {
    return this.reason;
  }
}

export type RegistryError = RegistryFailed | ApiFailure;

export interface RegistryService {
  /** Where it is: `registry.bunny.net`, what images are named after. */
  readonly host: string;
  /** The account's id, lowercase: every repository is stored under it. */
  readonly namespace: Effect.Effect<string, RegistryError>;
  /** Every repository, as stored (`<namespace>/<name>`). */
  readonly repositories: Effect.Effect<ReadonlyArray<string>, RegistryError>;
  /** A repository's tags, by its stored name. */
  readonly tags: (repository: string) => Effect.Effect<ReadonlyArray<string>, RegistryError>;
}

export class Registry extends Context.Service<Registry, RegistryService>()("@bunny.net/catalogue/Registry") {}

/** `registry.bunny.net`, `https://host:5000/` → its origin and host. */
export const registryEndpoint = (raw: string) => {
  const trimmed = raw.trim();
  const url = URL.parse(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  return url ? { origin: url.origin, host: url.host } : undefined;
};

/** A status from the registry as a failure: an account without the feature gets 403 or 404. */
export const registryStatus = (status: number, host: string, what: string): RegistryFailed => {
  if (status === 403 || status === 404) {
    return new RegistryFailed({
      reason: `bunny.net's container registry isn't enabled on this account (${host} answered ${status} to ${what})`,
      status,
      hint: REGISTRY_PREVIEW_HINT,
    });
  }
  if (status === 401) {
    return new RegistryFailed({
      reason: `${host} refused the API key`,
      status,
      hint: "Check the key with `bunny whoami`, or log in again with `bunny login`.",
    });
  }
  return new RegistryFailed({ reason: `${host} answered ${status} to ${what}`, status });
};

const trimSlashes = (value: string) => {
  let start = 0;
  let end = value.length;
  while (start < end && value[start] === "/") start++;
  while (end > start && value[end - 1] === "/") end--;
  return value.slice(start, end);
};

/** A repository as stored: under the account's id, lowercase, unless it already is. */
export const qualifyRepository = (repository: string, namespace: string) => {
  const repo = trimSlashes(repository).toLowerCase();
  return repo.startsWith(`${namespace}/`) ? repo : `${namespace}/${repo}`;
};

/** A stored repository as people name it: without the account's id. */
export const stripNamespace = (repository: string, namespace: string) =>
  repository.startsWith(`${namespace}/`) ? repository.slice(namespace.length + 1) : repository;

/** The registry over the run's transport and credential. */
export const registryLive: Layer.Layer<Registry, never, HttpClient.HttpClient | BunnyCredentials> = Layer.effect(
  Registry,
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient;
    const credentials = yield* BunnyCredentials;
    const settings = yield* Effect.serviceOption(ClientSettings);
    const configured = yield* Config.option(Config.String("BUNNYNET_REGISTRY_URL")).pipe(
      Effect.orElseSucceed(() => Option.none<string>()),
    );
    const endpoint =
      registryEndpoint(Option.getOrElse(configured, () => DEFAULT_REGISTRY_HOST)) ??
      (registryEndpoint(DEFAULT_REGISTRY_HOST) as { origin: string; host: string });
    const key = credentials.accessKey;
    const authorization = key ? `Basic ${btoa(`${REGISTRY_USER}:${Redacted.value(key)}`)}` : undefined;

    const get = <A>(path: string) =>
      Effect.gen(function* () {
        if (!authorization) {
          return yield* new RegistryFailed({ reason: "The registry takes an API key, not a token" });
        }
        const response = yield* http
          .execute(
            HttpClientRequest.get(`${endpoint.origin}${path}`).pipe(
              HttpClientRequest.setHeaders({ Accept: "application/json", Authorization: authorization }),
            ),
          )
          .pipe(
            Effect.mapError(
              (error) => new ApiUnreachable({ operation: `GET ${endpoint.host}${path}`, reason: error.message }),
            ),
          );
        if (response.status < 200 || response.status >= 300) {
          return yield* registryStatus(response.status, endpoint.host, `GET ${path}`);
        }
        return (yield* response.json.pipe(
          Effect.mapError(
            () =>
              new RegistryFailed({ reason: `${endpoint.host} answered GET ${path} with something that isn't JSON` }),
          ),
        )) as A;
      });

    const namespace = sendRaw({ method: "GET", path: "/user" }).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
      Effect.provideService(BunnyCredentials, credentials),
      (effect) => (Option.isSome(settings) ? Effect.provideService(effect, ClientSettings, settings.value) : effect),
      Effect.flatMap(({ body }) => {
        const account = (body as { readonly AccountId?: unknown } | undefined)?.AccountId;
        return typeof account === "string" && account !== ""
          ? Effect.succeed(account.toLowerCase())
          : Effect.fail(
              new RegistryFailed({
                reason: "The API didn't say which account the key is for, so the registry's namespace is unknown",
                hint: "Check the key with `bunny whoami`.",
              }),
            );
      }),
      Effect.cached,
    );

    return {
      host: endpoint.host,
      namespace: yield* namespace,
      repositories: Effect.map(
        get<{ readonly repositories?: ReadonlyArray<string> }>("/v2/_catalog"),
        (catalog) => catalog.repositories ?? [],
      ),
      tags: (repository) =>
        Effect.map(get<{ readonly tags?: ReadonlyArray<string> | null }>(`/v2/${repository}/tags/list`), (list) => [
          ...(list.tags ?? []),
        ]),
    } satisfies RegistryService;
  }),
);

/**
 * The registry for tests: repositories by stored name, with their tags.
 * `refuse` answers every call with that status (403: not enabled).
 */
export const registryInMemory = (options: {
  readonly namespace?: string;
  readonly repositories?: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly refuse?: number;
  readonly host?: string;
}) => {
  const host = options.host ?? DEFAULT_REGISTRY_HOST;
  const refused = (what: string) =>
    options.refuse === undefined ? Effect.void : Effect.fail(registryStatus(options.refuse, host, what));
  return Layer.succeed(Registry, {
    host,
    namespace: Effect.succeed(options.namespace ?? "account"),
    repositories: Effect.andThen(refused("GET /v2/_catalog"), () =>
      Effect.succeed(Object.keys(options.repositories ?? {})),
    ),
    tags: (repository) =>
      Effect.andThen(refused(`GET /v2/${repository}/tags/list`), () => {
        const tags = options.repositories?.[repository];
        return tags ? Effect.succeed(tags) : Effect.fail(registryStatus(404, host, `GET /v2/${repository}/tags/list`));
      }),
  });
};
