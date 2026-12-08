import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Effect } from "effect";
import type { ScriptId } from "../../script/domain/script.ts";
import type { EnvEntry } from "../domain/env-entry.ts";
import { EnvironmentRepository } from "../ports/environment-repository.ts";

/** Remove an entry the script was just read to hold: a variable and a secret go by different routes. */
export const removeEntry = (
  script: ScriptId,
  entry: EnvEntry,
): Effect.Effect<void, RemoteFailure, EnvironmentRepository> =>
  Effect.flatMap(EnvironmentRepository, (repository) =>
    entry._tag === "Secret"
      ? repository.removeSecret(script, entry.id)
      : repository.removeVariable(script, entry.id),
  );
