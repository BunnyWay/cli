import { Effect, Option } from "effect";
import type { ReleaseRepositoryService } from "../../release/ports/release-repository.ts";
import { ScriptNotFound } from "../../script/domain/script.ts";
import { type MemoryAccount, type MemoryStore, storeOf } from "./account.ts";

/** `ReleaseRepository` over an account held in memory, which hands over a whole history at once. */
export const memoryReleaseRepository = (
  source: MemoryAccount | MemoryStore,
): ReleaseRepositoryService => ({
  list: (script, limit) =>
    Effect.suspend(() => {
      const { account } = storeOf(source);
      if (!account.scripts.some((held) => held.id === script)) {
        return Effect.fail(new ScriptNotFound({ id: script }));
      }
      const history = account.releases.get(script) ?? [];
      return Effect.succeed(
        Option.match(limit, {
          onNone: () => history,
          onSome: (most) => history.slice(0, most),
        }),
      );
    }),
});
