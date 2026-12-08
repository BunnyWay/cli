import { runContract } from "@bunny.net/effect-kit/testing";
import { Context, Effect } from "effect";
import { ReleaseId } from "../../script/domain/script.ts";
import { ScriptRepository } from "../../script/ports/script-repository.ts";
import { SEEDED, seededAccount } from "../../testing/account.ts";
import { memoryStore } from "../../testing/memory/account.ts";
import { memoryReleaseRepository } from "../../testing/memory/release-repository.ts";
import { memoryScriptRepository } from "../../testing/memory/script-repository.ts";
import { MOUNTS, scriptingOverFake } from "../../testing/over-fake.ts";
import {
  type ReleaseRepositorySubject,
  releaseRepositoryContract,
} from "./release-repository.contract.ts";
import { ReleaseRepository } from "./release-repository.ts";

const world = (): Omit<ReleaseRepositorySubject, "repository" | "scripts"> => ({
  released: {
    script: SEEDED.alpha,
    releases: seededAccount().releases.get(SEEDED.alpha) ?? [],
  },
  deleted: ReleaseId.make(3002),
  unreleased: SEEDED.gamma,
  missing: SEEDED.missing,
});

runContract(releaseRepositoryContract, {
  "in memory": Effect.sync((): ReleaseRepositorySubject => {
    const store = memoryStore(seededAccount());
    return {
      repository: memoryReleaseRepository(store),
      scripts: memoryScriptRepository(store),
      ...world(),
    };
  }),
  ...Object.fromEntries(
    MOUNTS.map((mount) => [
      `the Compute API, ${mount}`,
      Effect.map(
        scriptingOverFake(mount),
        ({ services }): ReleaseRepositorySubject => ({
          repository: Context.get(services, ReleaseRepository),
          scripts: Context.get(services, ScriptRepository),
          ...world(),
        }),
      ),
    ]),
  ),
});
