import type { AdapterClient, AdapterStatement } from "./client.ts";

/** What `node:sqlite` and `bun:sqlite` databases share; each names a statement's columns its own way. */
export interface SqliteDatabase {
  prepare(sql: string): {
    all(...values: never[]): unknown[];
    columns?(): { name: string }[];
    columnNames?: string[];
  };
}

/**
 * Back the adapter surface with a local SQLite file or `:memory:`. Meant for
 * tests and the local playground; production goes through the HTTP client.
 */
export function sqliteClient(db: SqliteDatabase): AdapterClient {
  const statement = (sql: string, values: unknown[]): AdapterStatement => ({
    bind: (...next: unknown[]) => statement(sql, next),
    run: async () => {
      const query = db.prepare(sql);
      const rows = query.all(...(values as never[])) as Record<
        string,
        unknown
      >[];
      const columns =
        query.columns?.().map(({ name }) => name) ?? query.columnNames ?? [];
      return { rows, columns };
    },
  });
  return { prepare: (sql) => statement(sql, []) };
}
