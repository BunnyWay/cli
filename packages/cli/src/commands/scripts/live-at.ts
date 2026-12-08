import type { ScriptOverview } from "@bunny.net/scripting";
import {
  hostnamesOfZones,
  liveAddresses,
  PullZoneId,
  type ZonesHostnames,
} from "@bunny.net/scripting/pullzone";
import { Effect, Option } from "effect";
import { warnUnreadable } from "@/commands/scripts/documents.ts";
import { Output } from "@/core/effect/output.ts";

/** No zone was read. */
export const NO_HOSTNAMES: ZonesHostnames = { hostnames: [], unreadable: [] };

/** The hostnames of a script's linked pull zones. A zone that cannot be read is reported in the result and fails nothing. */
export const zonesOf = (script: Pick<ScriptOverview, "pullZones">) =>
  hostnamesOfZones(script.pullZones.map((zone) => PullZoneId.make(zone.id)));

/**
 * Where a script is live: a warning for each zone that could not be read,
 * the primary address, then the others. With nothing read from the zones,
 * the hostname the script itself names for its first zone stands in.
 */
export const printLiveAt = (
  script: Pick<ScriptOverview, "pullZones">,
  zones: ZonesHostnames,
  verbose: boolean,
) =>
  Effect.gen(function* () {
    const output = yield* Output;
    yield* warnUnreadable(zones.unreadable, verbose);
    const { primary, others } = liveAddresses(zones.hostnames);
    if (Option.isSome(primary)) {
      yield* output.info(`Live at: ${primary.value}`);
    }
    for (const url of others) yield* output.log(`  ${url}`);
    const fallback = script.pullZones[0];
    if (Option.isNone(primary) && fallback !== undefined) {
      yield* output.info(`Live at: ${fallback.hostname}`);
    }
  });
