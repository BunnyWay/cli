import { Effect, Option } from "effect";
import { SecretId } from "../../environment/domain/env-entry.ts";
import type { EnvironmentRepositoryService } from "../../environment/ports/environment-repository.ts";
import { ScriptNotFound, VariableId } from "../../script/domain/script.ts";
import { type MemoryAccount, type MemoryStore, storeOf } from "./account.ts";

/** An id no variable and no secret of the account has. */
const nextId = (account: MemoryAccount): number =>
  Math.max(
    0,
    ...account.scripts.flatMap((script) =>
      script.variables.map((entry) => entry.id),
    ),
    ...[...account.secrets.values()].flatMap((secrets) =>
      secrets.map((entry) => entry.id),
    ),
  ) + 1;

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
    setVariable: (script, name, value) =>
      Effect.suspend(() => {
        const { account } = store;
        const held = account.scripts.find((one) => one.id === script);
        if (held === undefined) {
          return Effect.fail(new ScriptNotFound({ id: script }));
        }
        // A name is its exact spelling: another spelling is another variable.
        const variables = held.variables.some((entry) => entry.name === name)
          ? held.variables.map((entry) =>
              entry.name === name
                ? { ...entry, defaultValue: Option.some(value) }
                : entry,
            )
          : [
              ...held.variables,
              {
                id: VariableId.make(nextId(account)),
                name,
                defaultValue: Option.some(value),
                required: false,
              },
            ];
        store.account = {
          ...account,
          scripts: account.scripts.map((one) =>
            one.id === script ? { ...one, variables } : one,
          ),
        };
        return Effect.void;
      }),
    // The value is dropped: nothing reads a secret back.
    setSecret: (script, name) =>
      Effect.suspend(() => {
        const { account } = store;
        if (!account.scripts.some((one) => one.id === script)) {
          return Effect.fail(new ScriptNotFound({ id: script }));
        }
        const held = account.secrets.get(script) ?? [];
        if (held.some((entry) => entry.name === name)) return Effect.void;
        store.account = {
          ...account,
          secrets: new Map(account.secrets).set(script, [
            ...held,
            { id: SecretId.make(nextId(account)), name },
          ]),
        };
        return Effect.void;
      }),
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
