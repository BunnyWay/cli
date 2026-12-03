import { Effect } from "effect";
import {
  byName,
  isCreatable,
  type ListedScript,
  ScriptNotFound,
} from "../../script/domain/script.ts";
import type { ScriptRepositoryService } from "../../script/ports/script-repository.ts";
import { type MemoryAccount, type MemoryStore, storeOf } from "./account.ts";

/** `ScriptRepository` over an account held in memory. It never fails for a reason the domain has no name for. */
export const memoryScriptRepository = (
  source: MemoryAccount | MemoryStore,
): ScriptRepositoryService => {
  const store = storeOf(source);
  return {
    list: Effect.sync(() =>
      store.account.scripts
        .flatMap(({ variables: _variables, ...script }): ListedScript[] => {
          const { kind } = script;
          return isCreatable(kind) ? [{ ...script, kind }] : [];
        })
        .sort(byName),
    ),
    get: (id) =>
      Effect.suspend(() => {
        const found = store.account.scripts.find((script) => script.id === id);
        return found === undefined
          ? Effect.fail(new ScriptNotFound({ id }))
          : Effect.succeed(found);
      }),
    delete: (id) =>
      Effect.suspend(() => {
        const { account } = store;
        if (!account.scripts.some((script) => script.id === id)) {
          return Effect.fail(new ScriptNotFound({ id }));
        }
        const without = <V>(map: ReadonlyMap<typeof id, V>) =>
          new Map([...map].filter(([held]) => held !== id));
        store.account = {
          scripts: account.scripts.filter((script) => script.id !== id),
          secrets: without(account.secrets),
          releases: without(account.releases),
          statistics: without(account.statistics),
        };
        return Effect.void;
      }),
  };
};
