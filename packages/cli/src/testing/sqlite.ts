/**
 * A database for tests: an in-memory SQLite (`node:sqlite`), answering as
 * the `Sql` port's engines do. Real SQL, no account, no network.
 */
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { SqlEngine, SqlValue } from "@bunny.net/domain";

export const sqliteEngine = (
  db: DatabaseSync = new DatabaseSync(":memory:"),
): SqlEngine & { readonly db: DatabaseSync } => ({
  db,
  execute: ({ sql, args = [] }) => {
    const statement = db.prepare(sql);
    const bound = args as ReadonlyArray<SQLInputValue>;
    const columns = statement.columns().map((column) => column.name);
    if (columns.length > 0) {
      statement.setReturnArrays(true);
      const rows = statement.all(...bound) as unknown as ReadonlyArray<ReadonlyArray<SqlValue>>;
      return { columns, rows, rowsAffected: 0 };
    }
    const done = statement.run(...bound);
    return { columns: [], rows: [], rowsAffected: Number(done.changes), lastInsertRowid: done.lastInsertRowid };
  },
});
