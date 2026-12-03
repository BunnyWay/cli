import { Effect } from "effect";
import {
  type PullZoneId,
  PullZoneNotFound,
  systemFirst,
  type ZoneHostname,
} from "../../pullzone/domain/hostname.ts";
import type { PullZoneHostnamesService } from "../../pullzone/ports/pull-zone-hostnames.ts";

/** Pull zones held in memory: each zone's hostnames, in any order. */
export type MemoryPullZones = ReadonlyMap<
  PullZoneId,
  ReadonlyArray<ZoneHostname>
>;

/** `PullZoneHostnames` over zones held in memory. */
export const memoryPullZoneHostnames = (
  zones: MemoryPullZones,
): PullZoneHostnamesService => ({
  list: (zone) => {
    const held = zones.get(zone);
    return held === undefined
      ? Effect.fail(new PullZoneNotFound({ zone }))
      : Effect.succeed([...held].sort(systemFirst));
  },
});
