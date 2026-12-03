import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Context, type Effect, type Redacted } from "effect";
import type {
  ScriptId,
  ScriptNotFound,
  VariableId,
} from "../../script/domain/script.ts";
import type { EnvName, Secret, SecretId } from "../domain/env-entry.ts";

export interface EnvironmentRepositoryService {
  /** The secrets of a script: their names, never their values. */
  readonly listSecrets: (
    script: ScriptId,
  ) => Effect.Effect<ReadonlyArray<Secret>, ScriptNotFound | RemoteFailure>;
  /**
   * Gives the script a variable of that name and value, or the value to the
   * variable it has of that exact spelling. Answers nothing: which of the two
   * happened is not said.
   */
  readonly setVariable: (
    script: ScriptId,
    name: EnvName,
    value: string,
  ) => Effect.Effect<void, ScriptNotFound | RemoteFailure>;
  /** The same for a secret. A variable may hold the same name. */
  readonly setSecret: (
    script: ScriptId,
    name: EnvName,
    value: Redacted.Redacted<string>,
  ) => Effect.Effect<void, ScriptNotFound | RemoteFailure>;
  /**
   * Removes a variable the script holds. Removing one it does not hold is
   * outside what this promises: the API refuses it, and that refusal is
   * handed on as it is. Its error key and field are those of a missing
   * script (read in the raw recordings; the committed fixture masks both, so
   * the fake API is what holds it); only its sentence says which is missing,
   * and no adapter reads a sentence.
   */
  readonly removeVariable: (
    script: ScriptId,
    variable: VariableId,
  ) => Effect.Effect<void, RemoteFailure>;
  /** Removes a secret the script holds, on the same terms. */
  readonly removeSecret: (
    script: ScriptId,
    secret: SecretId,
  ) => Effect.Effect<void, RemoteFailure>;
}

/**
 * The part of a script's environment that does not arrive with the script.
 * Variables are read with the script itself, through `ScriptRepository`.
 */
export class EnvironmentRepository extends Context.Tag(
  "@bunny.net/scripting/EnvironmentRepository",
)<EnvironmentRepository, EnvironmentRepositoryService>() {}
