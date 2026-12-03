import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Context, type Effect } from "effect";
import type {
  PullZoneId,
  PullZoneNotFound,
  ZoneHostname,
} from "../domain/hostname.ts";

export interface PullZoneHostnamesService {
  /** The hostnames of one pull zone: the system hostname first, then by name. */
  readonly list: (
    zone: PullZoneId,
  ) => Effect.Effect<
    ReadonlyArray<ZoneHostname>,
    PullZoneNotFound | RemoteFailure
  >;
}

/** The hostnames the account's pull zones answer to. */
export class PullZoneHostnames extends Context.Tag(
  "@bunny.net/scripting/PullZoneHostnames",
)<PullZoneHostnames, PullZoneHostnamesService>() {}
