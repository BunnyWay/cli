// A guestbook on Magic Containers, kept in a Bunny Database.
// GET / lists the latest entries; POST / with a `name` field adds one.
import { createServer } from "node:http";
import { connect } from "@bunny.net/database-client";

// Reads BUNNY_DATABASE_URL and BUNNY_DATABASE_AUTH_TOKEN, which bunny.jsonc sets.
const db = connect({ timeout: 5000 });

await db.sql`CREATE TABLE IF NOT EXISTS entries (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`.run();

const readBody = async (request) => {
  let text = "";
  for await (const chunk of request) text += chunk;
  return new URLSearchParams(text);
};

const server = createServer(async (request, response) => {
  try {
    if (request.method === "POST" && request.url === "/") {
      const name = (await readBody(request)).get("name")?.trim().slice(0, 80);
      if (!name) {
        response.writeHead(400, { "content-type": "text/plain" }).end("Send a name.\n");
        return;
      }
      await db.sql`INSERT INTO entries (name) VALUES (${name})`.run();
      response.writeHead(303, { location: "/" }).end();
      return;
    }
    if (request.method === "GET" && request.url === "/") {
      const entries = await db.sql`SELECT name, created_at FROM entries ORDER BY id DESC LIMIT 20`.all();
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ entries }, null, 2));
      return;
    }
    if (request.url === "/health") {
      response.writeHead(200).end("ok\n");
      return;
    }
    response.writeHead(404).end();
  } catch (error) {
    console.error(error);
    response.writeHead(500, { "content-type": "text/plain" }).end("Something went wrong.\n");
  }
});

const port = Number(process.env.PORT ?? 8080);
server.listen(port, () => console.log(`Listening on ${port}`));
