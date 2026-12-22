/**
 * `bunny db shell` and `bunny db migrations`, end to end: the fake API
 * answers the database's address and the token the CLI makes, and the rows
 * are an in-memory SQLite behind the `Sql` port's live adapter. Migration
 * files are real, in a temporary directory.
 */
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { machineLog, type RunOptions, runCli } from "./testing/harness.ts";
import { sqliteEngine } from "./testing/sqlite.ts";

const KEY = { BUNNYNET_API_KEY: "test-key" };
const ID = "db_01KBSHOP";
const TOKEN = "eyJ-the-database-token";

const database = {
  Id: ID,
  Name: "shop",
  Url: "libsql://shop-x1.lite.bunnydb.net",
  PrimaryRegions: ["DE"],
  ReplicasRegions: [],
  StorageRegion: "eu-central-1",
  BlockReads: false,
  BlockWrites: false,
  SizeMaxBytes: 1000,
  CurrentSizeBytes: 10,
};

const routes = {
  "db.get": { body: { Db: database } },
  "db.tokens.create": (request) => ({
    body: { Token: TOKEN, ExpiresAt: (request.body as { readonly ExpiresAt: string }).ExpiresAt },
  }),
} satisfies RunOptions["routes"];

const seeded = () => {
  const engine = sqliteEngine();
  engine.db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT, password_hash TEXT);
    INSERT INTO users (name, email, password_hash) VALUES ('Ada', 'ada@example.com', 'x1'), ('Bo', 'bo@example.com', 'x2');
  `);
  return engine;
};

const tokensMade = (result: {
  readonly requests: ReadonlyArray<{ readonly command: string; readonly body?: unknown }>;
}) => result.requests.filter((request) => request.command === "db.tokens.create").map((request) => request.body);

let cwd: string;
let previous: string;
beforeEach(async () => {
  previous = process.cwd();
  cwd = await mkdtemp(join(tmpdir(), "bunny-db-"));
  process.chdir(cwd);
});
afterEach(() => {
  process.chdir(previous);
});

describe("db shell", () => {
  test("--execute runs the statements with a 30-minute token, masking what looks sensitive", async () => {
    const log = machineLog();
    const result = await runCli(
      ["db", "shell", ID, "--execute", "SELECT name, email, password_hash FROM users ORDER BY id"],
      {
        routes,
        env: KEY,
        databases: { [ID]: seeded() },
        machine: { log },
      },
    );
    expect(result.exit, result.stdout).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      database: ID,
      statements: [
        {
          sql: "SELECT name, email, password_hash FROM users ORDER BY id",
          columns: ["name", "email", "password_hash"],
          rowsAffected: 0,
          items: [
            { name: "Ada", email: "a••••a@example.com", password_hash: "********" },
            { name: "Bo", email: "b••••o@example.com", password_hash: "********" },
          ],
          note: "2 rows. email, password_hash masked (--unmask to show).",
        },
      ],
    });
    // Full access (it's a shell), for 30 minutes from now (the harness's clock), at the database's own address.
    expect(tokensMade(result)).toEqual([{ Authorization: "full-access", ExpiresAt: "2026-12-16T12:30:00.000Z" }]);
    expect(log.databases).toEqual([{ database: ID, url: database.Url, token: TOKEN }]);
  });

  test("the token is never printed, not even in a --verbose trace", async () => {
    const result = await runCli(["db", "shell", ID, "--execute", "SELECT 1 AS one", "--verbose"], {
      routes,
      env: KEY,
      databases: { [ID]: seeded() },
      terminal: { stderr: true },
    });
    expect(result.exit, result.stderr).toBe(0);
    expect(result.stderr).toContain("auth/generate");
    expect(`${result.stdout}\n${result.stderr}`).not.toContain(TOKEN);
  });

  test("no token is made for a database answering at an address that isn't encrypted", async () => {
    const log = machineLog();
    const result = await runCli(["db", "shell", ID, "--execute", "SELECT 1"], {
      routes: {
        ...routes,
        "db.get": { body: { Db: { ...database, Url: "libsql://shop-x1.lite.bunnydb.net?tls=0" } } },
      },
      env: KEY,
      databases: { [ID]: seeded() },
      machine: { log },
    });
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout).error).toContain("isn't encrypted, so no token is sent there");
    expect(tokensMade(result)).toEqual([]);
    expect(log.databases).toEqual([]);
  });

  test("runs SQL piped in, statement by statement, writes included, and --unmask shows everything", async () => {
    const engine = seeded();
    const result = await runCli(["db", "shell", ID, "--unmask", "--output", "json"], {
      routes,
      env: KEY,
      databases: { [ID]: engine },
      stdin:
        "INSERT INTO users (name, email) VALUES ('Cy', 'cy@example.com');\nSELECT name, email FROM users WHERE name = 'Cy';\n",
    });
    expect(result.exit, result.stdout).toBe(0);
    const document = JSON.parse(result.stdout);
    expect(document.statements[1].items).toEqual([{ name: "Cy", email: "cy@example.com" }]);
    expect(document.statements.map((statement: { readonly rowsAffected: number }) => statement.rowsAffected)).toEqual([
      1, 0,
    ]);
  });

  test("a query as an argument, after the database or without one, laid out by --mode even when piped", async () => {
    const options = { routes, env: KEY, databases: { [ID]: seeded() } };
    const csv = "id,email\n1,a••••a@example.com\n2,b••••o@example.com";
    const after = await runCli(["db", "shell", ID, "SELECT id, email FROM users", "-m", "csv"], options);
    expect(after.exit, after.stderr).toBe(0);
    expect(after.stdout).toBe(csv);
    await writeFile(join(cwd, ".env"), `BUNNY_DATABASE_URL=${database.Url}\nBUNNY_DATABASE_AUTH_TOKEN=from-env\n`);
    const alone = await runCli(["db", "shell", "SELECT id, email FROM users", "-m", "csv"], {
      databases: { "shop-x1.lite.bunnydb.net": seeded() },
    });
    expect(alone.stdout, alone.stderr).toBe(csv);
    const failed = await runCli(["db", "shell", ID, "-e", "SELECT * FROM nope", "-m", "csv"], options);
    expect(failed).toMatchObject({ exit: 1, stdout: "", stderr: expect.stringContaining("no such table: nope") });
    const both = await runCli(["db", "shell", ID, "-e", "SELECT 1", "-m", "csv", "--output", "json"], options);
    expect(JSON.parse(both.stdout).error).toContain("takes no --mode");
  });

  test("a session keeps its settings, saved views and history, where the released CLI keeps them", async () => {
    const engine = seeded();
    const config = join(cwd, "config");
    await mkdir(join(config, "bunny", "views", ID), { recursive: true });
    await writeFile(join(config, "bunny", "shell_history"), "SELECT 'before';\n");
    await writeFile(join(config, "bunny", "views", ID, "old.sql"), "SELECT 'from before' AS old;");
    const log = machineLog();
    const session = (typed: ReadonlyArray<string>) =>
      runCli(["db", "shell", ID], {
        routes,
        env: { ...KEY, XDG_CONFIG_HOME: config },
        databases: { [ID]: engine },
        stdin: { typed },
        machine: { log },
        terminal: { stdout: true, stderr: true },
      });
    const result = await session([
      ".mode csv",
      ".unmask",
      "SELECT name, email FROM users WHERE id = 1;",
      "SELECT * FROM nope;",
      ".save ada",
      ".mask",
      ".view ada",
      ".view old",
      ".save ../escape",
      ".truncate users",
      "n",
      ".timing",
      "SELECT 1;",
    ]);
    expect(result.exit, result.stderr).toBe(0);
    expect(result.stdout).toBe(
      ["name,email\nAda,ada@example.com", "name,email\nAda,a••••a@example.com", "old\nfrom before", "1\n1"].join("\n"),
    );
    expect(result.stderr).toMatch(/\d+\.\dms/);
    expect(result.stderr).toContain("letters, numbers");
    expect(log.prompts).toContain("Delete all rows from users?");
    expect(engine.db.prepare("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 2 });
    expect(await readFile(join(config, "bunny", "views", ID, "ada.sql"), "utf8")).toBe(
      "SELECT name, email FROM users WHERE id = 1;",
    );
    const history = (await readFile(join(config, "bunny", "shell_history"), "utf8")).split("\n");
    expect(history.slice(0, 2)).toEqual(["SELECT 1;", ".timing"]);
    expect(history.at(-2)).toBe("SELECT 'before';");

    const second = await session([".truncate users", "y", ".unsave ada", ".views", ".clear-history"]);
    expect(second.stdout).toBe("2 rows deleted from users.\nname  text\nold   SELECT 'from before' AS old;");
    expect(await readFile(join(config, "bunny", "shell_history"), "utf8")).toBe("");
  });

  test(".truncate asks first, so it's refused where nobody can answer", async () => {
    const engine = seeded();
    const result = await runCli(["db", "shell", ID, "-e", ".truncate users"], {
      routes,
      env: KEY,
      databases: { [ID]: engine },
    });
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout).error).toContain("at a terminal only");
    expect(engine.db.prepare("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 2 });
  });

  test("a .env with the address and token is enough: no login, no API request, and the token stays out of sight", async () => {
    await writeFile(join(cwd, ".env"), `BUNNY_DATABASE_URL=${database.Url}\nBUNNY_DATABASE_AUTH_TOKEN=from-env\n`);
    const log = machineLog();
    const host = "shop-x1.lite.bunnydb.net";
    const result = await runCli(["db", "shell", "--execute", "SELECT 1 AS one", "--verbose"], {
      databases: { [host]: seeded() },
      machine: { log },
      terminal: { stderr: true },
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ database: host });
    expect(result.requests).toEqual([]);
    expect(log.databases).toEqual([{ database: host, url: database.Url, token: "from-env" }]);
    expect(result.stderr).toContain(`Using ${host} (`);
    expect(`${result.stdout}\n${result.stderr}`).not.toContain("from-env");
  });

  test("--url alone finds the account's database there and makes a token for it", async () => {
    const result = await runCli(["db", "shell", "--url", database.Url, "--execute", "SELECT 1 AS one"], {
      routes: {
        ...routes,
        "db.list": { body: { Items: [database], CurrentPage: 1, TotalItems: 1, HasMoreItems: false } },
      },
      env: KEY,
      databases: { [ID]: seeded() },
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ database: ID });
    expect(tokensMade(result)).toHaveLength(1);
  });

  test("a failing statement stops the run with exit 1 and the database's message", async () => {
    const result = await runCli(["db", "shell", ID, "--execute", "SELECT 1; SELECT * FROM nope; SELECT 2"], {
      routes,
      env: KEY,
      databases: { [ID]: seeded() },
    });
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout).error).toBe("Statement 2: no such table: nope");
  });

  test("with nothing to run and no terminal, says how to give it SQL", async () => {
    const result = await runCli(["db", "shell", ID], { routes, env: KEY, databases: { [ID]: seeded() } });
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({ error: "Nothing to run" });
    expect(result.requests).toEqual([]);
  });

  test("at a terminal it's a shell: entries over several lines, dot-commands, failures that don't end it, .quit", async () => {
    const log = machineLog();
    const result = await runCli(["db", "shell", ID, "--output", "text"], {
      routes,
      env: KEY,
      databases: { [ID]: seeded() },
      stdin: {
        typed: [
          ".tables",
          "",
          "SELECT name",
          "FROM users WHERE id = 1;",
          "SELECT * FROM nope;",
          ".describe users",
          ".quit",
          "SELECT 'never';",
        ],
      },
      machine: { log },
      terminal: { stdout: true, stderr: true },
    });
    expect(result.exit, result.stderr).toBe(0);
    expect(log.prompts).toEqual(["sql> ", "sql> ", "sql> ", "...> ", "sql> ", "sql> ", "sql> "]);
    expect(result.stdout).toContain("name\nusers");
    expect(result.stdout).toContain("name\nAda\n1 row.");
    expect(result.stdout).toContain("password_hash  TEXT");
    expect(result.stderr).toContain("✗ no such table: nope");
    expect(result.stdout).not.toContain("never");
    // One connection for the whole session: the dot-commands only read, and the full-access token reads too.
    expect(tokensMade(result).map((body) => (body as { readonly Authorization: string }).Authorization)).toEqual([
      "read-only",
      "full-access",
    ]);
  });

  test(".schema and .dump print SQL whole, and every dot-command only reads", async () => {
    const result = await runCli(["db", "shell", ID, "--execute", ".dump users", "--output", "text"], {
      routes,
      env: KEY,
      databases: { [ID]: seeded() },
      terminal: { stdout: true },
    });
    expect(result.exit, result.stderr).toBe(0);
    expect(result.stdout).toBe(
      [
        "PRAGMA defer_foreign_keys = ON;",
        "",
        "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT, password_hash TEXT);",
        "",
        `INSERT INTO "users" ("id", "name", "email", "password_hash") VALUES (1, 'Ada', 'ada@example.com', 'x1');`,
        `INSERT INTO "users" ("id", "name", "email", "password_hash") VALUES (2, 'Bo', 'bo@example.com', 'x2');`,
      ].join("\n"),
    );
    expect(tokensMade(result)).toEqual([expect.objectContaining({ Authorization: "read-only" })]);
  });

  test("--dry-run prints the SQL it would run, and runs none of it", async () => {
    const engine = seeded();
    const result = await runCli(["db", "shell", ID, "--execute", "DELETE FROM users", "--dry-run"], {
      routes,
      env: KEY,
      databases: { [ID]: engine },
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      dryRun: true,
      writes: [],
      local: [`would run on ${ID}:\n       DELETE FROM users;`],
    });
    expect(engine.db.prepare("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 2 });
    expect(tokensMade(result)).toEqual([]);
  });
});

describe("db migrations", () => {
  const files = async (dir: string, entries: Readonly<Record<string, string>>) => {
    await mkdir(join(cwd, dir), { recursive: true });
    for (const [name, sql] of Object.entries(entries)) await writeFile(join(cwd, dir, name), sql);
  };
  const config = (migrations?: string) =>
    writeFile(
      join(cwd, "bunny.jsonc"),
      JSON.stringify({
        version: "2026-12-15",
        name: "shop",
        databases: { main: { id: ID, ...(migrations ? { migrations } : {}) } },
      }),
    );

  test("create numbers the next file in the directory bunny.jsonc gives the linked database", async () => {
    await config("db/migrations");
    await files("db/migrations", { "0001_init.sql": "CREATE TABLE a (id INTEGER);" });
    const result = await runCli(["db", "migrations", "create", "Add users table!"], { env: KEY });
    expect(result.exit, result.stdout).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      name: "0002_add_users_table.sql",
      path: "db/migrations/0002_add_users_table.sql",
    });
    expect(await readFile(join(cwd, "db/migrations/0002_add_users_table.sql"), "utf8")).toBe(
      "-- 0002_add_users_table.sql\n",
    );
    expect(result.requests).toEqual([]);
  });

  test("apply runs each pending file in order with its tracking row, then has nothing left to do", async () => {
    await config();
    await files("migrations", {
      "0001_users.sql":
        "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT);\n-- seed\nINSERT INTO users (name) VALUES ('a;b');",
      "0002_posts.sql": "CREATE TABLE posts (id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id));",
      "notes.txt": "not a migration",
    });
    const engine = sqliteEngine();
    const options = { routes, env: KEY, databases: { [ID]: engine } };

    const refused = await runCli(["db", "migrations", "apply"], options);
    expect(refused.exit).toBe(1);
    expect(JSON.parse(refused.stdout)).toMatchObject({
      error: "bunny db migrations apply needs confirmation, and nobody can answer here",
      hint: expect.stringContaining("--force"),
    });
    expect(engine.db.prepare("SELECT name FROM sqlite_master").all()).toEqual([]);

    const result = await runCli(["db", "migrations", "apply", "--force"], options);
    expect(result.exit, result.stdout).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      database: ID,
      dir: "migrations",
      pattern: "*.sql",
      table: "__bunny_migrations",
      planned: ["0001_users.sql", "0002_posts.sql"],
      applied: ["0001_users.sql", "0002_posts.sql"],
      issues: [],
    });
    // The released CLI's table, names and checksums: sha256 of the trimmed file.
    expect(engine.db.prepare("SELECT name, checksum FROM __bunny_migrations ORDER BY id").all()).toEqual([
      { name: "0001_users.sql", checksum: expect.stringMatching(/^[0-9a-f]{64}$/) },
      { name: "0002_posts.sql", checksum: expect.stringMatching(/^[0-9a-f]{64}$/) },
    ]);
    expect(engine.db.prepare("SELECT name FROM users").all()).toEqual([{ name: "a;b" }]);

    const again = await runCli(["db", "migrations", "list"], options);
    expect(JSON.parse(again.stdout)).toMatchObject({
      items: [
        { name: "0001_users.sql", state: "applied" },
        { name: "0002_posts.sql", state: "applied" },
      ],
      Note: "0 pending.",
    });
    // Listing only reads: a read-only token.
    expect(tokensMade(again)).toEqual([expect.objectContaining({ Authorization: "read-only" })]);
  });

  test("--dry-run lists the SQL each pending file would run, reading what's applied with a read-only token", async () => {
    await config();
    await files("migrations", { "0001_users.sql": "CREATE TABLE users (id INTEGER PRIMARY KEY);" });
    const engine = sqliteEngine();
    const result = await runCli(["db", "migrations", "apply", "--dry-run", "--output", "text"], {
      routes,
      env: KEY,
      databases: { [ID]: engine },
    });
    expect(result.exit, result.stderr).toBe(0);
    expect(result.stdout).toContain(`would run on ${ID}:\n       CREATE TABLE IF NOT EXISTS "__bunny_migrations"`);
    expect(result.stdout).toContain(
      `would run on ${ID}, in one transaction:\n       CREATE TABLE users (id INTEGER PRIMARY KEY);\n       INSERT INTO "__bunny_migrations" (name, checksum) VALUES (?, ?);`,
    );
    expect(engine.db.prepare("SELECT name FROM sqlite_master").all()).toEqual([]);
    expect(tokensMade(result)).toEqual([expect.objectContaining({ Authorization: "read-only" })]);
  });

  test("a changed applied file stops apply before anything runs, unless --allow-drift", async () => {
    await config();
    await files("migrations", { "0001_users.sql": "CREATE TABLE users (id INTEGER);" });
    const engine = sqliteEngine();
    const options = { routes, env: KEY, databases: { [ID]: engine } };
    expect((await runCli(["db", "migrations", "apply", "--force"], options)).exit).toBe(0);
    await files("migrations", {
      "0001_users.sql": "CREATE TABLE users (id INTEGER, name TEXT);",
      "0002_more.sql": "CREATE TABLE more (id INTEGER);",
    });

    const listed = await runCli(["db", "migrations", "list", "--output", "text"], {
      ...options,
      terminal: { stdout: true },
    });
    expect(listed.stdout).toContain("0001_users.sql  modified");
    expect(listed.stdout).toContain("Changed since applied (add a new migration instead): 0001_users.sql.");

    const refused = await runCli(["db", "migrations", "apply", "--force"], options);
    expect(refused.exit).toBe(1);
    expect(JSON.parse(refused.stdout).error).toContain("nothing was applied");
    expect(engine.db.prepare("SELECT name FROM sqlite_master WHERE name = 'more'").all()).toEqual([]);

    const allowed = await runCli(["db", "migrations", "apply", "--force", "--allow-drift"], options);
    expect(JSON.parse(allowed.stdout)).toMatchObject({
      applied: ["0002_more.sql"],
      issues: [{ name: "0001_users.sql", state: "modified" }],
    });
  });

  test("a failing file rolls back whole and stops the run, leaving it and the rest pending", async () => {
    await config();
    await files("migrations", {
      "0001_ok.sql": "CREATE TABLE ok (id INTEGER);",
      "0002_bad.sql": "CREATE TABLE half (id INTEGER);\nINSERT INTO nope VALUES (1);",
      "0003_later.sql": "CREATE TABLE later (id INTEGER);",
    });
    const engine = sqliteEngine();
    const result = await runCli(["db", "migrations", "apply", "--force"], {
      routes,
      env: KEY,
      databases: { [ID]: engine },
    });
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: "0002_bad.sql failed, and was rolled back: Statement 2: no such table: nope",
      hint: "1 applied, 2 still pending. Fix 0002_bad.sql and run it again.",
    });
    const tables = engine.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all();
    expect(tables.map((row) => row.name)).toEqual(["__bunny_migrations", "ok", "sqlite_sequence"]);
  });

  test("reads drizzle-kit's directory when there's no migrations directory", async () => {
    await config();
    await files("drizzle", { "0000_init.sql": "CREATE TABLE a (id INTEGER);" });
    await files("drizzle/meta", { "_journal.json": "{}" });
    const result = await runCli(["db", "migrations", "list"], {
      routes,
      env: KEY,
      databases: { [ID]: sqliteEngine() },
    });
    expect(JSON.parse(result.stdout)).toMatchObject({
      dir: "drizzle",
      items: [{ name: "0000_init.sql", state: "pending" }],
    });
    expect(await readdir(cwd)).not.toContain("migrations");
  });
});

describe("db quickstart", () => {
  test("--new-token --save-env: the token goes to .env and is printed nowhere", async () => {
    const result = await runCli(["db", "quickstart", ID, "--lang", "go", "--new-token", "--save-env", "--verbose"], {
      routes,
      env: KEY,
    });
    expect(result.exit).toBe(0);
    expect(tokensMade(result)).toEqual([{ Authorization: "full-access" }]);
    expect(result.stdout + result.stderr).not.toContain(TOKEN);
    const env = await readFile(join(cwd, ".env"), "utf8");
    expect(env).toContain(`BUNNY_DATABASE_URL=${database.Url}`);
    expect(env).toContain(`BUNNY_DATABASE_AUTH_TOKEN=${TOKEN}`);
  });

  test("the snippet and install line for the language, as JSON too", async () => {
    const result = await runCli(["db", "quickstart", ID, "--lang", "typescript", "--output", "json"], {
      routes,
      env: KEY,
    });
    expect(result.exit).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      database: { id: ID, name: "shop" },
      url: database.Url,
      install: "npm install @bunny.net/database-client",
      variables: { url: "BUNNY_DATABASE_URL", token: "BUNNY_DATABASE_AUTH_TOKEN" },
      tokenFrom: "none",
    });
    expect(tokensMade(result)).toEqual([]);
  });

  test("a .env that connects to this database already keeps its token: none is made", async () => {
    await writeFile(join(cwd, ".env"), `BUNNY_DATABASE_URL=${database.Url}\nBUNNY_DATABASE_AUTH_TOKEN=old\n`);
    const result = await runCli(["db", "quickstart", ID, "--lang", "rust", "--new-token", "--no-save-env"], {
      routes,
      env: KEY,
    });
    expect(result.exit).toBe(0);
    expect(tokensMade(result)).toEqual([]);
    expect(JSON.parse(result.stdout)).toMatchObject({ tokenFrom: "kept" });
  });
});

describe("db studio", () => {
  test("a dry run makes no token, serves nothing and opens nothing", async () => {
    const log = machineLog();
    const result = await runCli(["db", "studio", ID, "--dry-run", "--port", "5000"], {
      routes,
      env: KEY,
      machine: { log },
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(JSON.parse(result.stdout).local).toEqual([
      `would serve a studio for ${ID} at http://localhost:5000`,
      "would open http://localhost:5000/",
    ]);
    expect(tokensMade(result)).toEqual([]);
    expect(log.opened).toEqual([]);
  });

  test("a URL and its token need no key and no API", async () => {
    const args = ["db", "studio", "--url", database.Url, "--token", "mine", "--dry-run", "--no-open"];
    const result = await runCli(args, { routes });
    expect(result.exit, result.stdout).toBe(0);
    expect(result.requests).toEqual([]);
    expect(result.stdout).not.toContain("mine");
  });

  test("it asks first, so nobody to ask is a refusal that sends nothing", async () => {
    const result = await runCli(["db", "studio", ID], { routes, env: KEY });
    expect(result.exit).toBe(1);
    expect(result.stdout).toContain("needs confirmation");
    expect(result.requests).toEqual([]);
  });
});
