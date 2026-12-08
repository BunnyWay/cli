import { runContract } from "@bunny.net/effect-kit/testing";
import { Context, Effect } from "effect";
import { ScriptRepository } from "../../script/ports/script-repository.ts";
import { SEEDED, seededAccount } from "../../testing/account.ts";
import { memoryStore } from "../../testing/memory/account.ts";
import { memoryEnvironmentRepository } from "../../testing/memory/environment-repository.ts";
import { memoryScriptRepository } from "../../testing/memory/script-repository.ts";
import { MOUNTS, scriptingOverFake } from "../../testing/over-fake.ts";
import {
  type EnvironmentRepositorySubject,
  environmentRepositoryContract,
} from "./environment-repository.contract.ts";
import { EnvironmentRepository } from "./environment-repository.ts";

const world = (): Omit<
  EnvironmentRepositorySubject,
  "repository" | "scripts"
> => ({
  withSecrets: {
    script: SEEDED.alpha,
    secrets: seededAccount().secrets.get(SEEDED.alpha) ?? [],
  },
  bare: SEEDED.gamma,
  missing: SEEDED.missing,
});

runContract(environmentRepositoryContract, {
  "in memory": Effect.sync((): EnvironmentRepositorySubject => {
    const store = memoryStore(seededAccount());
    return {
      repository: memoryEnvironmentRepository(store),
      scripts: memoryScriptRepository(store),
      ...world(),
    };
  }),
  ...Object.fromEntries(
    MOUNTS.map((mount) => [
      `the Compute API, ${mount}`,
      Effect.map(
        scriptingOverFake(mount),
        ({ services }): EnvironmentRepositorySubject => ({
          repository: Context.get(services, EnvironmentRepository),
          scripts: Context.get(services, ScriptRepository),
          ...world(),
        }),
      ),
    ]),
  ),
});
