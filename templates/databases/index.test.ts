import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { splitStatements } from "../../packages/database-shell/src/parser.ts";

interface DatabaseTemplate {
  id: string;
  name: string;
  description: string;
  tables: string[];
  views?: string[];
}

const dir = import.meta.dirname;
const index: DatabaseTemplate[] = JSON.parse(
  readFileSync(join(dir, "index.json"), "utf8"),
);

function objectNames(db: DatabaseSync, type: "table" | "view"): string[] {
  return db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all(type)
    .map((row) => String(row.name));
}

test("every indexed template has an icon and a schema that applies twice to SQLite and creates exactly the listed tables and views", () => {
  expect(index.length).toBeGreaterThan(0);
  for (const template of index) {
    expect(existsSync(join(dir, `${template.id}.svg`))).toBe(true);
    const sql = readFileSync(join(dir, `${template.id}.sql`), "utf8");
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    for (const statement of splitStatements(sql)) db.exec(statement);
    db.exec(sql);
    expect(objectNames(db, "table")).toEqual([...template.tables].sort());
    expect(objectNames(db, "view")).toEqual([...(template.views ?? [])].sort());
    db.close();
  }
});

test("every schema and icon file belongs to an indexed template", () => {
  const ids = new Set(index.map((template) => template.id));
  for (const file of readdirSync(dir)) {
    const match = file.match(/^(.+)\.(sql|svg)$/);
    if (match) expect(ids.has(match[1]!)).toBe(true);
  }
});
