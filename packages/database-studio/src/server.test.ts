import { request } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { sqliteClient } from "@bunny.net/database-adapter/sqlite";
import { afterAll, beforeAll, expect, test } from "vitest";
import { type RunningStudio, startStudio } from "./server.ts";

let studio: RunningStudio;
let base: string;

beforeAll(async () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL)");
  db.exec("INSERT INTO users (name) VALUES ('Ada'), ('Bo')");
  studio = await startStudio({ client: sqliteClient(db), port: 0 });
  base = `http://127.0.0.1:${studio.port}`;
});
afterAll(() => studio.close());

test("rows need the session token, which the page trades for a cookie", async () => {
  expect((await fetch(`${base}/api/users`)).status).toBe(401);

  const signIn = (token: string) =>
    fetch(`${base}/api/auth`, {
      method: "POST",
      body: JSON.stringify({ token }),
    });
  expect((await signIn("wrong")).status).toBe(401);
  const signedIn = await signIn(studio.sessionToken);
  expect(signedIn.status).toBe(204);
  const cookie = signedIn.headers.get("set-cookie")?.split(";")[0] ?? "";

  const rows = await fetch(`${base}/api/users?limit=1`, {
    headers: { cookie },
  });
  expect(await rows.json()).toMatchObject({ data: [{ id: 1, name: "Ada" }] });
});

test("a Host that isn't loopback is refused, as DNS rebinding would send", async () => {
  const status = await new Promise((resolve, reject) => {
    request(`${base}/api/users`, { headers: { host: "evil.example" } }, (res) =>
      resolve(res.statusCode),
    )
      .on("error", reject)
      .end();
  });
  expect(status).toBe(403);
});

test("a port in use says so", async () => {
  await expect(
    startStudio({
      client: sqliteClient(new DatabaseSync(":memory:")),
      port: studio.port,
    }),
  ).rejects.toThrow("already in use");
});
