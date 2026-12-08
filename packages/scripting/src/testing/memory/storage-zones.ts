import { ApiRejected, type RemoteFailure } from "@bunny.net/effect-kit/api";
import { Effect, Option, Redacted } from "effect";
import {
  type ZoneName,
  zonePasswordFrom,
} from "../../storage/domain/access.ts";
import {
  named,
  type StorageZone,
  StorageZoneUnread,
  storageZoneFrom,
  storageZoneIdFrom,
} from "../../storage/domain/storage-zone.ts";
import type { StorageZonesService } from "../../storage/ports/storage-zones.ts";
import { zonePasswordOf } from "../fake-api/seed.ts";
import { emptyZone, type FakeStorageState } from "../fake-api/storage.ts";

type Operation = keyof StorageZonesService;

/** Something a test makes a call do in place of its work. */
export interface MemoryZonesFault {
  readonly operation: Operation;
  readonly failure: RemoteFailure | StorageZoneUnread;
  /** How many matching calls it applies to; all of them when left out. */
  readonly times?: number;
  /** Lets this many matching calls through first. */
  readonly after?: number;
}

export interface MemoryStorageZones {
  readonly zones: StorageZonesService;
  /** The store: the zones as they stand, with what each holds. */
  readonly state: FakeStorageState;
  /** Faults, tried in order; the first that matches a call applies to it. */
  readonly faults: MemoryZonesFault[];
  /** The calls made by a caller of the port, in order, faulted or not. The read `byName` makes of the zone it found is not among them. */
  readonly calls: ReadonlyArray<Operation>;
}

/** What the API answers, through the kit, for what it refuses: the status, and one sentence. */
const refused = (operation: string, status: number, message: string) =>
  new ApiRejected({ operation, status, message });

/**
 * `StorageZones` over storage held in memory: **the fake storage host's
 * own store**, the one the in-memory `StoredAssets` and `ZoneMarker` read
 * and write. So a zone added here is a zone a sync can then be planned
 * and carried out on, under the password this port answered.
 *
 * What it answers is what the adapter answers over the fake API, which
 * the port's contract holds the two to: the find is the domain's `named`
 * and the reading the domain's `storageZoneFrom`, as in the adapter; a
 * name in use is refused with a 400, a deleted zone's name included, and
 * an id no zone has with a 404. A new zone's password is in the fake's
 * one form.
 */
export const memoryStorageZones = (
  state: FakeStorageState,
): MemoryStorageZones => {
  const faults: MemoryZonesFault[] = [];
  const seen = new Map<MemoryZonesFault, number>();
  const calls: Operation[] = [];

  const faultFor = (operation: Operation): MemoryZonesFault | undefined => {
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
  const call = <A>(
    operation: Operation,
    work: () => Effect.Effect<A, RemoteFailure | StorageZoneUnread>,
  ): Effect.Effect<A, RemoteFailure | StorageZoneUnread> =>
    Effect.suspend(() => {
      calls.push(operation);
      const fault = faultFor(operation);
      return fault === undefined ? work() : Effect.fail(fault.failure);
    });

  /** The zone of an id, read as the adapter reads the API's answer. */
  const read = (
    id: number,
    asked: Option.Option<ZoneName>,
  ): Effect.Effect<StorageZone, RemoteFailure | StorageZoneUnread> => {
    const held = [...state.zones].find(([, zone]) => zone.id === id);
    if (held === undefined) {
      return Effect.fail(refused("storageZonePublicIndex", 404, "Not found."));
    }
    const [name, zone] = held;
    return storageZoneFrom(
      {
        id: zone.id,
        name,
        region: zone.region,
        password:
          zone.password === ""
            ? Option.none()
            : Option.some(zonePasswordFrom(Redacted.make(zone.password))),
        deleted: zone.deleted,
      },
      asked,
    );
  };

  const zones: StorageZonesService = {
    byId: (id) => call("byId", () => read(id, Option.none())),

    byName: (name) =>
      call("byName", () => {
        const found = named(
          [...state.zones].map(([held, zone]) => ({
            id: zone.id,
            name: held,
            deleted: zone.deleted,
          })),
          name,
        );
        if (Option.isNone(found)) return Effect.succeed(Option.none());
        return Effect.map(read(found.value.id, Option.some(name)), Option.some);
      }),

    add: (name, region) =>
      call("add", () => {
        if (state.zones.has(name)) {
          return Effect.fail(
            refused(
              "storageZonePublicAdd",
              400,
              "The storage zone name is already taken.",
            ),
          );
        }
        const id =
          Math.max(0, ...[...state.zones.values()].map((zone) => zone.id)) + 1;
        state.zones.set(
          name,
          emptyZone({
            id,
            password: zonePasswordOf(id),
            region: region.toUpperCase(),
          }),
        );
        return Option.match(storageZoneIdFrom(id), {
          onNone: () =>
            Effect.fail(
              new StorageZoneUnread({ zone: Option.some(name), missing: "id" }),
            ),
          onSome: (made) => Effect.succeed(made),
        });
      }),
  };

  return { zones, state, faults, calls };
};
