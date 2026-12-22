/**
 * The `Sql` port, live (`@bunny.net/domain`'s `kernel/ports/sql.ts`): SQL
 * sent to a Bunny Database at its own address, as the released CLI sends it.
 *
 * Credentials are resolved here (`databaseCredentials`): what the flags give,
 * then the project's `.env`, then the API: the database's address (`db.get`)
 * and a token for it (`db.tokens.create`), read-only for statements that only
 * read and full access otherwise, expiring after 30 minutes. Each is made
 * once per run and database, again only when it's about to expire. A token is
 * held `Redacted` and goes nowhere but the `Authorization` header of a
 * request to an encrypted address: never to a use case, a plan, a trace (the
 * overlay withholds `Token`) or the screen.
 *
 * The wire is `@bunny.net/database-client` (libSQL's pipeline over HTTPS,
 * no native driver), so `SqlConnector` is what tests swap: an in-memory
 * SQLite behind the same token-making adapter.
 */
import { Api, type ApiError, CommandInputError, read } from "@bunny.net/catalogue";
import { connect, type RawResult } from "@bunny.net/database-client";
import { Sql, SqlFailed, type SqlResult, type SqlStatement, type TransactionOptions } from "@bunny.net/domain";
import { Clock, Context, Effect, Layer, Path, Redacted } from "effect";
import { readEnvFile } from "./env-file.ts";

/** How long a token made for a run lasts. */
export const TOKEN_MINUTES = 30;

/** Made again when it has less than this left. */
export const MARGIN_MS = 60_000;

/** One database, at its address, with a token: what the port runs statements over. */
export interface SqlConnection {
  readonly run: (statements: ReadonlyArray<SqlStatement>) => Effect.Effect<ReadonlyArray<SqlResult>, SqlFailed>;
  readonly transaction: (
    statements: ReadonlyArray<SqlStatement>,
    options?: TransactionOptions,
  ) => Effect.Effect<ReadonlyArray<SqlResult>, SqlFailed>;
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
      // One request: every statement in one transaction, the write lock taken up front.
      transaction: (statements, options) =>
        Effect.tryPromise({
          try: () =>
            db.batchRaw(statements.map(prepare), { foreignKeys: options?.foreignKeys === true, mode: "immediate" }),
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

/** The same service: host and port, whichever of the encrypted schemes each address uses. */
export const sameEndpoint = (a: string, b: string) => {
  try {
    const [first, second] = [new URL(a), new URL(b)];
    return (
      first.hostname.toLowerCase() === second.hostname.toLowerCase() && (first.port || "443") === (second.port || "443")
    );
  } catch {
    return false;
  }
};

/** An address's host, for messages: never the whole address, which could carry a credential. */
export const hostOf = (url: string) => {
  try {
    return new URL(url).host || "unknown host";
  } catch {
    return "unknown host";
  }
};

const requireEncrypted = (url: string) =>
  isEncrypted(url)
    ? Effect.void
    : Effect.fail(
        new CommandInputError({
          message: "The database's URL must use an encrypted connection",
          hint: "Use the libsql://, https:// or wss:// URL that `bunny db get` shows.",
        }),
      );

// Credentials ---------------------------------------------------------------

export type Access = "read-only" | "full-access";

/** The variables a project connects with, as `bunny db quickstart` saves them. */
export const DATABASE_URL = "BUNNY_DATABASE_URL";
export const DATABASE_TOKEN = "BUNNY_DATABASE_AUTH_TOKEN";

/** What a run is given to reach a database by. Anything missing comes from `.env`, then the API. */
export interface DatabaseGiven {
  /** Its id, when one was given: `.env` is then not read, since it may be another database's. */
  readonly database?: string | undefined;
  readonly url?: string | undefined;
  readonly token?: Redacted.Redacted<string> | undefined;
  /** The `.env` file the address came from. */
  readonly envFile?: string | undefined;
}

export interface DatabaseCredentials {
  readonly url: string;
  readonly token: Redacted.Redacted<string>;
  /** Unknown when an address and a token were enough. */
  readonly database: string | undefined;
  /** The token was made for this run, rather than given or read from `.env`. */
  readonly generated: boolean;
  /** When a generated token stops working, in milliseconds. */
  readonly expires?: number;
}

/** The nearest `.env`, from here up, that sets the database's URL, with the token beside it. */
const nearestEnv = Effect.gen(function* () {
  const path = yield* Path.Path;
  let directory = path.resolve(".");
  while (true) {
    const file = path.join(directory, ".env");
    const { [DATABASE_URL]: url, [DATABASE_TOKEN]: token } = yield* readEnvFile(file);
    if (url) return { file, url, token };
    const parent = path.dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
});

/**
 * The flags, with what `.env` adds. Reads no API. The rules:
 *
 * - An address is encrypted, whoever gave it and whatever token goes there.
 * - A database given by id skips `.env`, which may be another database's.
 * - The token in `.env` goes only to the endpoint of the URL beside it.
 */
export const withDatabaseEnv = (flags: DatabaseGiven) =>
  Effect.gen(function* () {
    if (flags.url !== undefined) yield* requireEncrypted(flags.url);
    if (flags.database !== undefined) return flags;
    const env = yield* nearestEnv;
    if (!env) return flags;
    const url = flags.url ?? env.url;
    yield* requireEncrypted(url);
    const its = isEncrypted(env.url) && sameEndpoint(url, env.url);
    return {
      url,
      token: flags.token ?? (its && env.token ? Redacted.make(env.token) : undefined),
      ...(flags.url === undefined ? { envFile: env.file } : {}),
    } satisfies DatabaseGiven;
  });

/**
 * The rest, from the API, for a database whose id is known: its address, and
 * a token made for it. A token is made only for an address that is encrypted
 * and is that database's own, checked before it's made.
 */
const completed = (database: string, given: DatabaseGiven, access: Access) =>
  Effect.gen(function* () {
    if (given.url !== undefined && given.token !== undefined) {
      return { url: given.url, token: given.token, database, generated: false } satisfies DatabaseCredentials;
    }
    const canonical = (yield* read("db.get", { params: { db_id: database as never } })).Db.Url;
    if (given.url !== undefined && !sameEndpoint(given.url, canonical)) {
      return yield* new CommandInputError({
        message: `The URL given (${hostOf(given.url)}) isn't ${database}'s, so no token is sent there`,
        hint: `Drop it to connect to ${hostOf(canonical)}, or give that URL's own token.`,
      });
    }
    const url = given.url ?? canonical;
    if (!isEncrypted(url)) {
      return yield* new SqlFailed({
        database,
        reason: `${database} answers at ${url}, which isn't encrypted, so no token is sent there`,
      });
    }
    if (given.token !== undefined) {
      return { url, token: given.token, database, generated: false } satisfies DatabaseCredentials;
    }
    const expires = (yield* Clock.currentTimeMillis) + TOKEN_MINUTES * 60_000;
    const made = yield* read("db.tokens.create", {
      params: { db_id: database as never },
      body: { Authorization: access, ExpiresAt: new Date(expires).toISOString() },
    });
    return { url, token: Redacted.make(made.Token), database, generated: true, expires } satisfies DatabaseCredentials;
  });

/** The id of the account's database at an address. */
export const databaseAt = (url: string) =>
  Effect.gen(function* () {
    for (let page = 1; ; page++) {
      const { Items, HasMoreItems } = yield* read("db.list", { params: { page, perPage: 100 } });
      const found = Items.find((each) => sameEndpoint(each.Url, url));
      if (found) return String(found.Id);
      if (!HasMoreItems || Items.length === 0) {
        return yield* new CommandInputError({
          message: `No database of this account is at ${hostOf(url)}`,
          hint: "Check the URL (--url, or BUNNY_DATABASE_URL in .env), or give its token too.",
        });
      }
    }
  });

/**
 * Everything needed to connect to a database: from the flags, then `.env`,
 * then the API (`withDatabaseEnv` and `completed` have the rules). An address
 * and a token need no API at all. Otherwise the database is the one given,
 * else the one at the address, else the one `pick` answers (bunny.jsonc's
 * link, or a question).
 */
export const databaseCredentials = <E, R>(
  flags: DatabaseGiven & { readonly access?: Access },
  pick: Effect.Effect<string, E, R>,
) =>
  Effect.gen(function* () {
    const { access = "full-access", ...asked } = flags;
    const given = yield* withDatabaseEnv(asked);
    if (given.url !== undefined && given.token !== undefined) {
      return {
        url: given.url,
        token: given.token,
        database: given.database,
        generated: false,
      } satisfies DatabaseCredentials;
    }
    const database = given.database ?? (yield* given.url !== undefined ? databaseAt(given.url) : pick);
    return yield* completed(database, given, access);
  });

/**
 * The address and token this run was given, for an action the overlay marks
 * `byAddress` (`targetByAddress` in objects.ts sets it). Empty, the API says both.
 */
export const RunDatabase = Context.Reference<Pick<DatabaseGiven, "url" | "token">>("bunny/cli/RunDatabase", {
  defaultValue: () => ({}),
});

/** The credentials for an action's database, by the id its handler gets: what `RunDatabase` has, then the API. */
export const runCredentials = (database: string, access: Access = "full-access") =>
  Effect.flatMap(RunDatabase, (given) => completed(database, given, access));

/** The port over the run's `Api` (for addresses and tokens) and `SqlConnector`. */
export const sqlLive: Layer.Layer<Sql, never, Api> = Layer.effect(
  Sql,
  Effect.gen(function* () {
    const api = yield* Api;
    const connector = yield* SqlConnector;
    const given = yield* RunDatabase;
    const open = new Map<string, { readonly expires: number; readonly connection: SqlConnection }>();
    const viaApi = <A>(effect: Effect.Effect<A, ApiError | SqlFailed, Api>) =>
      effect.pipe(Effect.provideService(Api, api), Effect.provideService(RunDatabase, given));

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
        const { url, token, generated, expires } = yield* viaApi(runCredentials(database, access));
        const connected = connector(database, url, token);
        // A token that was given does everything it can, for as long as it lasts.
        open.set(`${database} ${generated ? access : "full-access"}`, {
          expires: expires ?? Number.POSITIVE_INFINITY,
          connection: connected,
        });
        return connected;
      });

    return {
      run: (database, statements, options) =>
        Effect.flatMap(connection(database, options?.readOnly ? "read-only" : "full-access"), (open) =>
          open.run(statements),
        ),
      transaction: (database, statements, options) =>
        Effect.flatMap(connection(database, "full-access"), (open) => open.transaction(statements, options)),
    };
  }),
);
