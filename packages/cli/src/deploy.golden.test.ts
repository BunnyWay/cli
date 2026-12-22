// biome-ignore-all lint/suspicious/noTemplateCurlyInString: bunny.jsonc uses ${...} in plain strings
/**
 * `bunny deploy`, pinned: what it plans and what it sends, for a project
 * made from nothing and for one whose objects already exist. Written before
 * deploy moved onto business objects, so the plans and the writes stay
 * exactly as they were (reads may differ).
 *
 * Each case snapshots `deploy --dry-run --output json`'s plan (or the error
 * it stops with), and the write requests `deploy --force` sends.
 */
import { readFileSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { type Route, runCli } from "./testing/harness.ts";

const KEY = { BUNNYNET_API_KEY: "test-key" };

let cwd: string;
let previous: string;
beforeEach(async () => {
  previous = process.cwd();
  cwd = await mkdtemp(join(tmpdir(), "bunny-golden-"));
  process.chdir(cwd);
});
afterEach(() => process.chdir(previous));

const SCRIPT = "export default () => new Response('shop');\n";

/** The example project's bunny.jsonc, read as it ships, so the example can't go stale. */
const EXAMPLE = readFileSync(new URL("../../../examples/deploy/bunny.jsonc", import.meta.url), "utf8");

// What the fake account has, as the API answers.
const zone = {
  Id: 42,
  Name: "shop-assets",
  Region: "DE",
  ZoneTier: 0,
  ReplicationRegions: ["NY"],
  StorageHostname: "storage.bunnycdn.com",
  Password: "pw",
  PullZones: [],
};
const pullZone = {
  Id: 7,
  Name: "shop-cdn",
  OriginType: 2,
  StorageZoneId: 42,
  Hostnames: [{ Id: 1, Value: "shop-cdn.b-cdn.net", IsSystemHostname: true, HasCertificate: true }],
};
const script = {
  Id: 9,
  Name: "shop-api",
  ScriptType: 1,
  DefaultHostname: "shop-api.bunny.run",
  CurrentReleaseId: 3,
  EdgeScriptVariables: [{ Id: 1, Name: "ASSETS_URL", Required: false, DefaultValue: "https://shop-cdn.b-cdn.net" }],
};
const database = {
  Id: "db_1",
  Name: "shop-main",
  Url: "libsql://shop-main.lite.bunnydb.net",
  PrimaryRegions: ["DE"],
  ReplicasRegions: [],
  StorageRegion: "eu-central-1",
  BlockReads: false,
  BlockWrites: false,
  SizeMaxBytes: 1000,
  CurrentSizeBytes: 10,
};

const routes: Record<string, Route> = {
  // Creates
  "storage.zones.create": { status: 201, body: zone },
  "pullzones.create": { status: 201, body: pullZone },
  "scripts.create": { status: 201, body: script },
  "db.regions": {
    body: {
      PrimaryRegions: [
        { Id: "DE", Name: "Frankfurt", Latitude: 50, Longitude: 8, Group: "EU", Country: { Alpha2: "DE" } },
      ],
      ReplicaRegions: [],
      StorageRegionAvailable: [{ Id: "eu-central-1", Name: "Europe", Group: "EU" }],
    },
  },
  "db.create": { body: { DbId: "db_2" } },
  // Reads
  "storage.zones.get": { body: zone },
  "pullzones.get": { body: pullZone },
  "scripts.get": { body: script },
  "scripts.code.get": { body: { Code: SCRIPT } },
  "scripts.secrets.list": { body: { Secrets: [{ Id: 1, Name: "STRIPE_KEY" }] } },
  "scripts.releases.active": { body: { Id: 3 } },
  "db.get": (request) => ({ body: { Db: { ...database, Id: request.path.split("/").at(-1) } } }),
  // Writes to what exists
  "storage.zones.update": { status: 204 },
  "pullzones.update": { body: pullZone },
  "pullzones.hostnames.add": { status: 204 },
  "scripts.update": { body: script },
  "scripts.code.set": { status: 204 },
  "scripts.variables.set": { body: {} },
  "scripts.secrets.set": { body: {} },
  "scripts.publish": { status: 204 },
  "db.update": (request) => ({ body: { Db: { ...database, Id: request.path.split("/").at(-1) } } }),
  "db.tokens.create": { body: { Token: "tok" } },
};

const project = async (config: string) => {
  await writeFile(join(cwd, "bunny.jsonc"), config);
  await writeFile(join(cwd, "script.js"), SCRIPT);
  await writeFile(join(cwd, ".env"), "STRIPE_KEY=sk_test_1\n");
};

/** The dry run's plan as JSON, or the error document it stopped with. */
const planOf = async (extra: ReadonlyArray<string> = []) => {
  const result = await runCli(["deploy", "--dry-run", "--output", "json", ...extra], { routes, env: KEY });
  const document = JSON.parse(result.stdout);

  return { exit: result.exit, ...("plan" in document ? { plan: document.plan } : document) };
};

/** The writes `--force` sends, in order. */
const writesOf = async (extra: ReadonlyArray<string> = []) => {
  const result = await runCli(["deploy", "--force", "--output", "json", ...extra], { routes, env: KEY });

  const failed = result.exit === 0 ? undefined : JSON.parse(result.stdout).error;

  return {
    exit: result.exit,
    ...(failed ? { error: failed } : {}),
    writes: result.requests
      .filter((request) => request.method !== "GET")
      .map(({ command, method, path, body }) => ({ command, method, path, ...(body ? { body } : {}) })),
  };
};

const existing = (parts: { storage?: string; pullzones?: string; scripts?: string; databases?: string }) => `{
  "version": "2026-12-15",
  "name": "shop",
  ${[
    parts.storage && `"storage": { "assets": ${parts.storage} }`,
    parts.pullzones && `"pullzones": { "cdn": ${parts.pullzones} }`,
    parts.scripts && `"scripts": { "api": ${parts.scripts} }`,
    parts.databases && `"databases": { "main": ${parts.databases} }`,
  ]
    .filter(Boolean)
    .join(",\n  ")}
}
`;

const unchanged = {
  storage: `{ "id": 42, "region": "DE", "tier": "hdd", "replicas": ["NY"] }`,
  pullzones: `{ "id": 7, "origin": { "storage": "assets" } }`,
  scripts: `{ "id": 9, "type": "standalone", "entry": "script.js", "vars": { "ASSETS_URL": "\${pullzones.cdn.url}" }, "secrets": ["STRIPE_KEY"] }`,
  databases: `{ "id": "db_1", "regions": { "primary": ["DE"] }, "storageRegion": "eu-central-1" }`,
};

describe("deploy, where its variables come from", () => {
  const config = existing({ scripts: `{ "id": 9, "secrets": ["STRIPE_KEY", "SHELL_ONLY"] }` });
  afterEach(() => vi.unstubAllEnvs());

  test("with your own key, the env file and the environment, and the plan names the latter", async () => {
    await project(config);
    vi.stubEnv("SHELL_ONLY", "from-shell");
    const result = await runCli(["deploy", "--dry-run", "--output", "json"], { routes, env: KEY });
    expect(result.exit, result.stdout).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ apiKey: "BUNNYNET_API_KEY", fromEnvironment: ["SHELL_ONLY"] });
  });

  test("with the env file's key, that file alone", async () => {
    await project(config);
    await writeFile(join(cwd, ".env"), "BUNNYNET_API_KEY=file-key\nSTRIPE_KEY=sk_test_1\n");
    vi.stubEnv("SHELL_ONLY", "from-shell");
    const missing = await runCli(["deploy", "--force", "--output", "json"], { routes, env: {} });
    expect(missing.exit).not.toBe(0);
    expect(JSON.parse(missing.stdout).error).toContain("SHELL_ONLY} isn't set in .env, where the API key comes from");
    expect(missing.requests.filter((request) => request.method !== "GET")).toEqual([]);
  });
});

describe("deploy, pinned", () => {
  test("the example, made from nothing", async () => {
    await project(EXAMPLE);
    expect(await planOf()).toMatchSnapshot();
    expect(await writesOf()).toMatchSnapshot();
  });

  test("the example's staging environment", async () => {
    await project(EXAMPLE);
    expect(await planOf(["--env", "staging"])).toMatchSnapshot();
  });

  test("everything exists and matches: nothing to do", async () => {
    await project(existing(unchanged));
    expect(await planOf()).toMatchSnapshot();
    expect(await writesOf()).toMatchSnapshot();
  });

  test("--update-secrets resends every secret", async () => {
    await project(existing(unchanged));
    expect(await planOf(["--update-secrets"])).toMatchSnapshot();
    expect(await writesOf(["--update-secrets"])).toMatchSnapshot();
  });

  test("updates to every kind", async () => {
    await project(
      existing({
        storage: `{ "id": 42, "region": "DE", "tier": "hdd", "replicas": ["NY", "LA"] }`,
        pullzones: `{ "id": 7, "origin": { "url": "https://origin.example.com" }, "domains": ["cdn.shop.example"] }`,
        scripts: `{ "id": 9, "type": "middleware", "vars": { "ASSETS_URL": "https://elsewhere.example", "MODE": "live" }, "secrets": { "STRIPE_KEY": "\${STRIPE_KEY}", "NEW_KEY": "\${STRIPE_KEY}" } }`,
        databases: `{ "id": "db_1", "regions": { "primary": ["DE", "NY"], "replicas": ["LA"] } }`,
      }),
    );
    expect(await planOf()).toMatchSnapshot();
    expect(await writesOf()).toMatchSnapshot();
  });

  test("a script's code from its entry file changes, and is published", async () => {
    await project(existing({ scripts: `{ "id": 9, "entry": "script.js" }` }));
    await writeFile(join(cwd, "script.js"), "export default 3;\n");
    expect(await planOf()).toMatchSnapshot();
    expect(await writesOf()).toMatchSnapshot();
  });

  test("an existing script waits for a new database: its url and token are sent last", async () => {
    await project(
      existing({
        scripts: `{ "id": 9, "vars": { "DATABASE_URL": "\${databases.main.url}" }, "secrets": { "DATABASE_TOKEN": "\${databases.main.token}" } }`,
        databases: `{ "regions": { "primary": ["DE"] } }`,
      }),
    );
    expect(await planOf()).toMatchSnapshot();
    expect(await writesOf()).toMatchSnapshot();
  });

  test("a token of an existing database is made at deploy", async () => {
    await project(
      existing({
        scripts: `{ "id": 9, "vars": { "DB_TOKEN_VAR": "\${databases.main.token}" }, "secrets": { "DATABASE_TOKEN": "\${databases.main.token}" } }`,
        databases: unchanged.databases,
      }),
    );
    expect(await planOf()).toMatchSnapshot();
    expect(await writesOf()).toMatchSnapshot();
  });

  test("a new pull zone in front of an existing script", async () => {
    await project(
      existing({
        pullzones: `{ "origin": { "script": "api" }, "domains": ["api.shop.example"] }`,
        scripts: `{ "id": 9 }`,
      }),
    );
    expect(await planOf()).toMatchSnapshot();
    expect(await writesOf()).toMatchSnapshot();
  });

  test.each([
    ["storage region", { storage: `{ "id": 42, "region": "NY" }` }],
    ["storage tier", { storage: `{ "id": 42, "tier": "ssd" }` }],
    ["database storage region", { databases: `{ "id": "db_1", "storageRegion": "us" }` }],
    ["a storage zone's name", { storage: `{ "id": 42, "name": "other" }` }],
    ["replicas can only grow", { storage: `{ "id": 42, "replicas": [] }` }],
  ])("can't change: %s", async (_, parts) => {
    await project(existing(parts));
    expect(await planOf()).toMatchSnapshot();
    expect((await writesOf()).writes).toEqual([]);
  });

  test.each([
    ["a missing required field", { databases: `{ }` }],
    ["a tier that doesn't exist", { storage: `{ "region": "DE", "tier": "nvme" }` }],
    ["an origin naming nothing declared", { pullzones: `{ "origin": { "storage": "nope" } }` }],
    [
      "a ref to an output that doesn't exist",
      { scripts: `{ "vars": { "X": "\${storage.assets.colour}" } }`, storage: `{ "region": "DE" }` },
    ],
    ["a ref to nothing declared", { scripts: `{ "vars": { "X": "\${storage.nope.id}" } }` }],
  ])("refused before anything is sent: %s", async (_, parts) => {
    await project(existing(parts));
    expect(await planOf()).toMatchSnapshot();
  });
});

/**
 * `--dry-run` also runs the deploy over the planning port and lists the
 * requests it would send. For objects that exist, those are exactly the
 * writes `--force` sends (secret values withheld); a create whose id is a
 * string (a database) stops the preview there, and the plan still stands.
 */
describe("deploy --dry-run's preview", () => {
  const previewOf = async () => {
    const result = await runCli(["deploy", "--dry-run", "--output", "json"], { routes, env: KEY });
    const { plan: _plan, ...rest } = JSON.parse(result.stdout);

    return { exit: result.exit, ...rest };
  };
  const asSent = (write: { command: string; method: string; url: string; body?: unknown }) => ({
    command: write.command,
    method: write.method,
    path: new URL(write.url).pathname,
    ...(write.body !== undefined ? { body: write.body } : {}),
  });
  // What a preview can't know: secret values (withheld) and tokens (made at deploy).
  const withheld = (body: unknown) => {
    if (!body || typeof body !== "object") return body;
    const shown: Record<string, unknown> = { ...body };
    if ("Secret" in shown) shown.Secret = "<withheld>";
    if (shown.DefaultValue === "tok") shown.DefaultValue = "<generated at deploy>";
    return shown;
  };

  test.each([
    [
      "updates to every kind",
      existing({
        storage: `{ "id": 42, "region": "DE", "tier": "hdd", "replicas": ["NY", "LA"] }`,
        pullzones: `{ "id": 7, "origin": { "url": "https://origin.example.com" }, "domains": ["cdn.shop.example"] }`,
        scripts: `{ "id": 9, "type": "middleware", "vars": { "ASSETS_URL": "https://elsewhere.example", "MODE": "live" }, "secrets": { "STRIPE_KEY": "\${STRIPE_KEY}", "NEW_KEY": "\${STRIPE_KEY}" } }`,
        databases: `{ "id": "db_1", "regions": { "primary": ["DE", "NY"], "replicas": ["LA"] } }`,
      }),
    ],
    [
      "a token of an existing database",
      existing({
        scripts: `{ "id": 9, "vars": { "DB_TOKEN_VAR": "\${databases.main.token}" } }`,
        databases: unchanged.databases,
      }),
    ],
    [
      "a new pull zone in front of an existing script",
      existing({ pullzones: `{ "origin": { "script": "api" } }`, scripts: `{ "id": 9 }` }),
    ],
  ])("%s: the requests --force sends", async (_, config) => {
    await project(config);
    const preview = await previewOf();
    const sent = await writesOf();
    expect(preview.exit).toBe(0);
    expect(preview.stopped).toBeUndefined();
    expect(preview.writes.map(asSent)).toEqual(
      sent.writes.map((write) => ({ ...write, ...(write.body ? { body: withheld(write.body) } : {}) })),
    );
  });

  test("a project made from nothing: each create, the ids it would write back, and where it stops", async () => {
    await project(EXAMPLE);
    expect(await previewOf()).toMatchSnapshot();
  });

  test("as text, after the plan", async () => {
    await project(existing({ storage: `{ "id": 42, "region": "DE", "tier": "hdd", "replicas": ["NY", "LA"] }` }));
    const result = await runCli(["deploy", "--dry-run", "--output", "text"], {
      routes,
      env: KEY,
      terminal: { stderr: true },
    });
    expect({ exit: result.exit, stdout: result.stdout, stderr: result.stderr }).toMatchSnapshot();
  });
});
