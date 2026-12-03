import { runContract } from "@bunny.net/effect-kit/testing";
import { Context, Effect } from "effect";
import {
  outOfOrder,
  renameOutOfOrder,
  SEEDED,
  seededAccount,
} from "../../testing/account.ts";
import { memoryScriptRepository } from "../../testing/memory/script-repository.ts";
import { MOUNTS, scriptingOverFake } from "../../testing/over-fake.ts";
import {
  type ScriptRepositorySubject,
  scriptRepositoryContract,
} from "./script-repository.contract.ts";
import { ScriptRepository } from "./script-repository.ts";

// Renamed out of order, so that the order of a listing is the adapter's doing and not the seed's.
const held = () => outOfOrder(seededAccount()).scripts;

const inMemory = Effect.sync(
  (): ScriptRepositorySubject => ({
    repository: memoryScriptRepository(outOfOrder(seededAccount())),
    held: held(),
    missing: SEEDED.missing,
  }),
);

runContract(scriptRepositoryContract, {
  "in memory": inMemory,
  ...Object.fromEntries(
    MOUNTS.map((mount) => [
      `the Compute API, ${mount}`,
      Effect.map(
        scriptingOverFake(mount),
        ({ fake, services }): ScriptRepositorySubject => {
          renameOutOfOrder(fake);
          return {
            repository: Context.get(services, ScriptRepository),
            held: held(),
            missing: SEEDED.missing,
          };
        },
      ),
    ]),
  ),
});
