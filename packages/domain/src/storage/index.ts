/**
 * The storage zone's code. The object itself (its fields, questions, rules,
 * env and secrets, and that `create` replaces the generated command) is data
 * in generator/overlay/storage.ts → the IR. What data can't say is registered here:
 *
 * - `storage.create`: make the zone, then the pull zone and hostname when
 *   asked (the pull zone's own create), stopping with `Incomplete` part-way.
 * - `storage.update`: add replicas.
 * - `storage.status`: read the zone and the pull zones serving it.
 * - `storage.connection`: the zone's host, username, password (only when
 *   asked) and S3 endpoint, for other tools; or, with `--format`, a client's
 *   config rendered from the overlay's templates (content/storage/formats, in `args`).
 * - `storage.main-regions`: the regions a main zone of the tier picked can
 *   live in, a filter over `storage.regions`.
 *
 * Each is typed by the generated input of the actions naming it: `create`
 * gets a `StorageZonesCreateInput`, defaults filled in and rules checked.
 */
import { Schema } from "effect";
import type { HandlerContext, Handlers } from "../kernel/from-ir.ts";
import { ConnectionArgs, createRequest, StorageConnection, StorageZone } from "./model.ts";
import { createStorageZone, mainRegions, readConnection, readStorageZone, updateStorageZone } from "./usecases.ts";

export * from "./model.ts";
export {
  createStorageZone,
  mainRegions,
  readConnection,
  readStorageZone,
  updateStorageZone,
  zoneAddress,
} from "./usecases.ts";

/** The client formats the overlay declares, from the action's `args` in the IR. */
const connectionArgs = (context: HandlerContext) =>
  context.action.args === undefined ? undefined : Schema.decodeUnknownSync(ConnectionArgs)(context.action.args);

export const handlers: Handlers = {
  outputs: { StorageZone, StorageConnection },
  actions: {
    "storage.create": (_, __, input) => createStorageZone(createRequest(input)),
    "storage.status": (_, id) => readStorageZone(id),
    "storage.update": (_, id, input) => updateStorageZone(id, input),
    "storage.connection": (context, id, input) => readConnection(id, input, connectionArgs(context)),
  },
  reads: { "storage.status": readStorageZone },
  choices: { "storage.main-regions": ({ tier }) => mainRegions(tier) },
};
