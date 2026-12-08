import { Effect } from "effect";
import { ScriptNotFound } from "../../script/domain/script.ts";
import type { ScriptCodeService } from "../../script/ports/script-code.ts";
import { type MemoryAccount, type MemoryStore, storeOf } from "./account.ts";

/** `ScriptCode` over an account held in memory. The code is not kept: nothing reads it back. */
export const memoryScriptCode = (
  source: MemoryAccount | MemoryStore,
): ScriptCodeService => {
  const store = storeOf(source);
  return {
    upload: (script) =>
      Effect.suspend(() =>
        store.account.scripts.some((held) => held.id === script)
          ? Effect.void
          : Effect.fail(new ScriptNotFound({ id: script })),
      ),
  };
};
