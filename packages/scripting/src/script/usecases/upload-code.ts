import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Effect } from "effect";
import type { ScriptId, ScriptNotFound } from "../domain/script.ts";
import { ScriptCode } from "../ports/script-code.ts";

/** Replace the code a script holds. It is not served until it is published. */
export const uploadCode = (
  script: ScriptId,
  code: string,
): Effect.Effect<void, ScriptNotFound | RemoteFailure, ScriptCode> =>
  Effect.flatMap(ScriptCode, (port) => port.upload(script, code));
