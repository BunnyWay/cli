import { runContract } from "@bunny.net/effect-kit/testing";
import { Context, Effect } from "effect";
import { SEEDED, seededAccount } from "../../testing/account.ts";
import { memoryReleaseRepository } from "../../testing/memory/release-repository.ts";
import { MOUNTS, scriptingOverFake } from "../../testing/over-fake.ts";
import {
  type ReleaseRepositorySubject,
  releaseRepositoryContract,
} from "./release-repository.contract.ts";
import { ReleaseRepository } from "./release-repository.ts";

const world = (): Omit<ReleaseRepositorySubject, "repository"> => ({
  released: {
    script: SEEDED.alpha,
    releases: seededAccount().releases.get(SEEDED.alpha) ?? [],
  },
  unreleased: SEEDED.gamma,
  missing: SEEDED.missing,
});

runContract(releaseRepositoryContract, {
  "in memory": Effect.sync(
    (): ReleaseRepositorySubject => ({
      repository: memoryReleaseRepository(seededAccount()),
      ...world(),
    }),
  ),
  ...Object.fromEntries(
    MOUNTS.map((mount) => [
      `the Compute API, ${mount}`,
      Effect.map(
        scriptingOverFake(mount),
        ({ services }): ReleaseRepositorySubject => ({
          repository: Context.get(services, ReleaseRepository),
          ...world(),
        }),
      ),
    ]),
  ),
});
