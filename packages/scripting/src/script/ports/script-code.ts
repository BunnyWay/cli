import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Context, type Effect } from "effect";
import type { ScriptId, ScriptNotFound } from "../domain/script.ts";

export interface ScriptCodeService {
  /**
   * Replaces the code the script holds. Nothing is served until it is
   * published, and no port reads the code back.
   */
  readonly upload: (
    script: ScriptId,
    code: string,
  ) => Effect.Effect<void, ScriptNotFound | RemoteFailure>;
}

/** The code of the account's scripts: written, never read. */
export class ScriptCode extends Context.Tag("@bunny.net/scripting/ScriptCode")<
  ScriptCode,
  ScriptCodeService
>() {}
