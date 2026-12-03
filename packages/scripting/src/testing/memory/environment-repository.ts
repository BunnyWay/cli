import { Effect } from "effect";
import type { EnvironmentRepositoryService } from "../../environment/ports/environment-repository.ts";
import { ScriptNotFound } from "../../script/domain/script.ts";
import type { MemoryAccount } from "./account.ts";

/** `EnvironmentRepository` over an account held in memory. */
export const memoryEnvironmentRepository = (
  account: MemoryAccount,
): EnvironmentRepositoryService => ({
  listSecrets: (script) =>
    account.scripts.some((held) => held.id === script)
      ? Effect.succeed(account.secrets.get(script) ?? [])
      : Effect.fail(new ScriptNotFound({ id: script })),
});
