/**
 * The `Sql` port's live wire (`libsqlOver`) over a fake `fetch`: what goes
 * to the database's address, and how its answers and refusals come back.
 * And which address and token a run uses, over an in-memory API. Nothing
 * reaches the network.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apiInMemory } from "@bunny.net/catalogue";
import { NodeServices } from "@effect/platform-node";
import { Effect, Exit, Layer, Redacted } from "effect";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { type DatabaseGiven, databaseCredentials, isEncrypted, libsqlOver } from "./sql.ts";

interface Sent {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: { readonly requests: ReadonlyArray<Record<string, unknown>> };
}

const fakeFetch = (answer: (sent: Sent) => unknown, sent: Array<Sent>) =>
  (async (input: string | URL | Request, init?: RequestInit) => {
    const request: Sent = {
      url: String(input),
      headers: init?.headers as Record<string, string>,
      body: JSON.parse(String(init?.body)),
    };
    sent.push(request);
    return new Response(JSON.stringify(answer(request)), { status: 200 });
  }) as typeof fetch;

const ok = (result: unknown) => ({ type: "ok", response: { type: "execute", result } });

describe("libSQL over HTTPS", () => {
  test("a statement goes to the database's pipeline, with the token in the Authorization header only", async () => {
    const sent: Array<Sent> = [];
    const connection = libsqlOver(
      fakeFetch(
        () => ({
          baton: null,
          base_url: null,
          results: [
            ok({
              cols: [{ name: "n", decltype: null }],
              rows: [[{ type: "integer", value: "9007199254740993" }]],
              affected_row_count: 0,
              last_insert_rowid: null,
            }),
            { type: "ok", response: { type: "close" } },
          ],
        }),
        sent,
      ),
    )("db_1", "libsql://shop.lite.bunnydb.net", Redacted.make("tok"));
    const results = await Effect.runPromise(connection.run([{ sql: "SELECT ?", args: [1] }]));
    expect(results).toEqual([{ columns: ["n"], rows: [[9007199254740993n]], rowsAffected: 0 }]);
    expect(sent[0]?.url).toBe("https://shop.lite.bunnydb.net/v2/pipeline");
    expect(sent[0]?.headers.authorization).toBe("Bearer tok");
    expect(JSON.stringify(sent[0]?.body)).not.toContain("tok");
  });

  test("a transaction is one batch with foreign keys off, and a refusal names its statement", async () => {
    const sent: Array<Sent> = [];
    const connection = libsqlOver(
      fakeFetch(
        () => ({
          baton: null,
          base_url: null,
          results: [
            {
              type: "ok",
              response: {
                type: "batch",
                result: {
                  step_results: [null, null, null, null],
                  step_errors: [null, null, null, { message: "no such table: nope", code: "SQLITE_ERROR" }],
                },
              },
            },
            { type: "ok", response: { type: "close" } },
          ],
        }),
        sent,
      ),
    )("db_1", "libsql://shop.lite.bunnydb.net", Redacted.make("tok"));
    const exit = await Effect.runPromiseExit(
      connection.transaction([{ sql: "CREATE TABLE a (id INTEGER)" }, { sql: "INSERT INTO nope VALUES (1)" }]),
    );
    expect(Exit.isFailure(exit)).toBe(true);
    expect(JSON.stringify(exit)).toContain("no such table: nope");
    const [request] = sent;
    if (!request) throw new Error("nothing was sent");
    const steps = (request.body.requests[0] as { batch: { steps: Array<{ stmt: { sql: string } }> } }).batch.steps;
    expect(steps.map((step) => step.stmt.sql)).toEqual([
      "PRAGMA foreign_keys=off",
      "BEGIN IMMEDIATE",
      "CREATE TABLE a (id INTEGER)",
      "INSERT INTO nope VALUES (1)",
      "COMMIT",
      "ROLLBACK",
      "PRAGMA foreign_keys=on",
    ]);
  });

  test("only encrypted addresses get a token", () => {
    expect(isEncrypted("libsql://shop.lite.bunnydb.net")).toBe(true);
    expect(isEncrypted("https://shop.lite.bunnydb.net")).toBe(true);
    expect(isEncrypted("libsql://shop.lite.bunnydb.net?tls=0")).toBe(false);
    expect(isEncrypted("http://shop.lite.bunnydb.net")).toBe(false);
    expect(isEncrypted("not a url")).toBe(false);
  });
});

describe("a run's address and token", () => {
  const SHOP = "libsql://shop.lite.bunnydb.net";
  const BLOG = "libsql://blog.lite.bunnydb.net";
  let cwd: string;
  const previous = process.cwd();
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "bunny-credentials-"));
    process.chdir(cwd);
  });
  afterEach(() => process.chdir(previous));

  const env = (url: string, token?: string) =>
    writeFileSync(
      join(cwd, ".env"),
      `BUNNY_DATABASE_URL=${url}\n${token ? `BUNNY_DATABASE_AUTH_TOKEN="${token}"\n` : ""}`,
    );

  /** The credentials, or the refusal, and the API commands it took. */
  const resolve = async (flags: DatabaseGiven) => {
    const keys: Array<string> = [];
    const api = apiInMemory(
      {
        "db.get": { value: { Db: { Id: "db_shop", Url: SHOP } } },
        "db.list": {
          value: {
            Items: [
              { Id: "db_blog", Url: BLOG },
              { Id: "db_shop", Url: SHOP },
            ],
            HasMoreItems: false,
          },
        },
        "db.tokens.create": { value: { Token: "made" } },
      },
      keys,
    );
    const exit = await Effect.runPromiseExit(
      databaseCredentials(flags, Effect.succeed("db_shop")).pipe(
        Effect.provide(Layer.mergeAll(api, NodeServices.layer)),
      ),
    );
    if (Exit.isFailure(exit)) return { refused: String(exit.cause), keys };
    const { url, token, database, generated } = exit.value;
    return { url, token: Redacted.value(token), database, generated, keys };
  };

  test("the .env above this directory is enough on its own, with no API request", async () => {
    env(SHOP, "from-env");
    mkdirSync(join(cwd, "packages"));
    process.chdir(join(cwd, "packages"));
    expect(await resolve({})).toEqual({
      url: SHOP,
      token: "from-env",
      database: undefined,
      generated: false,
      keys: [],
    });
  });

  test("a database given by id never uses .env, which may be another database's", async () => {
    env(BLOG, "from-env");
    expect(await resolve({ database: "db_shop" })).toMatchObject({ url: SHOP, token: "made", generated: true });
  });

  test("the .env token goes only to the .env endpoint; elsewhere the database at the URL gets its own", async () => {
    env(BLOG, "from-env");
    expect(await resolve({ url: "https://blog.lite.bunnydb.net" })).toMatchObject({ token: "from-env", keys: [] });
    expect(await resolve({ url: SHOP })).toMatchObject({ token: "made", database: "db_shop", generated: true });
    const elsewhere = await resolve({ url: "https://blog.lite.bunnydb.net:8443" });
    expect(elsewhere.refused).toContain("No database of this account is at blog.lite.bunnydb.net:8443");
  });

  test("no token is made for a URL that isn't the database's own", async () => {
    const { refused, keys } = await resolve({ database: "db_shop", url: "https://evil.example.com" });
    expect(refused).toContain("isn't db_shop's");
    expect(keys).toEqual(["db.get"]);
  });

  test("a URL that isn't encrypted is refused even with its own token, from a flag or .env", async () => {
    const token = Redacted.make("mine");
    for (const url of ["http://shop.lite.bunnydb.net", `${SHOP}?tls=0`, "not a url"]) {
      expect(await resolve({ url, token })).toMatchObject({ refused: expect.stringContaining("encrypted"), keys: [] });
    }
    env("ws://shop.lite.bunnydb.net", "from-env");
    expect(await resolve({})).toMatchObject({ refused: expect.stringContaining("encrypted"), keys: [] });
  });
});
