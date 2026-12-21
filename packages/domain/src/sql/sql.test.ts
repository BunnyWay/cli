/**
 * A database's rows and migrations, over the `Sql` port's in-memory adapter
 * (a real SQLite, `node:sqlite`) and the in-memory `Workspace`: real SQL,
 * no token, no HTTP, no CLI. Plus the pure rules: statements, masking,
 * migration states, and the released CLI's checksum.
 */
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { Effect, Exit, Layer, Schema } from "effect";
import { describe, expect, test } from "vitest";
import { DatabaseId } from "../kernel/ids.ts";
import {
  makeLocalPlan,
  type SqlEngine,
  type SqlValue,
  sqlInMemory,
  sqlPlanning,
  workspaceInMemory,
} from "../kernel/ports/index.ts";
import {
  applyMigrations,
  checksum,
  columnMask,
  createMigration,
  listMigrations,
  maskEmail,
  migrationStatuses,
  nextSequence,
  patternProblem,
  runShell,
  slugify,
  splitStatements,
} from "./index.ts";

const ID = Schema.decodeSync(DatabaseId)("db_01KBTEST");

const engine = (db = new DatabaseSync(":memory:")): SqlEngine & { readonly db: DatabaseSync } => ({
  db,
  execute: ({ sql, args = [] }) => {
    const statement = db.prepare(sql);
    const columns = statement.columns().map((column) => column.name);
    if (columns.length > 0) {
      statement.setReturnArrays(true);
      return {
        columns,
        rows: statement.all(...(args as Array<null | string | number>)) as unknown as Array<Array<SqlValue>>,
        rowsAffected: 0,
      };
    }
    const done = statement.run(...(args as Array<null | string | number>));
    return { columns: [], rows: [], rowsAffected: Number(done.changes) };
  },
});

const setup = (files: Record<string, string> = {}) => {
  const database = engine();
  const workspace = new Map(Object.entries(files));
  const calls: Array<{ readonly database: string; readonly sql: string; readonly readOnly: boolean }> = [];
  const layer = Layer.mergeAll(
    sqlInMemory((id) => (id === ID ? database : undefined), calls),
    workspaceInMemory(workspace),
  );
  const run = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
    Effect.runPromiseExit(Effect.provide(effect, layer));
  return { database, workspace, calls, run, layer };
};

const ok = <A, E>(exit: Exit.Exit<A, E>) => {
  if (Exit.isFailure(exit)) throw new Error(String(exit.cause));
  return exit.value;
};

const failure = <A, E>(exit: Exit.Exit<A, E>) => {
  if (Exit.isSuccess(exit)) throw new Error("expected a failure");
  return String(exit.cause);
};

describe("statements", () => {
  test("split at semicolons outside quotes and comments, keeping a trigger's body whole", () => {
    expect(
      splitStatements(`
        INSERT INTO t VALUES ('a;b', "c;d", [e;f]); -- a comment; with a semicolon
        /* block; comment */ SELECT 'it''s';
        CREATE TRIGGER tr AFTER INSERT ON t BEGIN
          UPDATE t SET x = CASE WHEN 1 THEN 2 END;
          DELETE FROM u;
        END;
      `),
    ).toEqual({
      statements: [
        `INSERT INTO t VALUES ('a;b', "c;d", [e;f])`,
        "SELECT 'it''s'",
        "CREATE TRIGGER tr AFTER INSERT ON t BEGIN\n          UPDATE t SET x = CASE WHEN 1 THEN 2 END;\n          DELETE FROM u;\n        END",
      ],
    });
  });

  test("an unterminated quote or comment is a problem, not a shorter migration", () => {
    expect(splitStatements("SELECT 1;\nSELECT 'oops")).toEqual({
      problem: "Unterminated quoted value at line 2, column 8",
    });
    expect(splitStatements("/* never closed")).toEqual({ problem: "Unterminated block comment at line 1, column 1" });
  });
});

describe("masking", () => {
  test("columns are masked by name, as the released shell masks them", () => {
    expect(["password_hash", "api_key", "encrypted_note", "email", "name"].map(columnMask)).toEqual([
      "full",
      "full",
      "full",
      "email",
      "none",
    ]);
    expect(maskEmail("ada@example.com")).toBe("a••••a@example.com");
    expect(maskEmail("a@example.com")).toBe("a••••@example.com");
  });
});

describe("migration rules", () => {
  test("names: a slug, and the next number after the highest", () => {
    expect(slugify("  Add users table! ")).toBe("add_users_table");
    expect(nextSequence(["0001_a.sql", "0009_b.sql", "notes.sql"])).toBe("0010");
    expect(nextSequence([])).toBe("0001");
  });

  test("the checksum is the released CLI's: SHA-256 of the file, line endings and outer whitespace aside", async () => {
    const released = (sql: string) => createHash("sha256").update(sql.replace(/\r\n/g, "\n").trim()).digest("hex");
    const sql = "\r\nCREATE TABLE a (id INTEGER);\r\nCREATE TABLE b (id INTEGER);\r\n\n";
    expect(await Effect.runPromise(checksum(sql))).toBe(released(sql));
    expect(await Effect.runPromise(checksum(sql))).toBe(await Effect.runPromise(checksum(sql.replace(/\r\n/g, "\n"))));
  });

  test("states: applied, pending, modified, missing, out of order", () => {
    expect(
      migrationStatuses(
        [
          { name: "0001_a.sql", checksum: "a" },
          { name: "0002_b.sql", checksum: "changed" },
          { name: "0003_late.sql", checksum: "c" },
          { name: "0005_new.sql", checksum: "e" },
        ],
        [
          { name: "0001_a.sql", checksum: "a", appliedAt: "t1" },
          { name: "0002_b.sql", checksum: "b", appliedAt: "t2" },
          { name: "0004_gone.sql", checksum: "d", appliedAt: "t4" },
        ],
      ),
    ).toEqual([
      { name: "0001_a.sql", state: "applied", appliedAt: "t1" },
      { name: "0002_b.sql", state: "modified", appliedAt: "t2" },
      { name: "0003_late.sql", state: "out_of_order" },
      { name: "0005_new.sql", state: "pending" },
      { name: "0004_gone.sql", state: "missing", appliedAt: "t4" },
    ]);
  });

  test("a pattern stays inside the migrations directory", () => {
    expect(patternProblem("*.sql")).toBeUndefined();
    expect(patternProblem("*/migration.sql")).toBeUndefined();
    for (const bad of ["../*.sql", "/etc/*.sql", "**/*.sql", "!x.sql", ""]) expect(patternProblem(bad)).toBeDefined();
  });
});

describe("the shell", () => {
  test("runs each statement in order, showing the last one's rows", async () => {
    const { run, calls } = setup();
    const document = ok(
      await run(
        runShell(ID, {
          execute: "CREATE TABLE t (name TEXT, api_key TEXT); INSERT INTO t VALUES ('a', 'k'); SELECT * FROM t",
          unmask: false,
        }),
      ),
    );
    expect(document).toEqual({
      database: ID,
      statements: [
        { sql: "CREATE TABLE t (name TEXT, api_key TEXT)", columns: [], rowsAffected: 0 },
        { sql: "INSERT INTO t VALUES ('a', 'k')", columns: [], rowsAffected: 1 },
        { sql: "SELECT * FROM t", columns: ["name", "api_key"], rowsAffected: 0 },
      ],
      items: [{ name: "a", api_key: "********" }],
      Note: "1 row. 1 row changed. api_key masked (--unmask to show).",
    });
    expect(calls.every((call) => !call.readOnly)).toBe(true);
  });

  test("dot-commands only read, and say what they need", async () => {
    const { run, calls, database } = setup();
    database.db.exec("CREATE TABLE posts (id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id))");
    expect(ok(await run(runShell(ID, { execute: ".er", unmask: false })))).toMatchObject({
      items: [
        { table: "posts", column: "id", type: "INTEGER", key: "PK", references: "" },
        { table: "posts", column: "user_id", type: "INTEGER", key: "", references: "users.id" },
      ],
    });
    expect(ok(await run(runShell(ID, { execute: ".schema posts", unmask: false })))).toBe(
      "CREATE TABLE posts (id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id));",
    );
    expect(calls.every((call) => call.readOnly)).toBe(true);
    expect(failure(await run(runShell(ID, { execute: ".describe", unmask: false })))).toContain(
      "Usage: .describe TABLE",
    );
    expect(failure(await run(runShell(ID, { execute: ".describe nope", unmask: false })))).toContain(
      "No table named nope",
    );
    expect(failure(await run(runShell(ID, { execute: ".bogus", unmask: false })))).toContain("Unknown command .bogus");
  });

  test("a dry run records what would change, and runs what only reads", async () => {
    const { layer, database } = setup();
    database.db.exec("CREATE TABLE t (id INTEGER)");
    const plan = makeLocalPlan();
    const planned = Effect.gen(function* () {
      yield* runShell(ID, { execute: "INSERT INTO t VALUES (1)", unmask: false });
      return yield* runShell(ID, { execute: ".tables", unmask: false });
    }).pipe(Effect.provide(sqlPlanning(plan)), Effect.provide(layer));
    expect(await Effect.runPromise(planned)).toMatchObject({ items: [{ name: "t" }] });
    expect(plan.steps).toEqual([`would run on ${ID}:\n       INSERT INTO t VALUES (1);`]);
    expect(database.db.prepare("SELECT COUNT(*) AS n FROM t").get()).toEqual({ n: 0 });
  });
});

describe("migrations", () => {
  test("create numbers the next file in migrations/, never drizzle's directory", async () => {
    const { run, workspace } = setup({ "drizzle/0000_init.sql": "", "migrations/0007_x.sql": "" });
    expect(ok(await run(createMigration({ name: "Add posts" })))).toEqual({
      name: "0008_add_posts.sql",
      path: "migrations/0008_add_posts.sql",
    });
    expect(workspace.get("migrations/0008_add_posts.sql")).toBe("-- 0008_add_posts.sql\n");
    const fresh = setup({ "drizzle/0000_init.sql": "" });
    expect(ok(await fresh.run(createMigration({ name: "first" }))).path).toBe("migrations/0001_first.sql");
  });

  test("apply records each file with the released CLI's table, and listing it only reads", async () => {
    const { run, database, calls } = setup({
      "db/0001_a.sql": "CREATE TABLE a (id INTEGER);",
      "db/0002_b.sql": "CREATE TABLE b (id INTEGER);",
    });
    const input = { dir: "db", pattern: "*.sql" };
    expect(ok(await run(applyMigrations(ID, { ...input, allowDrift: false })))).toMatchObject({
      planned: ["0001_a.sql", "0002_b.sql"],
      applied: ["0001_a.sql", "0002_b.sql"],
    });
    expect(database.db.prepare("SELECT sql FROM sqlite_master WHERE name = '__bunny_migrations'").get()).toMatchObject({
      sql: expect.stringContaining("applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP"),
    });
    calls.length = 0;
    expect(ok(await run(listMigrations(ID, input))).items.map((item) => item.state)).toEqual(["applied", "applied"]);
    expect(calls.every((call) => call.readOnly)).toBe(true);
  });

  test("a nested pattern finds one file per folder, as ORMs lay them out", async () => {
    const { run } = setup({
      "prisma/20260101_init/migration.sql": "CREATE TABLE a (id INTEGER);",
      "prisma/20260102_more/migration.sql": "CREATE TABLE b (id INTEGER);",
      "prisma/migration_lock.toml": "",
    });
    const listed = ok(await run(listMigrations(ID, { dir: "prisma", pattern: "*/migration.sql" })));
    expect(listed.items.map((item) => item.name)).toEqual([
      "20260101_init/migration.sql",
      "20260102_more/migration.sql",
    ]);
  });

  test("a pending file that doesn't parse stops apply before anything is written", async () => {
    const { run, calls } = setup({
      "migrations/0001_ok.sql": "CREATE TABLE ok (id INTEGER);",
      "migrations/0002_bad.sql": "INSERT INTO ok VALUES ('unterminated);",
    });
    expect(failure(await run(applyMigrations(ID, { pattern: "*.sql", allowDrift: false })))).toContain(
      "Couldn't read 0002_bad.sql: Unterminated quoted value",
    );
    expect(calls.filter((call) => !call.readOnly)).toEqual([]);
  });

  test("a directory outside this one is refused", async () => {
    const { run } = setup();
    expect(failure(await run(listMigrations(ID, { dir: "../elsewhere", pattern: "*.sql" })))).toContain(
      "isn't inside the working directory",
    );
  });
});
