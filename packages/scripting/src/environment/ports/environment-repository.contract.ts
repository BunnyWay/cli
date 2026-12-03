import { expect } from "bun:test";
import { defineContract } from "@bunny.net/effect-kit/testing";
import { Effect } from "effect";
import type { ScriptId } from "../../script/domain/script.ts";
import type { Secret } from "../domain/env-entry.ts";
import type { EnvironmentRepositoryService } from "./environment-repository.ts";

/** What an `EnvironmentRepository` contract case is handed. */
export interface EnvironmentRepositorySubject {
  readonly repository: EnvironmentRepositoryService;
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
  });
