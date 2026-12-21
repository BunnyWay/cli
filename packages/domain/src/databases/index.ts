/**
 * The database's code. The object (its fields and how deploy manages it,
 * at `bunny db` and in bunny.jsonc's `databases`) is data in
 * generator/overlay/database.ts → the IR. What data can't say is registered here:
 *
 * - `databases.status`: read one, and deploy's read too.
 * - `databases.create`: work out the storage region, make it, read it back.
 * - `databases.update`: move its primaries or replicas.
 * - `databases.token`: a full-access token, deploy's generated `token` output.
 * - `databases.quickstart`: an install line and snippet per language (overlay data), and the
 *   URL and a new token for .env, unless .env connects already (the Workspace port).
 */
import { Effect, Schema } from "effect";
import type { Handlers } from "../kernel/from-ir.ts";
import { Database, Quickstart, QuickstartArgs } from "./model.ts";
import { createDatabase, createToken, quickstart, readDatabase, updateDatabase } from "./usecases.ts";

export * from "./model.ts";
export { createDatabase, createToken, quickstart, readDatabase, updateDatabase } from "./usecases.ts";

export const handlers: Handlers = {
  outputs: { Database, Quickstart },
  actions: {
    "databases.status": (_, id) => readDatabase(id),
    "databases.create": (_, __, input) => createDatabase(input),
    "databases.update": (_, id, input) => updateDatabase(id, input),
    "databases.quickstart": (context, id, input) =>
      Effect.suspend(() => quickstart(Schema.decodeUnknownSync(QuickstartArgs)(context.action.args), id, input)),
  },
  reads: { "databases.status": readDatabase },
  generated: { "databases.token": createToken },
};
