import { runContract } from "@bunny.net/effect-kit/testing";
import { Context, Effect } from "effect";
import { SEEDED, seededAccount } from "../../testing/account.ts";
import { memoryStatisticsRepository } from "../../testing/memory/statistics-repository.ts";
import { MOUNTS, scriptingOverFake } from "../../testing/over-fake.ts";
import {
  type StatisticsRepositorySubject,
  statisticsRepositoryContract,
} from "./statistics-repository.contract.ts";
import { StatisticsRepository } from "./statistics-repository.ts";

const world = (): Omit<StatisticsRepositorySubject, "repository"> => {
  const held = seededAccount().statistics.get(SEEDED.alpha);
  if (held === undefined) throw new Error("the seeded account has no report");
  return {
    busy: { script: SEEDED.alpha, ...held },
    // Beta is seeded without statistics, so the fake answers for it as the API does for a script with no traffic.
    idle: SEEDED.beta,
    missing: SEEDED.missing,
  };
};

runContract(statisticsRepositoryContract, {
  "in memory": Effect.sync(
    (): StatisticsRepositorySubject => ({
      repository: memoryStatisticsRepository(seededAccount()),
      ...world(),
    }),
  ),
  ...Object.fromEntries(
    MOUNTS.map((mount) => [
      `the Compute API, ${mount}`,
      Effect.map(
        scriptingOverFake(mount),
        ({ services }): StatisticsRepositorySubject => ({
          repository: Context.get(services, StatisticsRepository),
          ...world(),
        }),
      ),
    ]),
  ),
});
