/**
 * The pull zone's code. The object (its fields, rules and how deploy
 * manages it) is data in generator/overlay/cdn.ts → the IR. What data can't
 * say is registered here:
 *
 * - `pullzones.status`: read the pull zone, and deploy's read too.
 * - `pullzones.create`: make it, then add each hostname, stopping with
 *   `Incomplete` part-way. The storage zone's create makes its pull zone
 *   with this too.
 * - `pullzones.update`: change the origin, add hostnames.
 *
 * And a use case other objects reuse: `connectDomain`, a custom domain with
 * its DNS waited for and its free certificate (sites and scripts both).
 */
import type { Handlers } from "../kernel/from-ir.ts";
import { PullZone } from "./model.ts";
import { createPullZone, readPullZone, updatePullZone } from "./usecases.ts";

export { pullZoneUrl, systemHostname } from "./mapping.ts";
export * from "./model.ts";
export { connectDomain, createPullZone, disconnectDomain, readPullZone, updatePullZone } from "./usecases.ts";

export const handlers: Handlers = {
  outputs: { PullZone },
  actions: {
    "pullzones.status": (_, id) => readPullZone(id),
    "pullzones.create": (_, __, input) => createPullZone(input),
    "pullzones.update": (_, id, input) => updatePullZone(id, input),
  },
  reads: { "pullzones.status": readPullZone },
};
