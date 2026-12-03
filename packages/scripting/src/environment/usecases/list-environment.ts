import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Effect } from "effect";
import type { Script, ScriptNotFound } from "../../script/domain/script.ts";
import { type EnvEntry, environmentOf } from "../domain/env-entry.ts";
import { EnvironmentRepository } from "../ports/environment-repository.ts";

/**
 * The environment of a script already read: its variables came with it, so
 * only its secrets are fetched.
 */
export const listEnvironment = (
  script: Pick<Script, "id" | "variables">,
): Effect.Effect<
  ReadonlyArray<EnvEntry>,
  ScriptNotFound | RemoteFailure,
  EnvironmentRepository
> =>
  Effect.map(
    Effect.flatMap(EnvironmentRepository, (repository) =>
      repository.listSecrets(script.id),
    ),
    (secrets) => environmentOf(script.variables, secrets),
  );
