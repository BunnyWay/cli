/**
 * A video library's storage replicas (`stream libraries replication-regions`).
 * The object and its region codes are data in generator/overlay/stream.ts → the
 * IR; the code here reads the library and adds to its storage zone's list.
 */
import { Effect, Schema } from "effect";
import type { HandlerContext, Handlers } from "../kernel/from-ir.ts";
import { LibraryReplication, ReplicationArgs } from "./model.ts";
import { addReplication, listReplication } from "./usecases.ts";

export * from "./model.ts";
export { addReplication, listReplication } from "./usecases.ts";

const argsOf = (context: HandlerContext) => Schema.decodeUnknownSync(ReplicationArgs)(context.action.args);

export const handlers: Handlers = {
  outputs: { LibraryReplication },
  actions: {
    "stream.libraries.replication.list": (context, id, input) =>
      Effect.suspend(() => listReplication(argsOf(context), id, input)),
    "stream.libraries.replication.add": (context, id, input) =>
      Effect.suspend(() => addReplication(argsOf(context), id, input)),
  },
};
