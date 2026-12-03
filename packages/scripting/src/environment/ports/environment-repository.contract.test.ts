import { runContract } from "@bunny.net/effect-kit/testing";
import { Context, Effect } from "effect";
import { SEEDED, seededAccount } from "../../testing/account.ts";
import { memoryEnvironmentRepository } from "../../testing/memory/environment-repository.ts";
import { MOUNTS, scriptingOverFake } from "../../testing/over-fake.ts";
import {
  type EnvironmentRepositorySubject,
  environmentRepositoryContract,
} from "./environment-repository.contract.ts";
import { EnvironmentRepository } from "./environment-repository.ts";

const world = (): Omit<EnvironmentRepositorySubject, "repository"> => ({
  withSecrets: {
    script: SEEDED.alpha,
    secrets: seededAccount().secrets.get(SEEDED.alpha) ?? [],
  },
  bare: SEEDED.gamma,
  missing: SEEDED.missing,
});

runContract(environmentRepositoryContract, {
  "in memory": Effect.sync(
    (): EnvironmentRepositorySubject => ({
      repository: memoryEnvironmentRepository(seededAccount()),
      ...world(),
    }),
  ),
  ...Object.fromEntries(
    MOUNTS.map((mount) => [
      `the Compute API, ${mount}`,
      Effect.map(
        scriptingOverFake(mount),
        ({ services }): EnvironmentRepositorySubject => ({
          repository: Context.get(services, EnvironmentRepository),
          ...world(),
        }),
      ),
    ]),
  ),
});
