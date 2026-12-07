import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Context, type Effect, type Option } from "effect";
import type { RegionCode, ZoneName } from "../domain/access.ts";
import type {
  StorageZone,
  StorageZoneId,
  StorageZoneUnread,
} from "../domain/storage-zone.ts";

/**
 * The storage zones of the account, found, read and added. This port
 * speaks to the account's API with the account's key, where `StoredAssets`
 * and `ZoneMarker` speak to a storage host with a zone's password: so it
 * fails with the kit's API failures, and they with the context's own.
 *
 * What the port does not promise, because it cannot know it: that a name
 * no zone was found under is free. A zone the API marks deleted is no
 * match and may still hold its name, and a name may be held by another
 * account. An `add` of such a name is the API's refusal, as it sent it.
 */
export interface StorageZonesService {
  /**
   * The zone of exactly this name (`named`), or none. A zone the API
   * marks deleted is no match. The zone found is then read by its id, so
   * what is answered is what `byId` answers for it.
   *
   * Only the API's first page of a search for the name is looked at: a
   * zone beyond it is not found, and reads as none. A caller that then
   * adds a zone of the name gets the API's refusal of a name that is
   * taken.
   */
  readonly byName: (
    name: ZoneName,
  ) => Effect.Effect<
    Option.Option<StorageZone>,
    RemoteFailure | StorageZoneUnread
  >;
  /**
   * The zone of this id. `StorageZoneUnread` when the API answers a zone
   * that has no id, name, region or password this context can use, or
   * one it marks deleted. An id the account has no zone under is the
   * API's refusal, a 404.
   */
  readonly byId: (
    id: StorageZoneId,
  ) => Effect.Effect<StorageZone, RemoteFailure | StorageZoneUnread>;
  /**
   * Adds a zone of this name in this region, with no replication, and
   * answers its id. A `byId` of that id then answers the zone, and a
   * `byName` of the name finds it.
   *
   * `StorageZoneUnread`, with `missing: "id"`, when the API answered with
   * success and no id could be read from what it sent: **the zone was
   * added**, and it has no id the caller knows. Any other failure is of
   * a zone that was not added, as far as an answer can say.
   */
  readonly add: (
    name: ZoneName,
    region: RegionCode,
  ) => Effect.Effect<StorageZoneId, RemoteFailure | StorageZoneUnread>;
}

/** The storage zones of the account. */
export class StorageZones extends Context.Tag(
  "@bunny.net/scripting/StorageZones",
)<StorageZones, StorageZonesService>() {}
