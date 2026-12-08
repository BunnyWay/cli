import {
  type CredentialFailure,
  doneOnAnySuccess,
  withApiFailures,
} from "@bunny.net/effect-kit/api";
import { Effect } from "effect";
import type { ScriptCodeService } from "../ports/script-code.ts";
import type { Compute } from "./compute-api.ts";
import { missingScript } from "./wire.ts";

/** `ScriptCode` over the Compute API. */
export const httpScriptCode = (
  compute: Compute<CredentialFailure>,
): ScriptCodeService => ({
  upload: (script, code) =>
    Effect.gen(function* () {
      const api = yield* compute;
      yield* doneOnAnySuccess(
        withApiFailures(
          api.uploadCode({ path: { id: script }, body: { Code: code } }),
        ),
      );
    }).pipe(
      // Assumed, not recorded: an upload to a script that does not exist is the 404 of a missing script.
      missingScript(script),
    ),
});
