/**
 * Connections: a source's credentials saved on this machine through the
 * `Vault` port, as `source:name`, and the adapter a run builds from one.
 * Their values stay in the adapter: results name a connection and its
 * fields, never a value.
 */
import { CommandInputError } from "@bunny.net/catalogue";
import { Effect, Redacted } from "effect";
import type { StreamImportConnectInput, StreamImportConnectionsRemoveInput } from "../../generated/inputs.ts";
import {
  type ConnectionRef,
  formatRef,
  parseRef,
  readConnection,
  Vault,
  VaultFailed,
} from "../../kernel/ports/index.ts";
import type { ImportConnection, ImportConnectionRemoved, ImportConnections, SourceId, SourceSpec } from "../model.ts";
import { adapterFor, type SourceInput, specOf } from "./sources.ts";

/** A connection's name, as a field holds it. The field's pattern checks it first; this is for a caller that skipped it. */
const refOf = (connection: string) => {
  const ref = parseRef(connection);
  return ref
    ? Effect.succeed(ref)
    : Effect.fail(
        new CommandInputError({
          message: `"${connection}" isn't a connection: name one as source:name (vimeo:work)`,
          hint: "See them with `bunny stream import connections list`.",
        }),
      );
};

/**
 * The adapter for a saved connection: its source's spec, and its values
 * from the vault with the run's own settings. The values stay in the adapter.
 */
export const connected = (
  sources: Readonly<Record<string, SourceSpec>>,
  connection: string,
  settings: Pick<SourceInput, "s3Prefix" | "includeTs" | "urlTtl">,
) =>
  Effect.gen(function* () {
    const ref = yield* refOf(connection);
    const spec = yield* specOf(sources, ref.source);
    const values = yield* readConnection(ref, `bunny stream import connect ${ref.source} --name ${ref.name}`);
    const adapter = yield* adapterFor(ref.source as SourceId, spec, { ...Redacted.value(values), ...settings });
    return { ref, spec, adapter };
  });

/** The run's settings for S3, as an input has them. */
export const settingsOf = (input: {
  readonly s3Prefix?: string;
  readonly includeTs?: boolean;
  readonly urlTtl?: number;
}) => ({
  ...(input.s3Prefix !== undefined ? { s3Prefix: input.s3Prefix } : {}),
  ...(input.includeTs !== undefined ? { includeTs: input.includeTs } : {}),
  ...(input.urlTtl !== undefined ? { urlTtl: input.urlTtl } : {}),
});

/** A connection's fields, as their flags: names, never values. */
const fieldsOf = (values: Readonly<Record<string, unknown>>) =>
  Object.keys(values)
    .sort()
    .map((key) => key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`));

/**
 * `stream import connect`: save a source's credentials (and the account,
 * bucket or site they're for) on this machine, as `source:name`. Returns
 * where they went and which fields, never a value.
 */
export const connect = (
  sources: Readonly<Record<string, SourceSpec>>,
  input: StreamImportConnectInput,
): Effect.Effect<ImportConnection, CommandInputError | VaultFailed, Vault> =>
  Effect.gen(function* () {
    yield* specOf(sources, input.source);
    const { source, name, ...rest } = input;
    const values: Record<string, string> = {};
    for (const [key, value] of Object.entries(rest)) {
      if (value !== undefined && value !== "") values[key] = String(value);
    }
    const ref: ConnectionRef = { source, name };
    const vault = yield* Vault;
    const saved = yield* vault.save(ref, Redacted.make(values));
    return {
      connection: formatRef(ref),
      source,
      name,
      savedAt: saved.savedAt,
      store: saved.store,
      fields: fieldsOf(values),
    };
  });

/** `stream import connections list`: what's saved, by name and when; never a value. */
export const listConnections = (): Effect.Effect<ImportConnections, VaultFailed, Vault> =>
  Vault.pipe(
    Effect.flatMap((vault) => vault.list()),
    Effect.map((saved) => ({
      connections: saved.map((each) => ({ connection: formatRef(each), ...each })),
    })),
  );

/** `stream import connections remove`: a connection gone from this machine. */
export const removeConnection = (
  input: StreamImportConnectionsRemoveInput,
): Effect.Effect<ImportConnectionRemoved, CommandInputError | VaultFailed, Vault> =>
  Effect.gen(function* () {
    const ref = yield* refOf(input.connection);
    const removed = yield* (yield* Vault).remove(ref);
    if (!removed) {
      return yield* new VaultFailed({
        reason: `There's no saved connection ${formatRef(ref)}`,
        hint: "See them with `bunny stream import connections list`.",
      });
    }
    return { connection: formatRef(ref), removed };
  });
