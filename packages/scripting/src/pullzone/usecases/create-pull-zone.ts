import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Data, Effect, Either, Option } from "effect";
import type {
  PullZone,
  PullZoneName,
  PullZoneUnread,
  StorageOriginId,
} from "../domain/pull-zone.ts";
import type { RuleScript, RuleUnreadable } from "../domain/script-rule.ts";
import { PullZones } from "../ports/pull-zones.ts";

/**
 * A pull zone was added and could not be read afterwards: **the zone may
 * exist**, and it has no id the caller knows, since the API answers an
 * add with nothing. Whoever words this says so: find the zone in the
 * dashboard and list it by its id, and do not say to create it again.
 *
 * `zone` is the name that was sent. `cause` is what the read failed
 * with; none when the read worked and did not show exactly one zone of
 * that name serving from the storage zone. The cause is a failure of the
 * kit or of this context, whose answers were withheld by the adapter:
 * nothing of a zone is in it.
 *
 * The field is `zone`, and not `name`: an error has a `name` of its own.
 */
export class PullZoneCreatedUnread extends Data.TaggedError(
  "PullZoneCreatedUnread",
)<{
  readonly zone: PullZoneName;
  readonly cause: Option.Option<
    RemoteFailure | PullZoneUnread | RuleUnreadable
  >;
}> {}

/**
 * Create a pull zone that serves from a storage zone, and read it for a
 * script: `add`, then `byName`, since the add answers no id.
 *
 * A failure of the add is the add's own failure, as it is: nothing says a
 * zone exists. After it, the zone read is taken only when **exactly one**
 * zone of the name sent has this storage zone as its origin. A zone of
 * another origin under that name is passed over, never taken: it is
 * somebody else's, and a deploy would repoint it. None, more than one, or
 * a read that failed is `PullZoneCreatedUnread`.
 *
 * **The add and the read are one uninterruptible region**: an interrupt
 * that falls between them is held until the read has answered, so the id
 * of a zone that was created is not lost to it. Whoever records that id
 * runs this and the recording in a region of their own, or the interrupt
 * falls between the two instead.
 */
export const createPullZone = (
  name: PullZoneName,
  storageZoneId: StorageOriginId,
  script: RuleScript,
): Effect.Effect<PullZone, RemoteFailure | PullZoneCreatedUnread, PullZones> =>
  Effect.uninterruptible(
    Effect.gen(function* () {
      const zones = yield* PullZones;
      yield* zones.add({ name, storageZoneId });
      const read = yield* Effect.either(zones.byName(name, script));
      if (Either.isLeft(read)) {
        return yield* Effect.fail(
          new PullZoneCreatedUnread({
            zone: name,
            cause: Option.some(read.left),
          }),
        );
      }
      const ours = read.right.filter(
        (zone) =>
          zone.name === name &&
          zone.origin.kind === "storage" &&
          zone.origin.id === storageZoneId,
      );
      const [only] = ours;
      if (only === undefined || ours.length !== 1) {
        return yield* Effect.fail(
          new PullZoneCreatedUnread({ zone: name, cause: Option.none() }),
        );
      }
      return only;
    }),
  );
