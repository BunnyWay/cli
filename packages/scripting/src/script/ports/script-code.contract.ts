import { expect } from "bun:test";
import { defineContract } from "@bunny.net/effect-kit/testing";
import { Effect } from "effect";
import type { ScriptId } from "../domain/script.ts";
import type { ScriptCodeService } from "./script-code.ts";

/** What a `ScriptCode` contract case is handed. */
export interface ScriptCodeSubject {
  readonly code: ScriptCodeService;
  /** A script that exists. */
  readonly script: ScriptId;
  /** An id no script has. */
  readonly missing: ScriptId;
}

/**
 * An upload has no effect a port can read back: no port reads a script's
 * code. So the contract holds only that it succeeds on a script and fails
 * on none; what is sent is held by the HTTP adapter's own test.
 */
export const scriptCodeContract = defineContract<ScriptCodeSubject>(
  "ScriptCode",
  {
    "upload succeeds on a script, an empty code and a second upload included": (
      s,
    ) =>
      Effect.gen(function* () {
        yield* s.code.upload(s.script, "export default {};");
        yield* s.code.upload(s.script, "");
        yield* s.code.upload(s.script, "export default {};");
      }),

    "upload fails with ScriptNotFound when no script has the id": (s) =>
      Effect.gen(function* () {
        const failure = yield* Effect.flip(s.code.upload(s.missing, "code"));
        expect(failure).toMatchObject({
          _tag: "ScriptNotFound",
          id: s.missing,
        });
      }),
  },
);
