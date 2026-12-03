import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Context, type Effect } from "effect";
import type { ScriptId, ScriptNotFound } from "../../script/domain/script.ts";
import type { Secret } from "../domain/env-entry.ts";

export interface EnvironmentRepositoryService {
  /** The secrets of a script: their names, never their values. */
  readonly listSecrets: (
    script: ScriptId,
  ) => Effect.Effect<ReadonlyArray<Secret>, ScriptNotFound | RemoteFailure>;
}

/**
 * The part of a script's environment that does not arrive with the script.
 * Variables are read with the script itself, through `ScriptRepository`.
 */
export class EnvironmentRepository extends Context.Tag(
  "@bunny.net/scripting/EnvironmentRepository",
)<EnvironmentRepository, EnvironmentRepositoryService>() {}
