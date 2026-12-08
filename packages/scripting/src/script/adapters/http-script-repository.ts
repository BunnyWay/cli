import { CreateEdgeScriptEndpointAddScriptResponseStatus201 } from "@bunny.net/api-client-effect-compute";
import {
  type CredentialFailure,
  doneOnAnySuccess,
  readAnswer,
  undeclaredSuccessBody,
  withApiFailures,
} from "@bunny.net/effect-kit/api";
import { Effect, Option } from "effect";
import {
  byName,
  CREATABLE_KINDS,
  codeOfKind,
  ScriptCreationUnread,
} from "../domain/script.ts";
import type { ScriptRepositoryService } from "../ports/script-repository.ts";
import { type Compute, OPERATIONS } from "./compute-api.ts";
import {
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

  create: (script) =>
    Effect.gen(function* () {
      const api = yield* compute;
      const answer = yield* withApiFailures(
        api.createScript({
          body: {
            Name: script.name,
            ScriptType: codeOfKind(script.kind),
            CreateLinkedPullZone: Option.isSome(script.pullZone),
            ...Option.match(
              Option.flatMap(script.pullZone, ({ name }) => name),
              {
                onNone: () => ({}),
                onSome: (name) => ({ LinkedPullZoneName: name }),
              },
            ),
          },
        }),
      ).pipe(
        // A script sent under a success status the spec does not declare is read all the same: its body is decoded as the declared answer is.
        Effect.catchIf(
          (failure) => Option.isSome(undeclaredSuccessBody(failure)),
          (failure) => {
            const status = "status" in failure ? failure.status : 0;
            return Effect.map(
              readAnswer(
                CreateEdgeScriptEndpointAddScriptResponseStatus201,
                OPERATIONS.createScript,
                status,
              )(Option.getOrUndefined(undeclaredSuccessBody(failure))),
              (value) => ({ status, value }),
            );
          },
        ),
      );
      return scriptOf(
        yield* readAnswer(
          WireScript,
          OPERATIONS.createScript,
          answer.status,
        )(answer.value),
      );
    }).pipe(
      // The API said yes and what it sent is no script: a body that does not fit, a page of text, JSON cut short.
      Effect.catchIf(
        (failure): boolean =>
          (failure._tag === "ApiDrift" || failure._tag === "ApiGarbled") &&
          failure.status >= 200 &&
          failure.status < 300,
        () => Effect.fail(new ScriptCreationUnread({ name: script.name })),
      ),
    ),

  delete: (id) =>
    Effect.gen(function* () {
      const api = yield* compute;
      yield* doneOnAnySuccess(
        withApiFailures(api.deleteScript({ path: { id } })),
      );
    }).pipe(missingScript(id)),
});
