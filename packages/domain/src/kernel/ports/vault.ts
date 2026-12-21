/**
 * The port to connections saved on this machine: another service's
 * credentials (a Vimeo token, an S3 key pair), saved once by a person and
 * named `source:name` (`vimeo:work`). A use case names a connection and gets
 * its values, `Redacted`, to send to that service; nothing it returns,
 * plans, traces or fails with holds them. Listing says which connections
 * there are and when each was saved, never a value.
 *
 * The action that uses one takes only its name, so it takes no secret, and
 * MCP can offer it where `vault` is offered (the stdio server, on the
 * person's own machine): the credentials never pass through an agent's model.
 *
 * | Adapter              | For                                                                       |
 * | -------------------- | ------------------------------------------------------------------------- |
 * | live (`packages/cli`)| The OS keychain through `Process` (secrets on stdin), else a 0600 file    |
 * | `vaultPlanning`      | `--dry-run`: reads pass, a save or removal is `would …`                   |
 * | `vaultInMemory`      | Tests, and the CLI's connection for one run (`vaultWith`)                 |
 */
import { Context, Data, Effect, Layer, Redacted } from "effect";
import type { LocalPlan } from "./plan.ts";

/** A connection's name: `vimeo:work`. */
export interface ConnectionRef {
  readonly source: string;
  readonly name: string;
}

/** What a connection holds: field key to value (`vimeoToken`), all of it treated as secret. */
export type ConnectionValues = Readonly<Record<string, string>>;

/** A connection as a list shows it: never its values. */
export interface SavedConnection {
  readonly source: string;
  readonly name: string;
  /** When it was saved, ISO 8601. */
  readonly savedAt: string;
  /** Where its values are: `macOS Keychain`, `Secret Service`, `file ~/.config/bunny/connections.json`. */
  readonly store: string;
}

/** A source and a name: lower case letters, digits, `-` and `_`, starting with a letter or digit. */
export const CONNECTION_NAME = "[a-z0-9][a-z0-9_-]{0,63}";
/** `source:name`, as an action's field takes it. */
export const CONNECTION_REF = `[a-z0-9]+:${CONNECTION_NAME}`;

export const formatRef = (ref: ConnectionRef) => `${ref.source}:${ref.name}`;

/** `vimeo:work` → its parts; anything else, none. */
export const parseRef = (text: string): ConnectionRef | undefined => {
  const match = new RegExp(`^([a-z0-9]+):(${CONNECTION_NAME})$`).exec(text);
  return match ? { source: match[1] as string, name: match[2] as string } : undefined;
};

/** The vault couldn't be used: a keychain that refused, a file that isn't readable, a connection not found. */
export class VaultFailed extends Data.TaggedError("VaultFailed")<{
  readonly reason: string;
  readonly hint?: string;
}> {
  override get message() {
    return this.reason;
  }
}

export interface VaultService {
  /** Save (or replace) a connection's values. */
  readonly save: (
    ref: ConnectionRef,
    values: Redacted.Redacted<ConnectionValues>,
  ) => Effect.Effect<SavedConnection, VaultFailed>;
  /** A connection's values; none when there's no such connection. */
  readonly read: (ref: ConnectionRef) => Effect.Effect<Redacted.Redacted<ConnectionValues> | undefined, VaultFailed>;
  /** Every saved connection, without values. */
  readonly list: () => Effect.Effect<ReadonlyArray<SavedConnection>, VaultFailed>;
  /** Remove a connection: whether there was one. */
  readonly remove: (ref: ConnectionRef) => Effect.Effect<boolean, VaultFailed>;
}

export class Vault extends Context.Service<Vault, VaultService>()("@bunny.net/domain/Vault") {}

/**
 * A connection's values, or a failure saying how to save one. What a use
 * case calls: the failure names the connection, never a value.
 */
export const readConnection = (ref: ConnectionRef, saveWith: string) =>
  Effect.flatMap(Vault, (vault) =>
    Effect.flatMap(vault.read(ref), (values) =>
      values
        ? Effect.succeed(values)
        : Effect.fail(
            new VaultFailed({
              reason: `There's no saved connection ${formatRef(ref)}`,
              hint: `Save one with \`${saveWith}\`, or see them with \`bunny stream import connections list\`.`,
            }),
          ),
    ),
  );

/**
 * The port for a dry run, over the one it wraps: reading and listing pass
 * (they change nothing); a save or a removal is recorded and not made. The
 * plan names the connection, never a value.
 */
export const vaultPlanning = (plan: LocalPlan): Layer.Layer<Vault, never, Vault> =>
  Layer.effect(
    Vault,
    Effect.map(Vault, (through) => ({
      ...through,
      save: (ref) =>
        Effect.sync(() => {
          plan.steps.push(`would save the connection ${formatRef(ref)} on this machine`);
          return { ...ref, savedAt: new Date(0).toISOString(), store: "not saved (dry run)" };
        }),
      remove: (ref) =>
        Effect.map(through.read(ref), (values) => {
          plan.steps.push(`would remove the connection ${formatRef(ref)} from this machine`);
          return values !== undefined;
        }),
    })),
  );

/** A saved connection in memory: its values and when. */
export interface MemoryConnection {
  readonly values: ConnectionValues;
  readonly savedAt: string;
}

/**
 * Connections in memory, keyed `source:name`: for tests, and what the CLI
 * holds for a single run. Nothing is written anywhere.
 */
export const vaultInMemory = (
  entries: Map<string, MemoryConnection> = new Map(),
  options: { readonly store?: string; readonly now?: () => Date } = {},
): Layer.Layer<Vault> => {
  const store = options.store ?? "memory";
  const now = options.now ?? (() => new Date());
  return Layer.succeed(Vault, {
    save: (ref, values) =>
      Effect.sync(() => {
        const savedAt = now().toISOString();
        entries.set(formatRef(ref), { values: { ...Redacted.value(values) }, savedAt });
        return { ...ref, savedAt, store };
      }),
    read: (ref) =>
      Effect.sync(() => {
        const found = entries.get(formatRef(ref));
        return found ? Redacted.make(found.values) : undefined;
      }),
    list: () =>
      Effect.sync(() =>
        [...entries.entries()]
          .flatMap(([key, { savedAt }]) => {
            const ref = parseRef(key);
            return ref ? [{ ...ref, savedAt, store }] : [];
          })
          .sort((a, b) => formatRef(a).localeCompare(formatRef(b))),
      ),
    remove: (ref) => Effect.sync(() => entries.delete(formatRef(ref))),
  });
};

/**
 * The vault it wraps, with one more connection that's held for this run
 * only: read first, never listed, saved or removed. How the CLI runs an
 * action on credentials given as flags or variables without saving them.
 */
export const vaultWith = (
  ref: ConnectionRef,
  values: Redacted.Redacted<ConnectionValues>,
): Layer.Layer<Vault, never, Vault> =>
  Layer.effect(
    Vault,
    Effect.map(Vault, (through) => ({
      ...through,
      read: (asked) =>
        asked.source === ref.source && asked.name === ref.name ? Effect.succeed(values) : through.read(asked),
    })),
  );
