import {
  type StorageEndpoint,
  StorageEndpointRefused,
  storageEndpointFrom,
} from "@bunny.net/scripting/storage";
import { Effect, Option } from "effect";
import { ApiCredential } from "@/core/effect/credential.ts";

/** The variable that puts one loopback address in place of every storage host, for a run against a fake. */
export const STORAGE_URL_VARIABLE = "BUNNYNET_STORAGE_URL";

/** The variable that gives the API another address, read here only to say which of the two moved it. */
const API_URL_VARIABLE = "BUNNYNET_API_URL";

/**
 * Where storage is reached in this run, or why it may not be.
 *
 * It reads two facts and hands them to the storage context's constructor,
 * which decides (`storageEndpointFrom`): the text of
 * `BUNNYNET_STORAGE_URL`, and whether the API's address was given for
 * this run. An empty variable is unset, for both, as the configuration
 * reads `BUNNYNET_API_URL`.
 *
 * Whether the API's address was given is what `ApiCredential` answers,
 * which is the run's one reading of the configuration: with `--api-key`
 * or `BUNNYNET_API_KEY` a profile's `api_url` is not read, and so does not
 * count here either. That service says an address and not where it came
 * from, so the variable is read again, only to word a refusal: set, the
 * variable moved the API; otherwise a profile did.
 *
 * A profile that does not exist is a refusal with its own reason, so that
 * the storage layer's error stays the one type.
 *
 * The family's layer hands this to the storage context, which asks it when
 * a port is first used; `deploy` also asks it before the login, to refuse
 * there and to say when the override is in effect. The variable is
 * withheld from child processes (`WITHHELD_VARIABLES`).
 */
export const storageEndpoint = (
  environment: () => Readonly<Record<string, string | undefined>> = () =>
    process.env,
): Effect.Effect<StorageEndpoint, StorageEndpointRefused, ApiCredential> =>
  Effect.gen(function* () {
    const credential = yield* ApiCredential;
    const account = yield* Effect.mapError(
      credential.account,
      (missing) =>
        new StorageEndpointRefused({
          reason: { kind: "profile-not-found", profile: missing.profile },
        }),
    );
    const variables = environment();
    const set = (name: string): Option.Option<string> =>
      Option.filter(
        Option.fromNullable(variables[name]),
        (value) => value !== "",
      );
    return yield* storageEndpointFrom({
      override: set(STORAGE_URL_VARIABLE),
      apiElsewhere: Option.map(account.apiUrl, () =>
        Option.isSome(set(API_URL_VARIABLE)) ? "variable" : "profile",
      ),
    });
  });
