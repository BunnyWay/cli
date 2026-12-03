import {
  type CredentialFailure,
  readAnswer,
  withApiFailures,
} from "@bunny.net/effect-kit/api";
import { Effect } from "effect";
import { byName, CREATABLE_KINDS, codeOfKind } from "../domain/script.ts";
import type { ScriptRepositoryService } from "../ports/script-repository.ts";
import { type Compute, OPERATIONS } from "./compute-api.ts";
import {
  doneOnAnySuccess,
  listedOf,
  missingScript,
  scriptOf,
  WireScript,
  WireScripts,
} from "./wire.ts";

/** `ScriptRepository` over the Compute API. */
export const httpScriptRepository = (
  compute: Compute<CredentialFailure>,
): ScriptRepositoryService => ({
  list: Effect.gen(function* () {
    const api = yield* compute;
    const answer = yield* withApiFailures(
      api.listScripts({
        query: {
          includeLinkedPullzones: true,
          type: CREATABLE_KINDS.map(codeOfKind),
        },
      }),
    );
    const scripts = yield* readAnswer(
      WireScripts,
      OPERATIONS.listScripts,
      answer.status,
    )(answer.value.Items ?? []);
    return [...listedOf(scripts)].sort(byName);
  }),

  get: (id) =>
    Effect.gen(function* () {
      const api = yield* compute;
      const answer = yield* withApiFailures(api.getScript({ path: { id } }));
      const script = yield* readAnswer(
        WireScript,
        OPERATIONS.getScript,
        answer.status,
      )(answer.value);
      return scriptOf(script);
    }).pipe(missingScript(id)),

  delete: (id) =>
    Effect.gen(function* () {
      const api = yield* compute;
      yield* doneOnAnySuccess(
        withApiFailures(api.deleteScript({ path: { id } })),
      );
    }).pipe(missingScript(id)),
});
