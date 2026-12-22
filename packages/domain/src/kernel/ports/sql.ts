/**
 * The port to a Bunny Database's rows: SQL, sent to the database's own
 * address with a short-lived token. The CLI's adapter makes the token
 * through the `Api` port (`db.tokens.create`, read-only or full access,
 * expiring after 30 minutes) and talks libSQL over HTTPS
 * (`packages/cli/src/sql.ts`); nothing below it ever holds the token, so a
 * use case can't print it, and a test needs no account.
 *
 * Why a port and not a client in use cases: a dry run needs to say what it
 * would run (`readOnly` statements still run, over a read-only token, so a
 * migration plan knows what's applied), tests run real SQL on an in-memory
 * SQLite, and an action that reads or changes rows says so in the IR
 * (`needs: ["sql"]`), so MCP never offers it: an agent would be reading a
 * customer's data.
 */
import type { ApiError } from "@bunny.net/catalogue";
import { Context, Data, Effect, Layer } from "effect";
import type { LocalPlan } from "./plan.ts";

/** What a column holds: SQLite's types. Integers past 2^53 come back as `bigint`. */
export type SqlValue = null | string | number | bigint | Uint8Array;

export interface SqlStatement {
  readonly sql: string;
  /** Bound to `?` in order. */
  readonly args?: ReadonlyArray<SqlValue>;
}

export interface SqlResult {
  readonly columns: ReadonlyArray<string>;
  /** In column order, so two columns of one name both survive. */
  readonly rows: ReadonlyArray<ReadonlyArray<SqlValue>>;
  readonly rowsAffected: number;
  readonly lastInsertRowid?: number | bigint;
}

export interface SqlOptions {
  /**
   * It only reads (`SELECT … FROM sqlite_master`), so a dry run runs it,
   * and the adapter sends it with a read-only token.
   */
  readonly readOnly?: boolean;
}

export interface TransactionOptions {
  /** Enforce foreign keys, as the database does for statements run on their own. */
  readonly foreignKeys?: boolean;
}

/** The database said no (a syntax error, a constraint), or couldn't be reached. */
export class SqlFailed extends Data.TaggedError("SqlFailed")<{
  readonly database: string;
  readonly reason: string;
  /** Which statement of the request, from 1, when there were several. */
  readonly statement?: number;
  /** What to do about it. */
  readonly hint?: string;
}> {
  override get message() {
    return this.statement === undefined ? this.reason : `Statement ${this.statement}: ${this.reason}`;
  }
}

/**
 * Reaching a database needs the API first (its address, a token), so the
 * API's own failures come through as they are: no key, no network, no such
 * database.
 */
export interface SqlService {
  /** Each statement on its own, in order, stopping at the first that fails. */
  readonly run: (
    database: string,
    statements: ReadonlyArray<SqlStatement>,
    options?: SqlOptions,
  ) => Effect.Effect<ReadonlyArray<SqlResult>, SqlFailed | ApiError>;
  /**
   * Every statement in one transaction, with foreign keys off (a migration
   * that rebuilds a table) unless `foreignKeys`: all of them land, or none.
   */
  readonly transaction: (
    database: string,
    statements: ReadonlyArray<SqlStatement>,
    options?: TransactionOptions,
  ) => Effect.Effect<ReadonlyArray<SqlResult>, SqlFailed | ApiError>;
}

export class Sql extends Context.Service<Sql, SqlService>()("@bunny.net/domain/Sql") {}

/** One line of SQL for plans and messages: whitespace collapsed. */
export const oneLine = (sql: string) => sql.replace(/\s+/g, " ").trim();

const EMPTY: SqlResult = { columns: [], rows: [], rowsAffected: 0 };

/**
 * The port for a dry run, over the port it wraps: `readOnly` statements run,
 * anything else is recorded in `plan`, SQL and all, and answered with no rows.
 */
export const sqlPlanning = (plan: LocalPlan): Layer.Layer<Sql, never, Sql> =>
  Layer.effect(
    Sql,
    Effect.map(Sql, (through) => {
      const record = (database: string, statements: ReadonlyArray<SqlStatement>, how: string) =>
        Effect.sync(() => {
          plan.steps.push(
            `would run on ${database}${how}:\n${statements
              .map((statement) => `       ${oneLine(statement.sql)};`)
              .join("\n")}`,
          );
          return statements.map(() => EMPTY);
        });
      return {
        run: (database, statements, options) =>
          options?.readOnly ? through.run(database, statements, options) : record(database, statements, ""),
        transaction: (database, statements) => record(database, statements, ", in one transaction"),
      };
    }),
  );

/**
 * A database the test adapter runs statements on, one at a time: an
 * in-memory SQLite in tests (`node:sqlite`, which the domain can't import
 * itself). It throws what the database says.
 */
export interface SqlEngine {
  readonly execute: (statement: SqlStatement) => SqlResult;
}

const failed = (database: string, error: unknown, statement?: number) =>
  new SqlFailed({
    database,
    reason: error instanceof Error ? error.message : String(error),
    ...(statement !== undefined ? { statement } : {}),
  });

/** `run` and `transaction` over one engine, with the libSQL client's semantics. */
export const engineSession = (database: string, engine: SqlEngine) => ({
  run: (statements: ReadonlyArray<SqlStatement>) =>
    Effect.suspend(() => {
      const results: Array<SqlResult> = [];
      for (const [index, statement] of statements.entries()) {
        try {
          results.push(engine.execute(statement));
        } catch (error) {
          return Effect.fail(failed(database, error, statements.length > 1 ? index + 1 : undefined));
        }
      }
      return Effect.succeed(results as ReadonlyArray<SqlResult>);
    }),
  transaction: (statements: ReadonlyArray<SqlStatement>, options?: TransactionOptions) =>
    Effect.suspend(() => {
      // SQLite ignores `PRAGMA foreign_keys` inside a transaction, so it brackets it.
      if (!options?.foreignKeys) engine.execute({ sql: "PRAGMA foreign_keys=off" });
      engine.execute({ sql: "BEGIN IMMEDIATE" });
      const results: Array<SqlResult> = [];
      for (const [index, statement] of statements.entries()) {
        try {
          results.push(engine.execute(statement));
        } catch (error) {
          engine.execute({ sql: "ROLLBACK" });
          engine.execute({ sql: "PRAGMA foreign_keys=on" });
          return Effect.fail(failed(database, error, index + 1));
        }
      }
      engine.execute({ sql: "COMMIT" });
      engine.execute({ sql: "PRAGMA foreign_keys=on" });
      return Effect.succeed(results as ReadonlyArray<SqlResult>);
    }),
});

/**
 * The port over engines, for tests: each database by its id. Statements reach
 * `calls` as they're run, with whether they were read-only.
 */
export const sqlInMemory = (
  engines: (database: string) => SqlEngine | undefined,
  calls: Array<{ readonly database: string; readonly sql: string; readonly readOnly: boolean }> = [],
) => {
  const session = (database: string) => {
    const engine = engines(database);
    return engine
      ? Effect.succeed(engineSession(database, engine))
      : Effect.fail(new SqlFailed({ database, reason: "no such database in this test" }));
  };
  const log = (database: string, statements: ReadonlyArray<SqlStatement>, readOnly: boolean) =>
    Effect.sync(() => {
      for (const statement of statements) calls.push({ database, sql: statement.sql, readOnly });
    });
  return Layer.succeed(Sql, {
    run: (database, statements, options) =>
      Effect.andThen(log(database, statements, options?.readOnly === true), () =>
        Effect.flatMap(session(database), (open) => open.run(statements)),
      ),
    transaction: (database, statements, options) =>
      Effect.andThen(log(database, statements, false), () =>
        Effect.flatMap(session(database), (open) => open.transaction(statements, options)),
      ),
  });
};
