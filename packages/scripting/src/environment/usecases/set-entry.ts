import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Effect } from "effect";
import type {
  Script,
  ScriptId,
  ScriptNotFound,
} from "../../script/domain/script.ts";
import {
  type EntryToSet,
  type EnvEntry,
  EnvNameConflict,
  heldByOtherKind,
} from "../domain/env-entry.ts";
import { EnvironmentRepository } from "../ports/environment-repository.ts";
import { listEnvironment } from "./list-environment.ts";

/** Send one entry by the route of its kind. */
export const writeEntry = (
  script: ScriptId,
  entry: EntryToSet,
): Effect.Effect<void, ScriptNotFound | RemoteFailure, EnvironmentRepository> =>
  Effect.flatMap(EnvironmentRepository, (repository) =>
    entry.secret
      ? repository.setSecret(script, entry.name, entry.value)
      : repository.setVariable(script, entry.name, entry.value),
  );

/**
 * Set one name on a script whose environment was read: refused when an
 * entry of the other kind holds the name, and sent otherwise. The check is
 * against what was read; an entry made since is the API's to accept, and it
 * does.
 */
export const setEntry = (
  script: ScriptId,
  environment: ReadonlyArray<EnvEntry>,
  entry: EntryToSet,
  /** Told when the check has passed and the write starts. */
  onWrite: Effect.Effect<void> = Effect.void,
): Effect.Effect<
  void,
  EnvNameConflict | ScriptNotFound | RemoteFailure,
  EnvironmentRepository
> => {
  const held = heldByOtherKind(environment, entry.name, entry.secret);
  return held._tag === "Some"
    ? Effect.fail(
        new EnvNameConflict({ name: entry.name, heldAs: held.value._tag }),
      )
    : Effect.zipRight(onWrite, writeEntry(script, entry));
};

/**
 * Set one name on a script already read: its secrets are fetched, the name
 * is checked against the environment, and the entry is sent.
 */
export const setScriptEntry = (
  script: Pick<Script, "id" | "variables">,
  entry: EntryToSet,
  /** Told when the check has passed and the write starts. */
  onWrite: Effect.Effect<void> = Effect.void,
): Effect.Effect<
  void,
  EnvNameConflict | ScriptNotFound | RemoteFailure,
  EnvironmentRepository
> =>
  Effect.flatMap(listEnvironment(script), (environment) =>
    setEntry(script.id, environment, entry, onWrite),
  );
