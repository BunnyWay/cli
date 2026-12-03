import {
  type ApiAccess,
  type CredentialFailure,
  NotLoggedIn,
  ProfileNotFound,
} from "@bunny.net/effect-kit/api";
import { Context, Effect, Layer, Option, Redacted } from "effect";
import { resolveConfig } from "@/config/index.ts";
import type { GlobalArgs } from "@/core/types.ts";
import { fromLegacy } from "./legacy.ts";

/** The account's configuration as resolved for this run. The key is never held as a plain string. */
export interface ResolvedAccount {
  /** None when no key is configured: the run is not logged in. */
  readonly credential: Option.Option<Redacted.Redacted<string>>;
  /** The API base URL, when the environment or the profile overrides it. */
  readonly apiUrl: Option.Option<string>;
  readonly profile: string;
}

export interface ApiCredentialService {
  /**
   * The configuration, resolved once per run however many clients ask.
   * Fails only when the profile named does not exist.
   */
  readonly account: Effect.Effect<ResolvedAccount, ProfileNotFound>;
}

/**
 * Where the account key comes from: `--api-key`, the environment, then the
 * profile, as `resolveConfig` orders them. Never
 * `BunnyCredentials.fromEnv()`, which knows only the environment.
 */
export class ApiCredential extends Context.Tag("@bunny.net/cli/ApiCredential")<
  ApiCredential,
  ApiCredentialService
>() {}

export type CredentialArgs = Pick<GlobalArgs, "profile" | "apiKey" | "verbose">;

/**
 * The credential for one invocation. Nothing is resolved until a command
 * asks, so a command that never calls the API never needs a login.
 */
export const apiCredentialLayer = (
  args: CredentialArgs,
): Layer.Layer<ApiCredential> =>
  Layer.effect(
    ApiCredential,
    Effect.map(
      Effect.cached(
        // The one thing `resolveConfig` throws is that the profile named does not exist.
        Effect.mapError(
          fromLegacy((): ResolvedAccount => {
            const config = resolveConfig(
              args.profile,
              args.apiKey,
              args.verbose,
            );
            return {
              credential:
                config.apiKey === ""
                  ? Option.none()
                  : Option.some(Redacted.make(config.apiKey)),
              apiUrl: Option.fromNullable(config.apiUrl),
              profile: config.profile,
            };
          }),
          () => new ProfileNotFound({ profile: args.profile }),
        ),
      ),
      (account) => ({ account }),
    ),
  );

/**
 * The account key and the host it is sent to, for a client whose API lives
 * at `defaultBaseUrl` unless the configuration overrides it. Fails with
 * `NotLoggedIn` when no key is configured, before any request.
 */
export const accountAccess = (
  defaultBaseUrl: string,
): Effect.Effect<ApiAccess, CredentialFailure, ApiCredential> =>
  Effect.flatMap(
    Effect.flatMap(ApiCredential, (credential) => credential.account),
    (account) =>
      Option.match(account.credential, {
        onNone: () => Effect.fail(new NotLoggedIn()),
        onSome: (credential) =>
          Effect.succeed({
            credential,
            baseUrl: Option.getOrElse(account.apiUrl, () => defaultBaseUrl),
          }),
      }),
  );

/** Where the account-key APIs (Core, Compute) live. */
export const BUNNY_API_URL = "https://api.bunny.net";

/** Fail with `NotLoggedIn` unless a key is configured, or with `ProfileNotFound` when the profile named does not exist. Sends nothing. */
export const requireLogin: Effect.Effect<
  void,
  CredentialFailure,
  ApiCredential
> = Effect.asVoid(accountAccess(BUNNY_API_URL));
