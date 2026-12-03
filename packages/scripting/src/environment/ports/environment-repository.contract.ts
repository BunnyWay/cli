import { expect } from "bun:test";
import { defineContract } from "@bunny.net/effect-kit/testing";
import { Effect, Option, Redacted } from "effect";
import type { ScriptId } from "../../script/domain/script.ts";
import type { ScriptRepositoryService } from "../../script/ports/script-repository.ts";
import { envName, type Secret } from "../domain/env-entry.ts";
import type { EnvironmentRepositoryService } from "./environment-repository.ts";

const VALUE = Redacted.make("a-secret-value");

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

    "removeSecret takes that secret away and leaves the other secrets and the variables":
      (s) =>
        Effect.gen(function* () {
          const { script } = s.withSecrets;
          // The seeded script has one secret: a second is set so that one is left.
          yield* s.repository.setSecret(script, envName("SECOND"), VALUE);
          const [gone, ...kept] = yield* s.repository.listSecrets(script);
          if (gone === undefined) throw new Error("the script has no secret");
          expect(kept.length).toBeGreaterThan(0);
          const variables = (yield* s.scripts.get(script)).variables;
          yield* s.repository.removeSecret(script, gone.id);
          expect(yield* s.repository.listSecrets(script)).toEqual(kept);
          expect((yield* s.scripts.get(script)).variables).toEqual(variables);
        }),

    "setVariable gives the script a variable of that name and value, read back with the script":
      (s) =>
        Effect.gen(function* () {
          const before = (yield* s.scripts.get(s.bare)).variables;
          yield* s.repository.setVariable(s.bare, envName("FRESH"), "one");
          const after = (yield* s.scripts.get(s.bare)).variables;
          expect(after.length).toBe(before.length + 1);
          expect(
            after
              .filter((variable) => variable.name === "FRESH")
              .map((variable) => Option.getOrUndefined(variable.defaultValue)),
          ).toEqual(["one"]);
        }),

    "setVariable twice succeeds twice and leaves one variable, with the second value":
      (s) =>
        Effect.gen(function* () {
          yield* s.repository.setVariable(s.bare, envName("FRESH"), "one");
          yield* s.repository.setVariable(s.bare, envName("FRESH"), "two");
          expect(
            (yield* s.scripts.get(s.bare)).variables
              .filter((variable) => variable.name === "FRESH")
              .map((variable) => Option.getOrUndefined(variable.defaultValue)),
          ).toEqual(["two"]);
        }),

    "setVariable leaves the other variables and the secrets as they were": (
      s,
    ) =>
      Effect.gen(function* () {
        const { script, secrets } = s.withSecrets;
        const before = (yield* s.scripts.get(script)).variables;
        yield* s.repository.setVariable(script, envName("FRESH"), "one");
        const after = (yield* s.scripts.get(script)).variables;
        expect(after.filter((variable) => variable.name !== "FRESH")).toEqual([
          ...before,
        ]);
        expect(yield* s.repository.listSecrets(script)).toEqual(secrets);
      }),

    "setSecret gives the script a secret of that name, and twice leaves one": (
      s,
    ) =>
      Effect.gen(function* () {
        yield* s.repository.setSecret(s.bare, envName("TOKEN"), VALUE);
        yield* s.repository.setSecret(s.bare, envName("TOKEN"), VALUE);
        const secrets = yield* s.repository.listSecrets(s.bare);
        expect(secrets.map((secret) => secret.name)).toEqual(["TOKEN"]);
        expect((yield* s.scripts.get(s.bare)).variables).toEqual([]);
      }),

    // Recorded for a variable; a secret is assumed to be the same.
    "setVariable under another spelling of a stored name makes a second variable and leaves the first":
      (s) =>
        Effect.gen(function* () {
          const { script } = s.withSecrets;
          const before = (yield* s.scripts.get(script)).variables;
          const stored = before.find(
            (variable) => variable.name !== variable.name.toUpperCase(),
          );
          if (stored === undefined) {
            throw new Error("the script has no variable in mixed case");
          }
          yield* s.repository.setVariable(script, envName(stored.name), "new");
          const after = (yield* s.scripts.get(script)).variables;
          expect(after.length).toBe(before.length + 1);
          expect(after.find((one) => one.name === stored.name)).toEqual(stored);
          expect(
            after
              .filter((one) => one.name === stored.name.toUpperCase())
              .map((one) => Option.getOrUndefined(one.defaultValue)),
          ).toEqual(["new"]);
        }),

    "a variable and a secret may hold one name": (s) =>
      Effect.gen(function* () {
        yield* s.repository.setVariable(s.bare, envName("SHARED"), "plain");
        yield* s.repository.setSecret(s.bare, envName("SHARED"), VALUE);
        expect(
          (yield* s.scripts.get(s.bare)).variables.map((one) => one.name),
        ).toEqual(["SHARED"]);
        expect(
          (yield* s.repository.listSecrets(s.bare)).map((one) => one.name),
        ).toEqual(["SHARED"]);
      }),

    "setVariable and setSecret fail with ScriptNotFound when no script has the id":
      (s) =>
        Effect.gen(function* () {
          const failures = [
            yield* Effect.flip(
              s.repository.setVariable(s.missing, envName("A"), "b"),
            ),
            yield* Effect.flip(
              s.repository.setSecret(s.missing, envName("A"), VALUE),
            ),
          ];
          expect(failures.map((failure) => failure._tag)).toEqual([
            "ScriptNotFound",
            "ScriptNotFound",
          ]);
          expect(failures).toMatchObject([
            { id: s.missing },
            { id: s.missing },
          ]);
        }),

    // No clause for a remove of what the script does not hold: the port promises nothing there, and the two adapters differ (the API's 404; nothing, in memory).
  });
