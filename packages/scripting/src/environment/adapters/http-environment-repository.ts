import {
  type CredentialFailure,
  doneOnAnySuccess,
  readAnswer,
  withApiFailures,
} from "@bunny.net/effect-kit/api";
import { Effect, Redacted, Schema } from "effect";
import { type Compute, OPERATIONS } from "../../script/adapters/compute-api.ts";
import { missingScript } from "../../script/adapters/wire.ts";
import { SecretId } from "../domain/env-entry.ts";
import type { EnvironmentRepositoryService } from "../ports/environment-repository.ts";

// The spec marks both optional; a secret without an id or a name is not one.
const WireSecrets = Schema.Array(
  Schema.Struct({ Id: SecretId, Name: Schema.String }),
);

/** `EnvironmentRepository` over the Compute API. */
export const httpEnvironmentRepository = (
  compute: Compute<CredentialFailure>,
): EnvironmentRepositoryService => ({
  listSecrets: (script) =>
    Effect.gen(function* () {
      const api = yield* compute;
      const answer = yield* withApiFailures(
        api.listSecrets({ path: { id: script } }),
      );
      const secrets = yield* readAnswer(
        WireSecrets,
        OPERATIONS.listSecrets,
        answer.status,
      )(answer.value.Secrets ?? []);
      return secrets.map((secret) => ({ id: secret.Id, name: secret.Name }));
    }).pipe(
      // The spec declares no 404 for this route; the fake API answers one for a script that does not exist, and so, it is assumed, does the API.
      missingScript(script),
    ),

  setVariable: (script, name, value) =>
    Effect.gen(function* () {
      const api = yield* compute;
      yield* doneOnAnySuccess(
        withApiFailures(
          api.setVariable({
            path: { id: script },
            body: { Name: name, DefaultValue: value },
          }),
        ),
      );
    }).pipe(missingScript(script)),

  // The one place a secret's value is unwrapped: the request that sends it.
  setSecret: (script, name, value) =>
    Effect.gen(function* () {
      const api = yield* compute;
      yield* doneOnAnySuccess(
        withApiFailures(
          api.setSecret({
            path: { id: script },
            body: { Name: name, Secret: Redacted.value(value) },
          }),
        ),
      );
    }).pipe(missingScript(script)),

  // A 404 is not turned into a domain error here: see the port.
  removeVariable: (script, variable) =>
    Effect.gen(function* () {
      const api = yield* compute;
      yield* doneOnAnySuccess(
        withApiFailures(
          api.deleteVariable({ path: { id: script, variableId: variable } }),
        ),
      );
    }),

  removeSecret: (script, secret) =>
    Effect.gen(function* () {
      const api = yield* compute;
      yield* doneOnAnySuccess(
        withApiFailures(
          api.deleteSecret({ path: { id: script, secretId: secret } }),
        ),
      );
    }),
});
