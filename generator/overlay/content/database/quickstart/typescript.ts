import { connect } from "@bunny.net/database-client";

// Reads BUNNY_DATABASE_URL and BUNNY_DATABASE_AUTH_TOKEN.
const db = connect();

const users = await db.prepare("SELECT * FROM users").all();
