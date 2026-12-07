import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Data, Effect, Option } from "effect";
import type { RegionCode, ZoneName } from "../domain/access.ts";
import type {
  StorageZone,
  StorageZoneId,
  StorageZoneUnread,
} from "../domain/storage-zone.ts";
import { StorageZones } from "../ports/storage-zones.ts";

/**
 * A storage zone was added and could not be read afterwards: **the zone
 * exists**, and the caller has no password for it. A second run finds it
 * by its name, so whoever words this says so, and does not say to create
 * it again.
 *
 * `zone` is the name that was sent: the field is `zone`, and not `name`,
 * since an error has a `name` of its own. `id` is the new zone's id, or none when the API answered the add with
 * success and no id could be read from what it sent. `cause` is what the
 * read of the new zone failed with; none when there was no id to read it
 * by. The cause is a failure of the kit or of this context, whose
 * answers were withheld by the adapter: nothing of a zone is in it.
 */
export class StorageZoneCreatedUnread extends Data.TaggedError(
  "StorageZoneCreatedUnread",
)<{
  readonly zone: ZoneName;
  readonly id: Option.Option<StorageZoneId>;
  readonly cause: Option.Option<RemoteFailure | StorageZoneUnread>;
}> {}

/**
 * Create a storage zone and read it: `add`, then `byId` of the id it
 * answered, which is where the zone's password comes from.
 *
 * A failure of the add that leaves no zone is the add's own failure, as
 * it is. Once the zone exists, every failure is
 * `StorageZoneCreatedUnread`: an add answered with success and no id, or
 * a read that failed.
 *
 * What it does not promise: that the two are one step. An interruption
 * between the add and the read leaves a zone nobody read; the next run
 * finds it by its name.
 */
export const createStorageZone = (
  name: ZoneName,
  region: RegionCode,
): Effect.Effect<
  StorageZone,
  RemoteFailure | StorageZoneCreatedUnread,
  StorageZones
> =>
  Effect.gen(function* () {
    const zones = yield* StorageZones;
    const id = yield* Effect.catchTag(
      zones.add(name, region),
      "StorageZoneUnread",
      () =>
        Effect.fail(
          new StorageZoneCreatedUnread({
            zone: name,
            id: Option.none(),
            cause: Option.none(),
          }),
        ),
    );
    return yield* Effect.mapError(
      zones.byId(id),
      (cause) =>
        new StorageZoneCreatedUnread({
          zone: name,
          id: Option.some(id),
          cause: Option.some(cause),
        }),
    );
  });
