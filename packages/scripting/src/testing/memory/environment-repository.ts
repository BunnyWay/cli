import { Effect } from "effect";
import type { EnvironmentRepositoryService } from "../../environment/ports/environment-repository.ts";
import { ScriptNotFound } from "../../script/domain/script.ts";
import { type MemoryAccount, type MemoryStore, storeOf } from "./account.ts";

/**
 * `EnvironmentRepository` over an account held in memory. A remove of
 * something the script does not hold changes nothing and succeeds: the API
 * refuses it, and an in-memory adapter has no API failure to give.
 */
export const memoryEnvironmentRepository = (
  source: MemoryAccount | MemoryStore,
): EnvironmentRepositoryService => {
  const store = storeOf(source);
  return {
    listSecrets: (script) =>
      Effect.suspend(() =>
        store.account.scripts.some((held) => held.id === script)
          ? Effect.succeed(store.account.secrets.get(script) ?? [])
          : Effect.fail(new ScriptNotFound({ id: script })),
      ),
    removeVariable: (script, variable) =>
      Effect.sync(() => {
        const { account } = store;
        store.account = {
          ...account,
          scripts: account.scripts.map((held) =>
            held.id === script
              ? {
                  ...held,
                  variables: held.variables.filter(
                    (entry) => entry.id !== variable,
                  ),
                }
              : held,
          ),
        };
      }),
    removeSecret: (script, secret) =>
      Effect.sync(() => {
        const { account } = store;
        const held = account.secrets.get(script);
        if (held === undefined) return;
        store.account = {
          ...account,
          secrets: new Map(account.secrets).set(
            script,
            held.filter((entry) => entry.id !== secret),
          ),
        };
      }),
  };
};
