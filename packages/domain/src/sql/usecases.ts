/**
 * Running SQL on a database, through the `Sql` port, and its migration
 * files, through the `Workspace` port. Nothing here holds a token: the
 * port's adapter makes one for the database (read-only for what only reads).
 *
 * - The shell runs statements one after another, stopping at the first that
 *   fails, a `.sql` file whole or not at all, or a dot-command (`.tables`,
 *   `.schema`, `.dump`) built from SQLite's own catalogue. Every
 *   dot-command only reads, but `.read` and `.truncate`. What belongs to a
 *   session at a terminal (`.mode`, `.save`, history) is the interface's.
 * - Migrations are `*.sql` files applied in name order. Each runs with its
 *   tracking row in one transaction (foreign keys off), so it lands and is
 *   recorded, or neither. Every file is parsed before the first write, and
 *   the table is only made once something will be applied.
 */
import { CommandInputError } from "@bunny.net/catalogue";
import { Effect } from "effect";
import type {
  DbMigrationsApplyInput,
  DbMigrationsCreateInput,
  DbMigrationsListInput,
  DbShellInput,
} from "../generated/inputs.ts";
import type { DatabaseId } from "../kernel/ids.ts";
import {
  insideWorkspace,
  joinPath,
  Sql,
  SqlFailed,
  type SqlResult,
  type SqlStatement,
  type SqlValue,
  sha256,
  Workspace,
  type WorkspaceFailed,
} from "../kernel/ports/index.ts";
import { appliedFrom, shown, sqlRowsFrom } from "./mapping.ts";
import {
  type AppliedMigration,
  checksumText,
  controlsTransaction,
  DEFAULT_MIGRATIONS_DIR,
  DRIFT,
  driftSummary,
  FALLBACK_MIGRATIONS_DIRS,
  MIGRATIONS_TABLE,
  type MigrationFile,
  migrationStatuses,
  nextSequence,
  patternProblem,
  quoteName,
  quoteText,
  type SqlMode,
  segmentMatcher,
  slugify,
  splitStatements,
} from "./model.ts";

const READ_ONLY = { readOnly: true } as const;
const EMPTY: SqlResult = { columns: [], rows: [], rowsAffected: 0 };

/** One statement that only reads, and its answer. */
const read = (database: string, sql: string, args: ReadonlyArray<SqlValue> = []) =>
  Effect.map(
    Sql.use((port) => port.run(database, [{ sql, args }], READ_ONLY)),
    (answers) => answers[0] ?? EMPTY,
  );

const statementsOf = (sql: string, what: string) => {
  const split = splitStatements(sql);
  if ("problem" in split) {
    return Effect.fail(new CommandInputError({ message: `Couldn't read ${what}: ${split.problem}` }));
  }
  if (split.statements.length === 0) return Effect.fail(new CommandInputError({ message: `No SQL in ${what}` }));
  return Effect.succeed(split.statements);
};

// The shell ----------------------------------------------------------------

/** How results are shown: masked or not, and laid out how. */
interface Show {
  readonly unmask: boolean;
  readonly mode?: SqlMode | undefined;
}

/** Refuses `BEGIN` and the like: `ROLLBACK` would undo nothing. */
const noTransaction = (statements: ReadonlyArray<string>, hint: string) => {
  const control = statements.find(controlsTransaction);
  return control === undefined
    ? Effect.void
    : Effect.fail(
        new CommandInputError({ message: `${control.split(/\s/)[0]?.toUpperCase()} doesn't work here`, hint }),
      );
};

/** The statements in `sql`, run in order: what each did, with its rows. */
const runStatements = (database: DatabaseId, sql: string, show: Show) =>
  Effect.gen(function* () {
    const statements = yield* statementsOf(sql, "the SQL given");
    yield* noTransaction(
      statements,
      "Each statement takes effect on its own. Put them in a .sql file to run them in one transaction.",
    );
    const answers = yield* Sql.use((port) =>
      port.run(
        database,
        statements.map((statement): SqlStatement => ({ sql: statement })),
      ),
    ).pipe(
      Effect.catchTag("SqlFailed", (error) =>
        Effect.fail(
          (error.statement ?? 1) > 1
            ? new SqlFailed({
                ...error,
                hint: "The statements before it ran. Put them in a .sql file to run all of them or none.",
              })
            : error,
        ),
      ),
    );
    return sqlRowsFrom(database, statements, answers, show);
  });

/** A file's statements, in one transaction: all of them land, or none. */
const runFile = (database: DatabaseId, path: string, show: Show) =>
  Effect.gen(function* () {
    const sql = yield* Workspace.use((files) => files.read(path));
    if (sql === undefined) {
      return yield* new CommandInputError({
        message: `No file ${path} here`,
        hint: "Paths are relative to the working directory.",
      });
    }
    const statements = yield* statementsOf(sql, path);
    yield* noTransaction(statements, `${path} already runs in one transaction: take that statement out.`);
    const answers = yield* Sql.use((port) =>
      port.transaction(
        database,
        statements.map((statement): SqlStatement => ({ sql: statement })),
        { foreignKeys: true },
      ),
    );
    return sqlRowsFrom(database, statements, answers, show);
  });

export const SHELL_HELP = `Schema
  .tables           List the tables
  .describe TABLE   A table's columns
  .schema [TABLE]   CREATE statements
  .indexes [TABLE]  Indexes
  .fk TABLE         A table's foreign keys
  .er               Every table's columns and what they reference

Data
  .count TABLE      Count a table's rows (reads every row: it counts against your read quota)
  .size TABLE       A table's rows, columns and indexes (reads every row)
  .dump [TABLE]     Schema and data as SQL (reads every row, masks nothing)
  .truncate TABLE   Delete a table's rows, once you've confirmed it
  .read FILE        Run the SQL in a file here, in one transaction

In the shell
  .save NAME        Save the last statement that ran as a view
  .view NAME        Run a saved view
  .views            List the saved views
  .unsave NAME      Delete a saved view
  .mode [MODE]      How results are shown: default, table, json, csv or markdown
  .timing           Show how long each statement takes, or stop
  .mask, .unmask    Hide or show columns that look sensitive (password, token, email, ...)
  .clear-history    Forget what was typed, here and in earlier shells
  .quit             Leave the shell (or Ctrl+D)

  .help             This help`;

const needsTable = (command: string, table: string | undefined) =>
  table ? Effect.succeed(table) : Effect.fail(new CommandInputError({ message: `Usage: ${command} TABLE` }));

const noTable = (table: string) =>
  new CommandInputError({ message: `No table named ${table}`, hint: "Run .tables to see them." });

/** A value as a SQL literal, for `.dump`. */
const literal = (value: SqlValue) => {
  if (value === null) return "NULL";
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  if (value instanceof Uint8Array) return String(shown(value));
  return quoteText(value);
};

const tableNames = (database: string) =>
  Effect.map(read(database, "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"), (answer) =>
    answer.rows.map((row) => String(row[0])),
  );

/**
 * Schema and data as SQL that `.read` takes back: the tables, their rows,
 * then what's built on them. Foreign keys are checked at the end, since a
 * row can come before the one it references. SQLite's own tables, and
 * those behind a full-text index, make themselves.
 */
const dump = (database: string, table: string | undefined) =>
  Effect.gen(function* () {
    const listed = yield* read(
      database,
      "SELECT name FROM pragma_table_list WHERE schema = 'main' AND type IN ('table', 'virtual') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name",
    );
    const names = listed.rows.map((row) => String(row[0]));
    if (table !== undefined && !names.includes(table)) return yield* noTable(table);
    const tables = yield* Effect.forEach(table === undefined ? names : [table], (name) =>
      Effect.gen(function* () {
        const schema = yield* read(database, "SELECT sql FROM sqlite_master WHERE type='table' AND name = ?", [name]);
        // Leaves out generated columns, which take no value.
        const info = yield* read(database, "SELECT name FROM pragma_table_info(?)", [name]);
        const columns = info.rows.map((row) => quoteName(String(row[0]))).join(", ");
        const data = yield* read(database, `SELECT ${columns} FROM ${quoteName(name)}`);
        return {
          schema: `${String(schema.rows[0]?.[0])};`,
          inserts: data.rows.map(
            (row) => `INSERT INTO ${quoteName(name)} (${columns}) VALUES (${row.map(literal).join(", ")});`,
          ),
        };
      }),
    );
    const rest = yield* read(
      database,
      "SELECT sql, tbl_name FROM sqlite_master WHERE type IN ('index', 'trigger', 'view') AND sql IS NOT NULL ORDER BY rowid",
    );
    const built = rest.rows.filter((row) => table === undefined || row[1] === table).map((row) => `${String(row[0])};`);
    const parts = [
      ["PRAGMA defer_foreign_keys = ON;"],
      tables.map((each) => each.schema),
      ...tables.map((each) => each.inserts),
      built,
    ];
    return parts
      .filter((lines) => lines.length > 0)
      .map((lines) => lines.join("\n"))
      .join("\n\n");
  });

const deleted = (rows: number) => `${rows} row${rows === 1 ? "" : "s"} deleted`;

/** A dot-command: what it reads, as rows or as SQL text. Only `.read` and `.truncate` can change anything. */
const dotCommand = (database: DatabaseId, text: string, show: Show) =>
  Effect.gen(function* () {
    const [command = "", table] = text.replace(/;+$/, "").trim().split(/\s+/);
    const rows = (sql: string, answer: SqlResult) => sqlRowsFrom(database, [sql], [answer], show);
    const one = (sql: string, args: ReadonlyArray<SqlValue> = []) =>
      Effect.map(read(database, sql, args), (answer) => rows(sql, answer));
    switch (command.toLowerCase()) {
      case ".help":
        return SHELL_HELP;
      case ".tables":
        return yield* one("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name");
      case ".schema": {
        const answer = table
          ? yield* read(database, "SELECT sql FROM sqlite_master WHERE name = ? AND sql IS NOT NULL", [table])
          : yield* read(database, "SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY name");
        if (table && answer.rows.length === 0) return yield* noTable(table);
        // Rows where something else reads them; otherwise SQL to paste.
        if (show.mode === "json" || show.mode === "csv") return rows(".schema", answer);
        return answer.rows.map((row) => `${String(row[0])};`).join("\n");
      }
      case ".indexes":
        return yield* table
          ? one(
              "SELECT name, tbl_name AS 'table' FROM sqlite_master WHERE type='index' AND tbl_name = ? ORDER BY name",
              [table],
            )
          : one("SELECT name, tbl_name AS 'table' FROM sqlite_master WHERE type='index' ORDER BY tbl_name, name");
      case ".describe": {
        const name = yield* needsTable(".describe", table);
        const sql = `SELECT name, type, CASE WHEN "notnull" THEN 'NOT NULL' ELSE '' END AS nullable, dflt_value AS default_value, CASE WHEN pk THEN 'YES' ELSE '' END AS primary_key FROM pragma_table_info(?)`;
        const answer = yield* read(database, sql, [name]);
        if (answer.rows.length === 0) return yield* noTable(name);
        return rows(sql, answer);
      }
      case ".fk": {
        const name = yield* needsTable(".fk", table);
        return yield* one(
          `SELECT id, "table" AS referenced_table, "from" AS column_name, "to" AS referenced_column, on_update, on_delete FROM pragma_foreign_key_list(?)`,
          [name],
        );
      }
      case ".er": {
        const answers = yield* Effect.forEach(yield* tableNames(database), (name) =>
          Effect.all([
            read(database, "SELECT name, type, pk FROM pragma_table_info(?)", [name]),
            read(database, `SELECT "from", "table", "to" FROM pragma_foreign_key_list(?)`, [name]),
          ]).pipe(
            Effect.map(([columns, keys]) =>
              columns.rows.map((column): ReadonlyArray<SqlValue> => {
                const key = keys.rows.find((each) => each[0] === column[0]);
                return [
                  name,
                  column[0] ?? null,
                  column[1] ?? null,
                  column[2] ? "PK" : "",
                  key ? `${key[1]}.${key[2]}` : "",
                ];
              }),
            ),
          ),
        );
        return rows(".er", {
          columns: ["table", "column", "type", "key", "references"],
          rows: answers.flat(),
          rowsAffected: 0,
        });
      }
      case ".count": {
        const name = yield* needsTable(".count", table);
        return yield* one(`SELECT COUNT(*) AS count FROM ${quoteName(name)}`);
      }
      case ".size": {
        const name = yield* needsTable(".size", table);
        if (!(yield* tableNames(database)).includes(name)) return yield* noTable(name);
        const [count, columns, indexes] = yield* Effect.all([
          read(database, `SELECT COUNT(*) FROM ${quoteName(name)}`),
          read(database, "SELECT COUNT(*) FROM pragma_table_info(?)", [name]),
          read(database, "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND tbl_name = ?", [name]),
        ]);
        return rows(".size", {
          columns: ["table", "rows", "columns", "indexes"],
          rows: [[name, count.rows[0]?.[0] ?? 0, columns.rows[0]?.[0] ?? 0, indexes.rows[0]?.[0] ?? 0]],
          rowsAffected: 0,
        });
      }
      case ".dump":
        return yield* dump(database, table);
      case ".read": {
        if (!table) return yield* new CommandInputError({ message: "Usage: .read FILE" });
        return yield* runFile(database, table, show);
      }
      // It doesn't ask: the interface does first (the action's `session.confirm`).
      case ".truncate": {
        const name = yield* needsTable(".truncate", table);
        if (!(yield* tableNames(database)).includes(name)) return yield* noTable(name);
        const [answer] = yield* Sql.use((port) => port.run(database, [{ sql: `DELETE FROM ${quoteName(name)}` }]));
        return `${deleted(answer?.rowsAffected ?? 0)} from ${name}.`;
      }
      default:
        return yield* new CommandInputError({
          message: `Unknown command ${command}`,
          hint: "Type .help for the commands.",
        });
    }
  });

/** A path to a file of SQL, rather than SQL: `seed.sql`, `./db/seed.sql`. */
const isFile = (text: string) => /^[^;\s]+\.sql$/i.test(text);

/** Run SQL, a file of it, or a dot-command, on a database. */
export const runShell = (database: DatabaseId, input: DbShellInput) =>
  Effect.gen(function* () {
    const text = input.execute?.trim() ?? "";
    if (text === "") {
      return yield* new CommandInputError({
        message: "Nothing to run",
        hint: 'Pass --execute "SELECT 1", pipe SQL in, or run it at a terminal for a shell.',
      });
    }
    if (isFile(text)) return yield* runFile(database, text, input);
    return yield* text.startsWith(".") ? dotCommand(database, text, input) : runStatements(database, text, input);
  });

// Migrations ----------------------------------------------------------------

const exists = (path: string) => Workspace.use((files) => files.exists(path));

/**
 * The directory given (inside this one), else `migrations`, else (to read,
 * never to write) one an ORM writes, such as `drizzle`, when only it exists.
 */
const migrationsDir = (given: string | undefined, forWriting: boolean) =>
  Effect.gen(function* () {
    if (given !== undefined) return yield* insideWorkspace(given);
    if (forWriting || (yield* exists(DEFAULT_MIGRATIONS_DIR))) return DEFAULT_MIGRATIONS_DIR;
    for (const dir of FALLBACK_MIGRATIONS_DIRS) if (yield* exists(dir)) return dir;
    return DEFAULT_MIGRATIONS_DIR;
  });

/** The released CLI's checksum: SHA-256 of the file, line endings and surrounding whitespace aside. */
export const checksum = (sql: string) => sha256(checksumText(sql));

/** Paths under `dir` matching the glob's segments, relative to `dir`, sorted. */
const matching = (
  dir: string,
  segments: ReadonlyArray<string>,
): Effect.Effect<ReadonlyArray<string>, WorkspaceFailed, Workspace> =>
  Effect.gen(function* () {
    const [segment = "", ...rest] = segments;
    const match = segmentMatcher(segment);
    // A name that's a file, listed as if a directory, lists nothing.
    const names = yield* Workspace.use((files) => files.list(dir)).pipe(
      Effect.catchTag("WorkspaceFailed", () => Effect.succeed([] as ReadonlyArray<string>)),
    );
    const found = names.filter((name) => !name.startsWith(".") && match.test(name));
    if (rest.length === 0) return found.filter((name) => name.endsWith(".sql"));
    const deeper = yield* Effect.forEach(found, (name) =>
      Effect.map(matching(joinPath(dir, name), rest), (paths) => paths.map((path) => `${name}/${path}`)),
    );
    return deeper.flat();
  });

/** The migration files in `dir` matching `pattern`, in name order, with their checksums. */
const discover = (dir: string, pattern: string) =>
  Effect.gen(function* () {
    if (!(yield* exists(dir))) {
      return yield* new CommandInputError({
        message: `No migrations directory ${dir}`,
        hint: "Run `bunny db migrations create <name>` to make the first migration, or pass --dir.",
      });
    }
    const problem = patternProblem(pattern);
    if (problem) return yield* new CommandInputError({ message: `--pattern: ${problem}` });
    const names = [...(yield* matching(dir, pattern.replace(/\\/g, "/").split("/")))].sort();
    return yield* Effect.forEach(names, (name) =>
      Effect.gen(function* () {
        const sql = (yield* Workspace.use((files) => files.read(joinPath(dir, name)))) ?? "";
        return { name, sql, checksum: yield* checksum(sql) } satisfies MigrationFile;
      }),
    );
  });

const CREATE_TABLE = `CREATE TABLE IF NOT EXISTS ${quoteName(MIGRATIONS_TABLE)} (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL UNIQUE,
  checksum   TEXT NOT NULL,
  applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`;

/** What the database recorded, oldest first; nothing when it has no tracking table yet (which reading never makes). */
const readApplied = (database: string) =>
  Effect.gen(function* () {
    const table = yield* read(database, "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", [
      MIGRATIONS_TABLE,
    ]);
    if (table.rows.length === 0) return [] as ReadonlyArray<AppliedMigration>;
    return appliedFrom(
      yield* read(database, `SELECT name, checksum, applied_at FROM ${quoteName(MIGRATIONS_TABLE)} ORDER BY id`),
    );
  });

/** Make an empty, numbered migration file: `migrations/0003_add_users.sql`. */
export const createMigration = (input: DbMigrationsCreateInput) =>
  Effect.gen(function* () {
    const dir = yield* migrationsDir(input.dir, true);
    const there = (yield* exists(dir)) ? yield* Workspace.use((files) => files.list(dir)) : [];
    const name = `${nextSequence(there.filter((each) => each.endsWith(".sql")))}_${slugify(input.name)}.sql`;
    const path = joinPath(dir, name);
    if (yield* exists(path)) return yield* new CommandInputError({ message: `${path} already exists` });
    yield* Workspace.use((files) => files.write(path, `-- ${name}\n`));
    return { name, path };
  });

/** The files here against what the database recorded. */
export const listMigrations = (database: DatabaseId, input: DbMigrationsListInput) =>
  Effect.gen(function* () {
    const dir = yield* migrationsDir(input.dir, false);
    const files = yield* discover(dir, input.pattern);
    const statuses = migrationStatuses(files, yield* readApplied(database));
    const pending = statuses.filter((status) => status.state === "pending").length;
    const note = [
      files.length === 0 ? `No migrations match ${input.pattern} in ${dir}.` : `${pending} pending.`,
      ...driftSummary(statuses),
    ].join(" ");
    return { database, dir, pattern: input.pattern, table: MIGRATIONS_TABLE, items: statuses, Note: note };
  });

/**
 * Apply what's pending, in name order. Stops before writing anything when
 * the history has drifted (unless `allowDrift`) or a pending file doesn't
 * parse; stops at the first file that fails, which rolls back whole.
 */
export const applyMigrations = (database: DatabaseId, input: DbMigrationsApplyInput) =>
  Effect.gen(function* () {
    const dir = yield* migrationsDir(input.dir, false);
    const files = yield* discover(dir, input.pattern);
    if (files.length === 0) {
      return yield* new CommandInputError({
        message: `No migrations match ${input.pattern} in ${dir}`,
        hint: "Run `bunny db migrations create <name>` to add one, or pass --pattern for nested files (*/migration.sql).",
      });
    }
    const applied = yield* readApplied(database);
    const statuses = migrationStatuses(files, applied);
    const issues = statuses.filter((status) => DRIFT.has(status.state)).map(({ name, state }) => ({ name, state }));
    if (issues.length > 0 && !input.allowDrift) {
      return yield* new CommandInputError({
        message: `The migration history needs attention, so nothing was applied. ${driftSummary(statuses).join(" ")}`,
        hint: "Run `bunny db migrations list` for details. Restore or rename the files, or pass --allow-drift if this history is intended.",
      });
    }
    const recorded = new Set(applied.map((row) => row.name));
    const pending = files.filter((file) => !recorded.has(file.name));
    // Every pending file parses before the first write, so a bad later one can't leave the run half done.
    const prepared = yield* Effect.forEach(pending, (file) =>
      Effect.map(statementsOf(file.sql, file.name), (statements) => ({ file, statements })),
    );
    const done: Array<string> = [];
    if (prepared.length > 0) {
      yield* Sql.use((port) => port.run(database, [{ sql: CREATE_TABLE }]));
      for (const { file, statements } of prepared) {
        yield* Sql.use((port) =>
          port.transaction(database, [
            ...statements.map((sql): SqlStatement => ({ sql })),
            {
              sql: `INSERT INTO ${quoteName(MIGRATIONS_TABLE)} (name, checksum) VALUES (?, ?)`,
              args: [file.name, file.checksum],
            },
          ]),
        ).pipe(
          // The database refused it (the API failing on the way is its own failure, as it is).
          Effect.catchTag("SqlFailed", (error) =>
            Effect.fail(
              new SqlFailed({
                database,
                reason: `${file.name} failed, and was rolled back: ${error.message}`,
                hint: `${done.length} applied, ${prepared.length - done.length} still pending. Fix ${file.name} and run it again.`,
              }),
            ),
          ),
        );
        done.push(file.name);
      }
    }
    return {
      database,
      dir,
      pattern: input.pattern,
      table: MIGRATIONS_TABLE,
      planned: pending.map((file) => file.name),
      applied: done,
      issues,
    };
  });
