/**
 * Which API key a run uses, and where it came from. Highest wins:
 *
 * 1. `--api-key`
 * 2. `BUNNYNET_API_KEY` (and `BUNNYNET_API_URL`)
 * 3. The profile named by `--profile` (or `BUNNYNET_PROFILE`, else `default`)
 *    in the config file (`config-file.ts`), which `bunny login` writes and
 *    the current bunny CLI shares.
 *
 * A named profile that doesn't exist is an error; a missing `default` just
 * means not logged in. The key stays `Redacted` throughout.
 */
import { NotLoggedIn } from "@bunny.net/catalogue";
import { Effect, Option, Redacted } from "effect";
import { optionalEnv, ProfileNotFound, readProfiles, selectedProfile } from "./config-file.ts";
import { apiKeyFlag } from "./settings.ts";

export interface Credential {
  readonly apiKey: Redacted.Redacted<string>;
  readonly baseUrl?: string;
  /** Where the key came from, for `--verbose`: `--api-key`, `BUNNYNET_API_KEY`, `profile default (~/.config/bunnynet.json)`. */
  readonly source: string;
  /** The profile it was read from, when it was. */
  readonly profile?: string;
}

/**
 * Resolve the run's credential. Only called when a command is about to
 * reach the API. `fallback` sits between the environment and the profiles:
 * `bunny deploy` passes the key from the project's env file.
 */
export const resolveCredential = (fallback?: { readonly apiKey: string; readonly source: string }) =>
  Effect.gen(function* () {
    const flagKey = yield* apiKeyFlag;
    const envUrl = yield* optionalEnv("BUNNYNET_API_URL");
    const withUrl = (credential: Credential): Credential => (envUrl ? { ...credential, baseUrl: envUrl } : credential);

    if (Option.isSome(flagKey)) return withUrl({ apiKey: flagKey.value, source: "--api-key" });

    const envKey = (yield* optionalEnv("BUNNYNET_API_KEY")) ?? (yield* optionalEnv("BUNNY_API_KEY"));
    if (envKey) return withUrl({ apiKey: Redacted.make(envKey), source: "BUNNYNET_API_KEY" });

    if (fallback) return withUrl({ apiKey: Redacted.make(fallback.apiKey), source: fallback.source });

    const { profile, named } = yield* selectedProfile;
    const config = yield* readProfiles;
    const entry = config?.profiles[profile];
    if (entry && entry.api_key !== "") {
      const baseUrl = envUrl ?? entry.api_url;

      return {
        apiKey: Redacted.make(entry.api_key),
        ...(baseUrl ? { baseUrl } : {}),
        source: `profile ${profile} (${config?.file})`,
        profile,
      } satisfies Credential;
    }
    if (named && !entry) {
      return yield* new ProfileNotFound({
        profile,
        available: Object.keys(config?.profiles ?? {}),
        ...(config ? { file: config.file } : {}),
      });
    }

    return yield* new NotLoggedIn({});
  });
