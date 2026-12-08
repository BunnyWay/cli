import { Context, type Effect, type Option } from "effect";
import type { StorageAccess } from "../domain/access.ts";
import type {
  StorageFailure,
  ZoneMarkerUnreadable,
} from "../domain/failures.ts";

/**
 * The marker of a storage zone: the one file, at `MARKER_PATH`, that says
 * which script the zone's files were last synced for. The port moves its
 * bytes and reads none of them: what they say is the domain's
 * (`standingOf`).
 */
export interface ZoneMarkerService {
  /**
   * The bytes at the marker's path, or none when nothing is there. At most
   * `MARKER_LIMIT` bytes are read: a longer file is `ZoneMarkerUnreadable`,
   * which holds nothing of it.
   */
  readonly read: (
    access: StorageAccess,
  ) => Effect.Effect<
    Option.Option<Uint8Array>,
    StorageFailure | ZoneMarkerUnreadable
  >;
  /**
   * Puts these bytes at the marker's path, in place of whatever was there.
   * As for an upload, succeeding means the storage host answered with a
   * success, and no more.
   */
  readonly write: (
    access: StorageAccess,
    bytes: Uint8Array,
  ) => Effect.Effect<void, StorageFailure>;
}

/** The marker of a storage zone. */
export class ZoneMarker extends Context.Tag("@bunny.net/scripting/ZoneMarker")<
  ZoneMarker,
  ZoneMarkerService
>() {}
