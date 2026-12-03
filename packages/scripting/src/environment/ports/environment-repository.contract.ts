import { expect } from "bun:test";
import { defineContract } from "@bunny.net/effect-kit/testing";
import { Effect } from "effect";
import type { ScriptId } from "../../script/domain/script.ts";
import type { ScriptRepositoryService } from "../../script/ports/script-repository.ts";
import type { Secret } from "../domain/env-entry.ts";
import type { EnvironmentRepositoryService } from "./environment-repository.ts";

/** What an `EnvironmentRepository` contract case is handed. */
export interface EnvironmentRepositorySubject {
  readonly repository: EnvironmentRepositoryService;
  /** The scripts of the same account: a write here is read back there, since a script's variables arrive with it. */
  readonly scripts: ScriptRepositoryService;
  /** A script that has secrets, and the secrets it has. */
  readonly withSecrets: {
    readonly script: ScriptId;
    readonly secrets: ReadonlyArray<Secret>;
  };
  /** A script that exists and has none. */
  readonly bare: ScriptId;
  /** An id no script has. */
  readonly missing: ScriptId;
}

export const environmentRepositoryContract =
  defineContract<EnvironmentRepositorySubject>("EnvironmentRepository", {
    "listSecrets returns a script's secrets: ids and names, nothing else": (
      s,
    ) =>
      Effect.gen(function* () {
        expect(s.withSecrets.secrets.length).toBeGreaterThan(0);
        const secrets = yield* s.repository.listSecrets(s.withSecrets.script);
        expect(secrets).toEqual(s.withSecrets.secrets);
        for (const secret of secrets) {
          expect(Object.keys(secret).sort()).toEqual(["id", "name"]);
        }
      }),

    "listSecrets returns nothing for a script that has none": (s) =>
      Effect.gen(function* () {
        expect(yield* s.repository.listSecrets(s.bare)).toEqual([]);
      }),

    "listSecrets fails with ScriptNotFound when no script has the id": (s) =>
      Effect.gen(function* () {
        const failure = yield* Effect.flip(s.repository.listSecrets(s.missing));
        expect(failure._tag).toBe("ScriptNotFound");
        expect(failure).toMatchObject({ id: s.missing });
      }),

    "removeVariable takes that variable away and leaves the others and the secrets":
      (s) =>
        Effect.gen(function* () {
          const { script } = s.withSecrets;
          const before = (yield* s.scripts.get(script)).variables;
          const [gone, ...kept] = before;
          if (gone === undefined) throw new Error("the script has no variable");
          expect(kept.length).toBeGreaterThan(0);
          yield* s.repository.removeVariable(script, gone.id);
          expect((yield* s.scripts.get(script)).variables).toEqual(kept);
          expect(yield* s.repository.listSecrets(script)).toEqual(
            s.withSecrets.secrets,
          );
        }),

    // The seeded account has one secret per script: "and leaves the other secrets" joins this clause when a secret can be set.
    "removeSecret takes that secret away and leaves the variables": (s) =>
      Effect.gen(function* () {
        const { script, secrets } = s.withSecrets;
        const [gone, ...kept] = secrets;
        if (gone === undefined) throw new Error("the script has no secret");
        const variables = (yield* s.scripts.get(script)).variables;
        yield* s.repository.removeSecret(script, gone.id);
        expect(yield* s.repository.listSecrets(script)).toEqual(kept);
        expect((yield* s.scripts.get(script)).variables).toEqual(variables);
      }),

    // No clause for a remove of what the script does not hold: the port promises nothing there, and the two adapters differ (the API's 404; nothing, in memory).
  });
