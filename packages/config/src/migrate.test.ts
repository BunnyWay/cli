import { Effect, Exit } from "effect";
import { parse } from "jsonc-parser";
import { describe, expect, test } from "vitest";
import { CONFIG_VERSION, parseConfig } from "./config.ts";
import { type MigrateFrom, migrate } from "./migrate.ts";

const run = (from: MigrateFrom) => Effect.runPromiseExit(migrate(from));
const ok = async (from: MigrateFrom) => {
  const exit = await run(from);
  if (Exit.isFailure(exit)) throw new Error(JSON.stringify(exit.cause));
  return exit.value;
};
const failure = async (from: MigrateFrom) => JSON.stringify(await run(from));

// What the released CLI (v0.25, with BunnyWay/cli#336's scripts block) leaves in a project.
const RELEASED = `{
  // the released CLI's
  "$schema": "./node_modules/@bunny.net/config/generated/schema.json",
  "version": "2026-05-11",
  "app": {
    "name": "shop",
    "scaling": { "min": 1, "max": 3 },
    "regions": { "allowed": ["DE", "UK"], "required": ["DE"] },
    "containers": {
      "web": {
        "image": "nginx:latest",
        "command": ["nginx", "-g", "daemon off;"],
        "env": { "MODE": "prod" },
        "endpoints": [{ "type": "cdn", "ssl": true, "ports": [{ "public": 80, "container": 8080 }] }],
        "volumes": [{ "name": "data", "mount": "/data", "size": 1 }]
      }
    }
  },
  "sites": { "name": "docs", "dir": "dist", "build": "npm run build", "spa": true, "keep": 5 },
  "scripts": {
    "id": 12,
    "name": "api",
    "type": "standalone",
    "main": "dist/index.js",
    "engine": { "kind": "bunny-deno" },
    "pullZones": [{ "id": 7 }],
    "assets": { "directory": "public", "binding": "api-assets", "uploadMode": "in-sync" }
  }
}`;

const LINKS = {
  "app.json": JSON.stringify({ id: "app_1", containers: { web: { id: "c1", registry: "42" } } }),
  "site.json": JSON.stringify({ id: 99, name: "docs" }),
  "script.json": JSON.stringify({ id: 12, name: "api", scriptType: 1 }),
  "database.json": JSON.stringify({ id: "db_1", name: "Main DB" }),
  "dns.json": JSON.stringify({ id: 5, domain: "example.com" }),
};

describe("bunny migrate", () => {
  test("a released project becomes one bunny.jsonc this CLI reads, ids and all", async () => {
    const migration = await ok({ config: RELEASED, links: LINKS, directory: "Shop Front" });
    expect(migration.replaced).toBe(true);
    // The written file is one this CLI parses.
    expect(
      Exit.isSuccess(await Effect.runPromiseExit(parseConfig(migration.text) as Effect.Effect<unknown, unknown>)),
    ).toBe(true);
    expect(parse(migration.text)).toEqual({
      version: CONFIG_VERSION,
      name: "shop-front",
      apps: {
        shop: {
          id: "app_1",
          name: "shop",
          regions: ["DE"],
          scaling: { min: 1, max: 3 },
          containers: {
            web: {
              image: "nginx:latest",
              registry: "42",
              port: 8080,
              command: ["nginx", "-g", "daemon off;"],
              env: { MODE: "prod" },
            },
          },
        },
      },
      sites: { docs: { id: 99, name: "docs", dir: "dist", build: "npm run build", spa: true, keep: 5 } },
      scripts: {
        api: {
          id: 12,
          name: "api",
          type: "standalone",
          entry: "dist/index.js",
          assets: { directory: "public", binding: "api-assets" },
        },
      },
      databases: { "main-db": { id: "db_1" } },
    });
    expect(migration.entries.map((entry) => [`${entry.section}.${entry.key}`, entry.from])).toEqual([
      ["apps.shop", ["bunny.jsonc app", ".bunny/app.json"]],
      ["sites.docs", ["bunny.jsonc sites", ".bunny/site.json"]],
      ["scripts.api", ["bunny.jsonc scripts", ".bunny/script.json"]],
      ["databases.main-db", [".bunny/database.json"]],
    ]);
    // dns.json has nowhere to go, so it stays.
    expect(migration.carried).toEqual(["app.json", "site.json", "script.json", "database.json"]);
    expect(migration.notes).toEqual([
      "app.regions: only the required ones (DE) are carried; an app runs in the regions it's given. Add UK to regions to run there too",
      "app.containers.web.volumes aren't carried: an app keeps the ones it has; see `bunny apps volumes`",
      "scripts.pullZones isn't carried: a script's assets go to its own pull zone. Point another pull zone at the script with `bunny pullzones` (middlewareScriptId)",
      ".bunny/dns.json (zone example.com) isn't carried: DNS zones aren't linked in bunny.jsonc, so name the zone in each `bunny dns` command",
      "The old bunny.jsonc's comments aren't carried: the file is written anew",
    ]);
  });

  test("links alone start a file; a DNS script keeps its type and entry, and one with no id is left", async () => {
    const migration = await ok({
      links: {
        "dns-script.json": JSON.stringify({ id: 3, name: "resolver", scriptType: 0, entry: "handleQuery.js" }),
        "script.json": JSON.stringify({ scriptType: 1 }),
        "storage.json": JSON.stringify({ id: 8, name: "uploads" }),
        "stream.json": "{ not json",
      },
      directory: "proj",
    });
    expect(parse(migration.text)).toEqual({
      version: CONFIG_VERSION,
      name: "proj",
      scripts: { resolver: { id: 3, type: "dns", entry: "handleQuery.js" } },
      storage: { uploads: { id: 8 } },
    });
    expect(migration.carried).toEqual(["dns-script.json", "storage.json"]);
    expect(migration.notes).toEqual([
      ".bunny/stream.json isn't JSON, so it's left as it is",
      ".bunny/script.json links nothing yet (no id), so it's left as it is",
    ]);
  });

  test("a current file keeps its comments and what it links, and a taken name gets a suffix", async () => {
    const config = `{
  // ours
  "version": "${CONFIG_VERSION}",
  "name": "shop",
  "storage": { "uploads": { "id": 8 } },
  "pullzones": { "cdn": { "id": 1 } }
}`;
    const migration = await ok({
      config,
      links: {
        "storage.json": JSON.stringify({ id: 8, name: "uploads" }),
        "pullzone.json": JSON.stringify({ id: 2, name: "cdn" }),
      },
      directory: "shop",
    });
    expect(migration.replaced).toBe(false);
    expect(migration.text).toContain("// ours");
    expect(parse(migration.text).pullzones).toEqual({ cdn: { id: 1 }, "cdn-2": { id: 2 } });
    expect(migration.notes).toEqual([".bunny/storage.json: storage.uploads links it already"]);
    // Both links are in bunny.jsonc now, so both go.
    expect(migration.carried).toEqual(["storage.json", "pullzone.json"]);
  });

  test("nothing to do, or a newer file, is said and nothing is written", async () => {
    expect(
      await failure({ config: `{ "version": "${CONFIG_VERSION}", "name": "shop" }`, links: {}, directory: "x" }),
    ).toContain("Nothing to migrate: bunny.jsonc is this CLI's format");
    expect(await failure({ links: {}, directory: "x" })).toContain(
      "Nothing to migrate: no bunny.jsonc here, and there are no links in .bunny/",
    );
    expect(await failure({ config: `{ "version": "2099-01-01", "name": "x" }`, links: {}, directory: "x" })).toContain(
      "newer than this CLI reads",
    );
  });
});
