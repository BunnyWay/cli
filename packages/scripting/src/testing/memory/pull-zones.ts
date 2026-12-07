import { ApiRejected, type RemoteFailure } from "@bunny.net/effect-kit/api";
import { Effect, Either } from "effect";
import {
  HostnameId,
  PullZoneId,
  PullZoneNotFound,
  systemHostnameAmong,
} from "../../pullzone/domain/hostname.ts";
import {
  named,
  type PullZone,
  type PullZoneUnread,
  pullZoneFrom,
  STORAGE_ORIGIN_TYPE,
} from "../../pullzone/domain/pull-zone.ts";
import {
  type RuleScript,
  type RuleUnreadable,
  ruleToPut,
} from "../../pullzone/domain/script-rule.ts";
import type { PullZonesService } from "../../pullzone/ports/pull-zones.ts";
import type { FakeStorageState } from "../fake-api/storage.ts";
import type { MemoryStore, MemoryZoneSettings } from "./account.ts";

type Operation = keyof PullZonesService;

/** Something a test makes a call do in place of its work. */
export interface MemoryPullZonesFault {
  readonly operation: Operation;
  readonly failure: RemoteFailure;
  /** How many matching calls it applies to; all of them when left out. */
  readonly times?: number;
  /** Lets this many matching calls through first. */
  readonly after?: number;
}

export interface MemoryPullZonesPort {
  readonly zones: PullZonesService;
  /** The store: the zones as they stand, their hostnames and what each states beside them. */
  readonly store: MemoryStore;
  /** Faults, tried in order; the first that matches a call applies to it. */
  readonly faults: MemoryPullZonesFault[];
  /** The calls made, in order, faulted or not. */
  readonly calls: ReadonlyArray<Operation>;
}

/** What the API answers, through the kit, for what it refuses: the status, and one sentence. */
const refused = (operation: string, status: number, message: string) =>
  new ApiRejected({ operation, status, message });

/** A rule's `Guid` in memory: a UUID that holds the number it was made from. */
const guidOf = (id: number): string =>
  `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`;

/**
 * `PullZones` over zones held in memory: **the store the in-memory
 * `PullZoneHostnames` reads and writes**, so a zone a script's creation
 * made, or one added here, is one zone to both ports. `storage` is the
 * fake storage host's store, which is where the in-memory `StorageZones`
 * keeps the account's storage zones: a pull zone is pointed at one of
 * those, or refused.
 *
 * What it answers is what the adapter answers over the fake API, which
 * the port's contract holds the two to. The find is the domain's `named`
 * and the reading the domain's `pullZoneFrom`, as in the adapter. It is
 * as strict as the fake: a name in use and a storage zone that is not
 * there are refused with a 400, a write to a zone that is not there and
 * an update of a rule the zone does not have with a 404, an update of a
 * rule marked read-only with a 400. A failure leaves the store as it was.
 */
export const memoryPullZonesPort = (
  store: MemoryStore,
  storage: Pick<FakeStorageState, "zones">,
): MemoryPullZonesPort => {
  const faults: MemoryPullZonesFault[] = [];
  const seen = new Map<MemoryPullZonesFault, number>();
  const calls: Operation[] = [];
  let guids = 0;

  const faultFor = (operation: Operation): MemoryPullZonesFault | undefined => {
    for (const fault of faults) {
      if (fault.operation !== operation) continue;
      const count = seen.get(fault) ?? 0;
      seen.set(fault, count + 1);
      const after = fault.after ?? 0;
      if (count < after) continue;
      if (fault.times !== undefined && count >= after + fault.times) continue;
      return fault;
    }
    return undefined;
  };

  /** One call of the port: counted, then faulted or done. */
  const call = <A, E>(
    operation: Operation,
    work: () => Effect.Effect<A, E>,
  ): Effect.Effect<A, E | RemoteFailure> =>
    Effect.suspend((): Effect.Effect<A, E | RemoteFailure> => {
      calls.push(operation);
      const fault = faultFor(operation);
      return fault === undefined ? work() : Effect.fail(fault.failure);
    });

  /** The zone of an id, read as the adapter reads the API's answer. Only a zone the store has. */
  const read = (
    id: PullZoneId,
    script: RuleScript,
  ): Either.Either<PullZone, PullZoneUnread | RuleUnreadable> => {
    const settings = store.zoneSettings.get(id);
    return pullZoneFrom(
      {
        id,
        name: settings?.name,
        originType: settings?.originType,
        storageZoneId: settings?.storageZoneId,
        hostname: systemHostnameAmong(store.zones.get(id) ?? []),
        rules: settings?.rules ?? [],
      },
      script,
    );
  };

  const hasStorageZone = (id: number): boolean =>
    [...storage.zones.values()].some((zone) => zone.id === id);

  const storageZoneNotFound = (operation: string) =>
    refused(operation, 400, "The requested storage zone was not found.");

  const zoneNotFound = (operation: string) =>
    refused(operation, 404, "The requested Pull Zone was not found");

  const settle = (id: PullZoneId, settings: MemoryZoneSettings): void => {
    store.zoneSettings = new Map(store.zoneSettings).set(id, settings);
  };

  /** An id no zone and no hostname of the store has, as the API gives a new one to each. */
  const nextId = (): number =>
    Math.max(
      9000,
      ...store.zones.keys(),
      ...[...store.zones.values()].flatMap((held) =>
        held.map((hostname) => hostname.id),
      ),
    ) + 1;

  const zones: PullZonesService = {
    byId: (id, script) =>
      call(
        "byId",
        (): Effect.Effect<
          PullZone,
          PullZoneNotFound | PullZoneUnread | RuleUnreadable
        > =>
          store.zones.has(id)
            ? read(id, script)
            : Effect.fail(new PullZoneNotFound({ zone: id })),
      ),

    byName: (name, script) =>
      call("byName", () => {
        const found = named(
          [...store.zones.keys()].map((id) => ({
            id,
            name: store.zoneSettings.get(id)?.name,
          })),
          name,
        );
        const answered: PullZone[] = [];
        for (const { id } of found) {
          const zone = read(id, script);
          if (Either.isLeft(zone)) return Effect.fail(zone.left);
          answered.push(zone.right);
        }
        return Effect.succeed<ReadonlyArray<PullZone>>(answered);
      }),

    add: ({ name, storageZoneId }) =>
      call("add", () => {
        const taken = [...store.zoneSettings.values()].some(
          (settings) => settings.name === name,
        );
        if (taken) {
          return Effect.fail(
            refused(
              "pullZonePublicAdd",
              400,
              "The pull zone name is already taken.",
            ),
          );
        }
        if (!hasStorageZone(storageZoneId)) {
          return Effect.fail(storageZoneNotFound("pullZonePublicAdd"));
        }
        const id = PullZoneId.make(nextId());
        // The system hostname, in the form the seeded zones have theirs.
        store.zones = new Map(store.zones).set(id, [
          {
            id: HostnameId.make(id + 1),
            name: `${name}.b-cdn.test`,
            system: true,
            managed: false,
            certified: true,
            certificateStated: true,
            forceSsl: false,
            provision: "managed",
            key: "ecdsa",
          },
        ]);
        settle(id, {
          name,
          originType: STORAGE_ORIGIN_TYPE,
          storageZoneId,
          rules: [],
        });
        return Effect.void;
      }),

    serveFrom: (id, storageZoneId) =>
      call("serveFrom", () => {
        if (!store.zones.has(id)) {
          return Effect.fail(zoneNotFound("pullZonePublicUpdatePullZone"));
        }
        if (!hasStorageZone(storageZoneId)) {
          return Effect.fail(
            storageZoneNotFound("pullZonePublicUpdatePullZone"),
          );
        }
        const settings = store.zoneSettings.get(id);
        settle(id, {
          name: settings?.name,
          rules: settings?.rules ?? [],
          originType: STORAGE_ORIGIN_TYPE,
          storageZoneId,
        });
        return Effect.void;
      }),

    putRule: (id, step) =>
      call("putRule", () => {
        const operation = "pullZonePublicAddEdgeRule";
        if (!store.zones.has(id)) return Effect.fail(zoneNotFound(operation));
        const settings: MemoryZoneSettings = store.zoneSettings.get(id) ?? {
          name: undefined,
          originType: undefined,
          storageZoneId: undefined,
          rules: [],
        };
        switch (step.action) {
          case "add": {
            guids += 1;
            settle(id, {
              ...settings,
              rules: [
                ...settings.rules,
                { ...ruleToPut(step), Guid: guidOf(guids) },
              ],
            });
            return Effect.void;
          }
          case "update": {
            const held = settings.rules.find((rule) => rule.Guid === step.guid);
            if (held === undefined) {
              return Effect.fail(
                refused(
                  operation,
                  404,
                  "The requested edge rule was not found",
                ),
              );
            }
            if (held.ReadOnly === true) {
              return Effect.fail(
                refused(operation, 400, "The edge rule is read-only."),
              );
            }
            // The rule sent stands in place of the one held, under its `Guid`.
            settle(id, {
              ...settings,
              rules: settings.rules.map((rule) =>
                rule === held ? ruleToPut(step) : rule,
              ),
            });
            return Effect.void;
          }
        }
      }),
  };

  return { zones, store, faults, calls };
};
