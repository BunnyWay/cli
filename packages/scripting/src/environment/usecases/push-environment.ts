import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Effect } from "effect";
import type {
  Script,
  ScriptId,
  ScriptNotFound,
} from "../../script/domain/script.ts";
import type { EnvEntry, EnvName } from "../domain/env-entry.ts";
import {
  type FileEntry,
  type PushStep,
  pushPlan,
} from "../domain/push-plan.ts";
import type { EnvironmentRepository } from "../ports/environment-repository.ts";
import { listEnvironment } from "./list-environment.ts";
import { writeEntry } from "./set-entry.ts";

/** What became of one entry of a push. */
export type PushOutcome =
  | {
      readonly _tag: "Created" | "Updated";
      readonly name: EnvName;
      readonly secret: boolean;
    }
  | {
      readonly _tag: "Skipped";
      readonly name: EnvName;
      readonly secret: boolean;
      readonly heldAs: EnvEntry["_tag"];
    }
  | {
      readonly _tag: "Failed";
      readonly name: EnvName;
      readonly secret: boolean;
      /** The failure itself, for whoever words it. It holds no value of the entry. */
      readonly failure: ScriptNotFound | RemoteFailure;
    };

/**
 * Carry out a push plan, one entry after the other in its order. An entry
 * that fails is an outcome and not the end: the rest are still sent, so the
 * push itself never fails.
 */
export const pushEnvironment = (
  script: ScriptId,
  plan: ReadonlyArray<PushStep>,
  /** Told the name of each entry as its write starts. */
  onWrite: (name: EnvName) => Effect.Effect<void> = () => Effect.void,
): Effect.Effect<ReadonlyArray<PushOutcome>, never, EnvironmentRepository> =>
  Effect.forEach(
    plan,
    (step): Effect.Effect<PushOutcome, never, EnvironmentRepository> => {
      if (step._tag === "Skip") {
        const { name, secret, heldAs } = step;
        return Effect.succeed({ _tag: "Skipped", name, secret, heldAs });
      }
      const { entry } = step;
      const { name, secret } = entry;
      return onWrite(name).pipe(
        Effect.zipRight(writeEntry(script, entry)),
        Effect.match({
          onFailure: (failure): PushOutcome => ({
            _tag: "Failed",
            name,
            secret,
            failure,
          }),
          onSuccess: (): PushOutcome => ({
            _tag: step.existing ? "Updated" : "Created",
            name,
            secret,
          }),
        }),
      );
    },
    // One after the other: for two keys of one name the later value is the one that stays.
    { concurrency: 1 },
  );

/**
 * Push entries of a file to a script already read: its secrets are fetched,
 * each entry is planned against the environment, and the plan is carried
 * out. With nothing chosen nothing is asked of the API.
 */
export const pushToScript = (
  script: Pick<Script, "id" | "variables">,
  chosen: ReadonlyArray<FileEntry>,
  /** The keys, as written in the file, of the entries to store as secrets. */
  secretKeys: ReadonlySet<string>,
  /** Told the name of each entry as its write starts. */
  onWrite: (name: EnvName) => Effect.Effect<void> = () => Effect.void,
): Effect.Effect<
  ReadonlyArray<PushOutcome>,
  ScriptNotFound | RemoteFailure,
  EnvironmentRepository
> =>
  chosen.length === 0
    ? Effect.succeed([])
    : Effect.flatMap(listEnvironment(script), (environment) =>
        pushEnvironment(
          script.id,
          pushPlan(chosen, secretKeys, environment),
          onWrite,
        ),
      );
