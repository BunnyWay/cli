/**
 * The `Sql` port's live wire (`libsqlOver`) over a fake `fetch`: what goes
 * to the database's address, and how its answers and refusals come back.
 * Nothing reaches the network.
 */
import { Effect, Exit, Redacted } from "effect";
import { describe, expect, test } from "vitest";
import { isEncrypted, libsqlOver } from "./sql.ts";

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
