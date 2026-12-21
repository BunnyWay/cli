/**
 * The `Sql` port, live (`@bunny.net/domain`'s `kernel/ports/sql.ts`): SQL
 * sent to a Bunny Database at its own address, as the released CLI sends it.
 *
 * Credentials are made here, never given: the database's address from the
 * API (`db.get`), then a token for it (`db.tokens.create`), read-only for
 * statements that only read and full access otherwise, expiring after 30
 * minutes. Each is made once per run and database, again only when it's
 * about to expire. The token is held `Redacted` and goes nowhere but the
 * `Authorization` header of a request to an encrypted address: never to a
 * use case, a plan, a trace (the overlay withholds `Token`) or the screen.
 *
 * The wire is `@bunny.net/database-client` (libSQL's pipeline over HTTPS,
 * no native driver), so `SqlConnector` is what tests swap: an in-memory
 * SQLite behind the same token-making adapter.
 */
import { Api, type ApiError, read } from "@bunny.net/catalogue";
import { connect, type RawResult } from "@bunny.net/database-client";
import { Sql, SqlFailed, type SqlResult, type SqlStatement } from "@bunny.net/domain";
import { Clock, Context, Effect, Layer, Redacted } from "effect";

/** How long a token made for a run lasts. */
export const TOKEN_MINUTES = 30;

/** Made again when it has less than this left. */
const MARGIN_MS = 60_000;

/** One database, at its address, with a token: what the port runs statements over. */
export interface SqlConnection {
  readonly run: (statements: ReadonlyArray<SqlStatement>) => Effect.Effect<ReadonlyArray<SqlResult>, SqlFailed>;
  readonly transaction: (statements: ReadonlyArray<SqlStatement>) => Effect.Effect<ReadonlyArray<SqlResult>, SqlFailed>;
}

export type SqlConnector = (database: string, url: string, token: Redacted.Redacted<string>) => SqlConnection;

const failure = (database: string, error: unknown, statement?: number) => {
  const indexed = error as { readonly batchIndex?: unknown; readonly message?: unknown };
  const index = typeof indexed.batchIndex === "number" ? indexed.batchIndex + 1 : statement;
  return new SqlFailed({
    database,
    reason: error instanceof Error ? error.message : String(error),
    ...(index !== undefined ? { statement: index } : {}),
  });
};

/** libSQL over HTTPS, through the released CLI's own client, over `fetch` (a test's fake one). */
export const libsqlOver =
  (fetch: typeof globalThis.fetch): SqlConnector =>
  (database, url, token) => {
    const db = connect({ url, authToken: Redacted.value(token), fetch, headers: { "User-Agent": "bunny-cli (db)" } });
    const prepare = (statement: SqlStatement) => db.prepare(statement.sql).bind(...(statement.args ?? []));
    // The client's values can be booleans in its types, never from the server: SQLite has none.
    const answer = (raw: RawResult): SqlResult => ({
      columns: raw.columns,
      rows: raw.rows.map((row) => row.map((value) => (typeof value === "boolean" ? Number(value) : value))),
      rowsAffected: raw.rowsAffected,
      ...(raw.lastInsertRowid !== null ? { lastInsertRowid: raw.lastInsertRowid } : {}),
    });
    return {
      run: (statements) =>
        Effect.forEach(statements, (statement, index) =>
          Effect.tryPromise({
            try: () => prepare(statement).runRaw(),
            catch: (error) => failure(database, error, statements.length > 1 ? index + 1 : undefined),
          }).pipe(Effect.map(answer)),
        ),
      // One request: every statement in one transaction, foreign keys off, the write lock taken up front.
      transaction: (statements) =>
        Effect.tryPromise({
          try: () => db.batchRaw(statements.map(prepare), { foreignKeys: false, mode: "immediate" }),
          catch: (error) => failure(database, error),
        }).pipe(Effect.map((results) => results.map(answer))),
    };
  };

export const libsqlConnector: SqlConnector = (database, url, token) =>
  libsqlOver(globalThis.fetch)(database, url, token);

/** How the live adapter reaches a database. Tests swap in an in-memory SQLite. */
export const SqlConnector = Context.Reference<SqlConnector>("bunny/cli/SqlConnector", {
  defaultValue: () => libsqlConnector,
});

/**
 * Traffic to it is encrypted, so a token may go there. `libsql://` is, unless
 * it opts out with `?tls=0`, which the client turns into plain `http:`.
 */
export const isEncrypted = (url: string) => {
  try {
    const parsed = new URL(url);
    return ["libsql:", "https:", "wss:"].includes(parsed.protocol) && parsed.searchParams.get("tls") !== "0";
  } catch {
    return false;
  }
};

type Access = "read-only" | "full-access";

/** The port over the run's `Api` (for addresses and tokens) and `SqlConnector`. */
export const sqlLive: Layer.Layer<Sql, never, Api> = Layer.effect(
  Sql,
  Effect.gen(function* () {
    const api = yield* Api;
    const connector = yield* SqlConnector;
    const open = new Map<string, { readonly expires: number; readonly connection: SqlConnection }>();
    const viaApi = <A>(effect: Effect.Effect<A, ApiError, Api>) => Effect.provideService(effect, Api, api);

    const connection = (database: string, access: Access) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        // A full-access token reads too, so one is enough for a run that does both.
        for (const key of access === "read-only"
          ? [`${database} full-access`, `${database} read-only`]
          : [`${database} full-access`]) {
          const cached = open.get(key);
          if (cached && cached.expires - MARGIN_MS > now) return cached.connection;
        }
        const found = yield* viaApi(read("db.get", { params: { db_id: database as never } }));
        const url = found.Db.Url;
        if (!isEncrypted(url)) {
          return yield* new SqlFailed({
            database,
            reason: `${database} answers at ${url}, which isn't encrypted, so no token is sent there`,
          });
        }
        const expires = now + TOKEN_MINUTES * 60_000;
        const made = yield* viaApi(
          read("db.tokens.create", {
            params: { db_id: database as never },
            body: { Authorization: access, ExpiresAt: new Date(expires).toISOString() },
          }),
        );
        const connected = connector(database, url, Redacted.make(made.Token));
        open.set(`${database} ${access}`, { expires, connection: connected });
        return connected;
      });

    return {
      run: (database, statements, options) =>
        Effect.flatMap(connection(database, options?.readOnly ? "read-only" : "full-access"), (open) =>
          open.run(statements),
        ),
      transaction: (database, statements) =>
        Effect.flatMap(connection(database, "full-access"), (open) => open.transaction(statements)),
    };
  }),
);
