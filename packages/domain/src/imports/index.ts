/**
 * Importing a library into Stream from another platform. The object (its
 * actions, the source choice, every source's credential fields with their
 * env defaults, and each source as data: label, tag, hosts, auth) is in
 * generator/overlay/stream.ts → the IR. What data can't say is here:
 *
 * - `stream.import.start`: list the source, skip what the library holds by
 *   its tags, make collections for folders, have Stream fetch the rest by URL.
 * - `stream.import.status`: what the library holds from a source, and how far along it is.
 * - `stream.import.sources`: the sources and their credentials, from `args`.
 * - `stream.import.preview`: what a saved connection would import.
 * - `stream.import.connect`, `stream.import.connections.list|remove`: the
 *   connections saved on this machine, through `Vault`.
 * - `stream.import.limits`, `stream.import.connection`: what clauses can't state.
 */
import { Effect, Schema } from "effect";
import type { HandlerContext, Handlers } from "../kernel/from-ir.ts";
import {
  connectionLimits,
  ImportConnection,
  ImportConnectionRemoved,
  ImportConnections,
  ImportPreview,
  ImportRun,
  ImportSources,
  ImportStatus,
  importLimits,
  SourceArgs,
  SourcesArgs,
} from "./model.ts";
import { connect, listConnections, removeConnection } from "./usecases/connections.ts";
import { previewImport } from "./usecases/preview.ts";
import { importStatus, startImport } from "./usecases/run.ts";
import { importSources } from "./usecases/sources.ts";

export { sha256 } from "../kernel/ports/index.ts";
export * from "./model.ts";
export { adapterFor, type SourceInput, signS3 } from "./usecases/sources.ts";

/** The sources the overlay declares, from the action's `args` in the IR. */
const argsOf = <S extends Schema.Top>(schema: S, context: HandlerContext): S["Type"] =>
  Schema.decodeUnknownSync(schema as unknown as Schema.Decoder<S["Type"]>)(context.action.args);

export const handlers: Handlers = {
  outputs: {
    ImportRun,
    ImportStatus,
    ImportSources,
    ImportPreview,
    ImportConnection,
    ImportConnections,
    ImportConnectionRemoved,
  },
  actions: {
    "stream.import.start": (context, id, input) =>
      Effect.suspend(() => startImport(argsOf(SourceArgs, context).sources, id, input)),
    "stream.import.preview": (context, _, input) =>
      Effect.suspend(() => previewImport(argsOf(SourceArgs, context).sources, input)),
    "stream.import.connect": (context, _, input) =>
      Effect.suspend(() => connect(argsOf(SourceArgs, context).sources, input)),
    "stream.import.connections.list": () => listConnections(),
    "stream.import.connections.remove": (_, __, input) => removeConnection(input),
    "stream.import.status": (context, id, input) =>
      Effect.suspend(() => importStatus(argsOf(SourceArgs, context).sources, id, input)),
    "stream.import.sources": (context, _, input) =>
      Effect.suspend(() => {
        const args = argsOf(SourcesArgs, context);
        return importSources(args.sources, args.fields, input);
      }),
  },
  rules: {
    "stream.import.limits": (value) => importLimits(value as Parameters<typeof importLimits>[0]),
    "stream.import.connection": (value) => connectionLimits(value as Parameters<typeof connectionLimits>[0]),
  },
};
