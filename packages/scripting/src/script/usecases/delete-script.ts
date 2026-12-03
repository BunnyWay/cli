import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Effect } from "effect";
import type { ScriptId, ScriptNotFound } from "../domain/script.ts";
import { ScriptRepository } from "../ports/script-repository.ts";

/** Delete a script for good. Whoever calls has asked the person first. */
export const deleteScript = (
  id: ScriptId,
): Effect.Effect<void, ScriptNotFound | RemoteFailure, ScriptRepository> =>
  Effect.flatMap(ScriptRepository, (repository) => repository.delete(id));
