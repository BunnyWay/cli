import { ApiRejected } from "@bunny.net/effect-kit/api";
import { runContract } from "@bunny.net/effect-kit/testing";
import { Context, Effect } from "effect";
import { PullZoneId } from "../../pullzone/domain/hostname.ts";
import {
  PullZoneHostnames,
  type PullZoneHostnamesService,
} from "../../pullzone/ports/pull-zone-hostnames.ts";
import {
  outOfOrder,
  renameOutOfOrder,
  SEEDED,
  seededAccount,
  seededPullZones,
} from "../../testing/account.ts";
import { memoryStore } from "../../testing/memory/account.ts";
import { memoryPullZones } from "../../testing/memory/pull-zone-hostnames.ts";
import { memoryScriptRepository } from "../../testing/memory/script-repository.ts";
import { MOUNTS, scriptingOverFake } from "../../testing/over-fake.ts";
import {
  type ScriptRepositorySubject,
  scriptRepositoryContract,
} from "./script-repository.contract.ts";
import { ScriptRepository } from "./script-repository.ts";

// Renamed out of order, so that the order of a listing is the adapter's doing and not the seed's.
const held = () => outOfOrder(seededAccount()).scripts;

const facts = (hostnames: PullZoneHostnamesService, zone: number) =>
  Effect.map(hostnames.list(PullZoneId.make(zone)), (listed) =>
    listed.map(({ name, system, managed }) => ({ name, system, managed })),
  );

const refusal = new ApiRejected({
  operation: "create",
  status: 400,
  message: "Refused by the test.",
});

const inMemory = Effect.sync((): ScriptRepositorySubject => {
  // One store for the scripts and the pull zones: a zone a creation makes is one the hostnames port reads.
  const store = memoryStore(outOfOrder(seededAccount()), seededPullZones());
  const repository = memoryScriptRepository(store);
  const zones = memoryPullZones(store).hostnames;
  // In memory a refusal is a fault the test injects, in front of the adapter, which refuses nothing of its own: on this subject the clause holds what the contract does with a failure and nothing of the in-memory adapter.
  let refuseNext = false;
  return {
    repository: {
      ...repository,
      create: (script) =>
        Effect.suspend(() => {
          if (!refuseNext) return repository.create(script);
          refuseNext = false;
          return Effect.fail(refusal);
        }),
    },
    held: held(),
    missing: SEEDED.missing,
    zoneHostnames: (zone) => facts(zones, zone),
    refuseCreate: Effect.sync(() => {
      refuseNext = true;
    }),
  };
});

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
            zoneHostnames: (zone) =>
              facts(Context.get(services, PullZoneHostnames), zone),
            // A fault, not an answer of the fake's own: no refusal of a creation has been recorded.
            refuseCreate: Effect.sync(() => {
              fake.faults.push({
                method: "POST",
                path: "/compute/script",
                status: 400,
                body: {
                  ErrorKey: "script.name_invalid",
                  Field: "Name",
                  Message: "The script name is invalid.",
                },
                times: 1,
              });
            }),
          };
        },
      ),
    ]),
  ),
});
