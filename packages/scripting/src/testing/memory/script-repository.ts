import { Effect } from "effect";
import {
  byName,
  isCreatable,
  type ListedScript,
  ScriptNotFound,
} from "../../script/domain/script.ts";
import type { ScriptRepositoryService } from "../../script/ports/script-repository.ts";
import type { MemoryAccount } from "./account.ts";

/** `ScriptRepository` over an account held in memory. It never fails for a reason the domain has no name for. */
export const memoryScriptRepository = (
  account: MemoryAccount,
): ScriptRepositoryService => ({
  list: Effect.sync(() =>
    account.scripts
      .flatMap(({ variables: _variables, ...script }): ListedScript[] => {
        const { kind } = script;
        return isCreatable(kind) ? [{ ...script, kind }] : [];
      })
      .sort(byName),
  ),
  get: (id) => {
    const found = account.scripts.find((script) => script.id === id);
    return found === undefined
      ? Effect.fail(new ScriptNotFound({ id }))
      : Effect.succeed(found);
  },
});
