import { expect } from "bun:test";
import { effectTest } from "@bunny.net/effect-kit/testing";
import { Effect, Option } from "effect";
import { SecretId } from "../../environment/domain/env-entry.ts";
import { EnvironmentRepository } from "../../environment/ports/environment-repository.ts";
import { removeEntry } from "../../environment/usecases/remove-entry.ts";
import { ReleaseRepository } from "../../release/ports/release-repository.ts";
import { ScriptRepository } from "../../script/ports/script-repository.ts";
import { deleteScript } from "../../script/usecases/delete-script.ts";
import { SEEDED, seededAccount } from "../account.ts";
import type { MemoryAccount } from "./account.ts";
import { memoryScripting } from "./layer.ts";

/** The seeded account with another script given a variable and a secret under the ids of alpha's, so that "its own script" can fail. */
const sharedIds = (): MemoryAccount => {
  const account = seededAccount();
  const alpha = account.scripts.find((script) => script.id === SEEDED.alpha);
  const [variable] = alpha?.variables ?? [];
  const [secret] = account.secrets.get(SEEDED.alpha) ?? [];
  if (variable === undefined || secret === undefined) {
    throw new Error("the seeded script holds a variable and a secret");
  }
  return {
    ...account,
    scripts: account.scripts.map((script) =>
      script.id === SEEDED.beta
        ? { ...script, variables: [{ ...variable, name: "BETAS_OWN" }] }
        : script,
    ),
    secrets: new Map(account.secrets).set(SEEDED.beta, [
      { ...secret, name: "BETAS_OWN_SECRET" },
    ]),
  };
};

/**
 * The in-memory ports of one layer are one account: a write through one is
 * read through the others. And what the contracts cannot see from one port:
 * what a delete leaves behind, and which script a remove touches.
 */

effectTest(
  "a script deleted through one port is gone from every port, with what it held",
  () =>
    Effect.gen(function* () {
      yield* deleteScript(SEEDED.alpha);
      const failures = [
        yield* Effect.flip(
          Effect.flatMap(ScriptRepository, (port) => port.get(SEEDED.alpha)),
        ),
        yield* Effect.flip(
          Effect.flatMap(EnvironmentRepository, (port) =>
            port.listSecrets(SEEDED.alpha),
          ),
        ),
        yield* Effect.flip(
          Effect.flatMap(ReleaseRepository, (port) =>
            port.list(SEEDED.alpha, Option.none()),
          ),
        ),
      ];
      expect(failures.map((failure) => failure._tag)).toEqual(
        Array(3).fill("ScriptNotFound"),
      );
      // What another script holds is still there.
      expect(
        (yield* Effect.flatMap(ScriptRepository, (port) =>
          port.get(SEEDED.beta),
        )).id,
      ).toBe(SEEDED.beta);
    }).pipe(Effect.provide(memoryScripting(seededAccount()))),
);

effectTest(
  "an entry removed is removed from its own script and by its own route: a variable through the script, a secret through the secrets",
  () =>
    Effect.gen(function* () {
      const scripts = yield* ScriptRepository;
      const environment = yield* EnvironmentRepository;
      const alpha = yield* scripts.get(SEEDED.alpha);
      const beta = yield* scripts.get(SEEDED.beta);
      const [variable] = alpha.variables;
      const [secret] = yield* environment.listSecrets(SEEDED.alpha);
      if (variable === undefined || secret === undefined) {
        throw new Error("the seeded script holds a variable and a secret");
      }

      yield* removeEntry(SEEDED.alpha, {
        _tag: "Variable",
        id: variable.id,
        name: variable.name,
        value: variable.defaultValue,
      });
      expect((yield* scripts.get(SEEDED.alpha)).variables).toEqual(
        alpha.variables.slice(1),
      );
      expect(yield* environment.listSecrets(SEEDED.alpha)).toEqual([secret]);
      // Another script holds a variable under the same id: it stays.
      expect(beta.variables.map((held) => held.id)).toEqual([variable.id]);
      expect((yield* scripts.get(SEEDED.beta)).variables).toEqual(
        beta.variables,
      );

      yield* removeEntry(SEEDED.alpha, {
        _tag: "Secret",
        id: SecretId.make(secret.id),
        name: secret.name,
      });
      expect(yield* environment.listSecrets(SEEDED.alpha)).toEqual([]);
      expect(
        (yield* environment.listSecrets(SEEDED.beta)).map((held) => held.id),
      ).toEqual([secret.id]);
      expect((yield* scripts.get(SEEDED.alpha)).variables).toEqual(
        alpha.variables.slice(1),
      );
    }).pipe(Effect.provide(memoryScripting(sharedIds()))),
);
