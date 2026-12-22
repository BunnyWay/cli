/**
 * `bunny sites`, end to end against the fake API and a fake Edge Storage:
 * the business object with local effects (a directory read, a bunny.jsonc
 * link, git for the deploy id, probing the edge until it serves the deploy)
 * and a second port (`Files`, over the generated storage client). This
 * machine is the harness's fake: no git runs and nothing is fetched.
 */
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { machineLog, runCli } from "./testing/harness.ts";

const KEY = { BUNNYNET_API_KEY: "test-key" };
const ZONE = "sites-docs-abc123";
const STATE = `${ZONE}/_bunny/site.json`;

const storageZone = {
  Id: 42,
  Name: ZONE,
  Region: "DE",
  ZoneTier: 0,
  Password: "zone-pass",
  StorageHostname: "storage.bunnycdn.com",
  PullZones: [{ Id: 7, Name: ZONE }],
};
const pullZone = {
  Id: 7,
  Name: ZONE,
  StorageZoneId: 42,
  Hostnames: [{ Id: 70, Value: `${ZONE}.b-cdn.net`, IsSystemHostname: true, HasCertificate: true, ForceSSL: true }],
  EdgeRules: [],
};
const state = {
  version: 2,
  name: "docs",
  storageZoneId: 42,
  pullZoneId: 7,
  keep: 0,
  current: "aaa111aaa111",
  deploys: [
    {
      id: "aaa111aaa111",
      createdAt: "2026-12-01T10:00:00.000Z",
      source: "content",
      contentHash: "aaa111aaa111",
      files: 1,
      bytes: 5,
    },
  ],
};
const existing = () => new Map([[STATE, new TextEncoder().encode(JSON.stringify(state))]]);
const decode = (bytes: Uint8Array | undefined) =>
  JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;

const reads = {
  "storage.zones.get": { body: storageZone },
  "pullzones.get": { body: pullZone },
};
const writes = {
  "pullzones.update": { body: pullZone },
  "pullzones.edge-rules.upsert": { status: 201 },
  "pullzones.hostnames.force-ssl": { status: 204 },
  "storage.zones.update": { status: 204 },
  "pullzones.purge": { status: 204 },
};
const empty = { "pullzones.list": { body: [] }, "storage.zones.list": { body: [] } };
const creates = {
  "storage.zones.create": { status: 201, body: { ...storageZone, PullZones: [] } },
  "pullzones.create": { status: 201, body: pullZone },
};

let cwd: string;
let previous: string;
beforeEach(async () => {
  previous = process.cwd();
  cwd = await mkdtemp(join(tmpdir(), "bunny-sites-"));
  process.chdir(cwd);
});
afterEach(() => {
  process.chdir(previous);
});

const SHA = "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d";

/** The edge: on each try, the deploy `deploy` says it serves (by default the one the probe asks about). */
const serving =
  (deploy: (newest: string, call: number) => string = (newest) => newest) =>
  (url: string, call: number) => ({
    status: 404,
    headers: { "x-bunny-deploy": deploy(url.split("/").at(-1)?.replace(/-\d+$/, "") ?? "", call) },
  });

const commands = (result: { readonly requests: ReadonlyArray<{ readonly command: string }> }) =>
  result.requests.map(({ command }) => command);

describe("sites create", () => {
  test("makes the zones through the storage zone's create, adds rules and state, and links the directory", async () => {
    const storage = new Map<string, Uint8Array>();
    const result = await runCli(["sites", "create", "docs"], {
      routes: { ...empty, ...creates, ...reads, ...writes },
      storage,
      env: KEY,
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(commands(result)).toEqual([
      "pullzones.list",
      "storage.zones.list",
      "storage.zones.create",
      "pullzones.create",
      "pullzones.get",
      "pullzones.update",
      ...Array(6).fill("pullzones.edge-rules.upsert"),
      "pullzones.hostnames.force-ssl",
      "storage.zones.get",
      "storage.files.put",
    ]);
    const zoneName = (result.requests[2]?.body as { Name?: string } | undefined)?.Name;
    expect(zoneName).toMatch(/^sites-docs-[a-z0-9]{6}$/);
    expect(decode(storage.get(STATE))).toEqual({
      version: 2,
      name: "docs",
      storageZoneId: 42,
      pullZoneId: 7,
      keep: 0,
      deploys: [],
    });
    expect(JSON.parse(result.stdout)).toMatchObject({ id: 42, name: "docs", url: `https://${ZONE}.b-cdn.net` });
    const config = await readFile(join(cwd, "bunny.jsonc"), "utf8");
    expect(JSON.parse(config)).toEqual({
      version: "2026-12-15",
      name: expect.any(String),
      sites: { docs: { id: 42 } },
    });
    await expect(stat(join(cwd, ".bunny"))).rejects.toThrow();
  });

  test("links into an existing bunny.jsonc, keeping its comments and other sections", async () => {
    const before = `{
  // the shop
  "version": "2026-12-15",
  "name": "shop",
  "storage": { "assets": { "id": 5, "region": "DE" } }
}
`;
    await writeFile(join(cwd, "bunny.jsonc"), before);
    const result = await runCli(["sites", "create", "docs", "--region", "NY"], {
      routes: { ...empty, ...creates, ...reads, ...writes },
      storage: new Map(),
      env: KEY,
    });
    expect(result.exit, result.stdout).toBe(0);
    const after = await readFile(join(cwd, "bunny.jsonc"), "utf8");
    expect(after).toContain("// the shop");
    const parsed = JSON.parse(after.replace("// the shop", ""));
    expect(parsed.storage).toEqual({ assets: { id: 5, region: "DE" } });
    expect(parsed.sites).toEqual({ docs: { id: 42 } });
  });

  test("--dry-run reads, plans every write and the files, and changes nothing here or there", async () => {
    const storage = new Map<string, Uint8Array>();
    const result = await runCli(["sites", "create", "docs", "--dry-run", "--region", "NY"], {
      routes: empty,
      storage,
      env: KEY,
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(commands(result)).toEqual(["pullzones.list", "storage.zones.list"]);
    const plan = JSON.parse(result.stdout);
    expect(plan.writes.map((write: { command: string }) => write.command)).toEqual([
      "storage.zones.create",
      "pullzones.create",
      "pullzones.update",
      ...Array(6).fill("pullzones.edge-rules.upsert"),
    ]);
    expect(plan.writes[1].body).toMatchObject({ StorageZoneId: "<id from step 1>", OriginType: 2 });
    expect(plan.files).toEqual([expect.stringMatching(/^would write sites-docs-[a-z0-9]{6}\/_bunny\/site\.json$/)]);
    expect(plan.local).toEqual(["would link it in bunny.jsonc (sites)"]);
    expect(storage.size).toBe(0);
    await expect(stat(join(cwd, "bunny.jsonc"))).rejects.toThrow();
  });

  test("the name's pattern and the SSD rule are checked before anything is sent", async () => {
    const badName = await runCli(["sites", "create", "Not_A_Name"], { routes: {}, env: KEY });
    expect(badName.exit).toBe(1);
    expect(badName.requests).toEqual([]);
    expect(JSON.parse(badName.stdout).error).toMatch(/3-47 lowercase letters/);
    const ssd = await runCli(["sites", "create", "docs", "--tier", "ssd", "--region", "NY"], { routes: {}, env: KEY });
    expect(JSON.parse(ssd.stdout).error).toBe("The ssd tier only exists in DE");
  });
});

describe("sites status and list", () => {
  test("status takes the id bunny.jsonc links when it's left out", async () => {
    await writeFile(
      join(cwd, "bunny.jsonc"),
      JSON.stringify({ version: "2026-12-15", name: "docs", sites: { docs: { id: 42 } } }),
    );
    const result = await runCli(["sites", "status"], { routes: reads, storage: existing(), env: KEY });
    expect(result.exit, result.stdout).toBe(0);
    expect(commands(result)).toEqual(["storage.zones.get", "storage.files.get", "pullzones.get"]);
    expect(result.requests[1]).toMatchObject({ path: `/${STATE}` });
    expect(JSON.parse(result.stdout)).toMatchObject({ id: 42, live: "aaa111aaa111", url: `https://${ZONE}.b-cdn.net` });
  });

  test("without an id, a link or a terminal, it says how to name one", async () => {
    const result = await runCli(["sites", "status"], { routes: {}, env: KEY });
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout).error).toBe(
      "Which site? Pass its id or its storage zone's Name, or link one in bunny.jsonc (sites)",
    );
  });

  test("with several linked and no terminal, it names them instead of guessing", async () => {
    await writeFile(
      join(cwd, "bunny.jsonc"),
      JSON.stringify({ version: "2026-12-15", name: "docs", sites: { docs: { id: 42 }, blog: { id: 43 } } }),
    );
    const result = await runCli(["sites", "status"], { routes: {}, env: KEY });
    expect(result.exit).toBe(1);
    expect(result.requests).toEqual([]);
    expect(JSON.parse(result.stdout).error).toBe("bunny.jsonc links 2 in sites (docs, blog). Pass the site's id");
  });

  test("list: storage-backed pull zones whose state names them back", async () => {
    const result = await runCli(["sites", "list"], {
      routes: { "pullzones.list": { body: [pullZone] }, "storage.zones.list": { body: [storageZone] } },
      storage: existing(),
      env: KEY,
    });
    expect(JSON.parse(result.stdout)).toEqual([
      { id: 42, name: "docs", url: `https://${ZONE}.b-cdn.net`, live: "aaa111aaa111", deploys: 1 },
    ]);
  });
});

describe("sites deploy", () => {
  const build = async () => {
    await mkdir(join(cwd, "dist/assets"), { recursive: true });
    await writeFile(join(cwd, "dist/index.html"), "<h1>hi</h1>");
    await writeFile(join(cwd, "dist/assets/app.css"), "h1{}");
    await writeFile(join(cwd, "dist/.DS_Store"), "junk");
  };

  test("reads the directory, uploads with checksums, records the deploy and makes it live", async () => {
    await build();
    const storage = existing();
    const log = machineLog();
    const result = await runCli(["sites", "deploy", "dist", "--site", "42"], {
      routes: { ...reads, ...writes },
      storage,
      env: KEY,
      machine: { edge: serving(), log },
    });
    expect(result.exit, result.stdout).toBe(0);
    const document = JSON.parse(result.stdout);
    const id = document.deploy.id;
    expect(document).toMatchObject({
      site: { id: 42, name: "docs" },
      deploy: { files: 2, bytes: 15, notFound: null },
      uploaded: 2,
      previous: "aaa111aaa111",
      edge: "serving",
    });
    // Not a git repository here, so the id is the content hash; the edge is asked once, and serves it.
    expect(document.deploy).toMatchObject({ source: "content", id: expect.stringMatching(/^[0-9a-f]{12}$/) });
    expect(log.git).toEqual(["dist"]);
    expect(log.probed).toEqual([`https://${ZONE}.b-cdn.net/__bunny_promote/${id}-0`]);
    expect(commands(result)).toEqual([
      "storage.zones.get",
      "storage.files.get",
      "pullzones.get",
      "storage.files.put",
      "storage.files.put",
      "storage.files.put",
      // Already live once, so the cache settings stay as they are.
      ...Array(6).fill("pullzones.edge-rules.upsert"),
      "storage.zones.update",
      "pullzones.purge",
      "storage.files.put",
      // Once the edge serves it.
      "pullzones.purge",
    ]);
    expect([...storage.keys()].sort()).toEqual([
      STATE,
      `${ZONE}/deploys/${id}/assets/app.css`,
      `${ZONE}/deploys/${id}/index.html`,
    ]);
    expect(decode(storage.get(STATE))).toMatchObject({ current: id, previous: "aaa111aaa111" });
    const rewrite = result.requests.filter(({ command }) => command === "pullzones.edge-rules.upsert").at(-1);
    expect(rewrite?.body).toMatchObject({ ActionType: 17, ActionParameter3: `/deploys/${id}/` });
  });

  test("--dry-run reads the site and the directory, and uploads nothing", async () => {
    await build();
    const storage = existing();
    const log = machineLog();
    const result = await runCli(["sites", "deploy", "dist", "--site", "42", "--dry-run"], {
      routes: reads,
      storage,
      env: KEY,
      machine: { git: { root: cwd, sha: SHA, dirty: false }, edge: serving(), log },
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(commands(result)).toEqual(["storage.zones.get", "storage.files.get", "pullzones.get"]);
    const plan = JSON.parse(result.stdout);
    // Git only reads, so a dry run asks it, and plans the deploy under the commit's sha.
    expect(log.git).toEqual(["dist"]);
    expect(plan.files).toEqual([
      `would upload 2 files (15 bytes) to ${ZONE}/deploys/1a2b3c4d/`,
      `would write ${STATE} (2 times)`,
    ]);
    expect(plan.writes.map((write: { command: string }) => write.command)).toEqual([
      ...Array(6).fill("pullzones.edge-rules.upsert"),
      "storage.zones.update",
      "pullzones.purge",
      "pullzones.purge",
    ]);
    // The wait is planned, not polled.
    expect(plan.local).toEqual(["would wait for the edge to serve deploy 1a2b3c4d"]);
    expect(log.probed).toEqual([]);
    expect(log.sleeps).toEqual([]);
    expect(decode(storage.get(STATE))).toEqual(state);
  });

  test("the linked site's dir and spa in bunny.jsonc stand in for the ones left out", async () => {
    await build();
    await writeFile(
      join(cwd, "bunny.jsonc"),
      JSON.stringify({ version: "2026-12-15", name: "p", sites: { docs: { id: 42, dir: "dist", spa: true } } }),
    );
    const result = await runCli(["sites", "deploy"], {
      routes: { ...reads, ...writes },
      storage: existing(),
      env: KEY,
      machine: { edge: serving(), log: machineLog() },
      terminal: { stderr: true },
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(result.stderr).toContain("Using dist (bunny.jsonc: sites.docs.dir)");
    expect(JSON.parse(result.stdout).deploy).toMatchObject({ files: 2, notFound: "spa" });
  });

  test("in a clean git repository, the deploy is the commit's short sha", async () => {
    await build();
    const storage = existing();
    const log = machineLog();
    const result = await runCli(["sites", "deploy", "dist", "--site", "42"], {
      routes: { ...reads, ...writes },
      storage,
      env: KEY,
      machine: { git: { root: cwd, sha: SHA, dirty: false }, edge: serving(), log },
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(JSON.parse(result.stdout).deploy).toMatchObject({ id: "1a2b3c4d", source: "git" });
    expect([...storage.keys()].filter((key) => key.includes("/deploys/")).sort()).toEqual([
      `${ZONE}/deploys/1a2b3c4d/assets/app.css`,
      `${ZONE}/deploys/1a2b3c4d/index.html`,
    ]);
    expect((decode(storage.get(STATE)).deploys as Array<Record<string, unknown>>)[0]).toMatchObject({
      id: "1a2b3c4d",
      source: "git",
      gitSha: "1a2b3c4d",
    });
    expect(log.probed).toEqual([`https://${ZONE}.b-cdn.net/__bunny_promote/1a2b3c4d-0`]);
  });

  test("a dirty repository falls back to the content hash", async () => {
    await build();
    const storage = existing();
    const result = await runCli(["sites", "deploy", "dist", "--site", "42"], {
      routes: { ...reads, ...writes },
      storage,
      env: KEY,
      machine: { git: { root: cwd, sha: SHA, dirty: true }, edge: serving() },
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(JSON.parse(result.stdout).deploy).toMatchObject({
      source: "content",
      id: expect.stringMatching(/^[0-9a-f]{12}$/),
    });
    expect((decode(storage.get(STATE)).deploys as Array<Record<string, unknown>>)[0]).toMatchObject({
      source: "content",
      gitSha: "1a2b3c4d",
      dirty: true,
    });
  });

  test("waits for the edge to serve the deploy, saying so on stderr in a terminal", async () => {
    await build();
    const log = machineLog();
    const result = await runCli(["sites", "deploy", "dist", "--site", "42", "--output", "json"], {
      routes: { ...reads, ...writes },
      storage: existing(),
      env: KEY,
      terminal: { stderr: true },
      machine: {
        git: { root: cwd, sha: SHA, dirty: false },
        edge: serving((newest, call) => (call < 2 ? "aaa111aaa111" : newest)),
        log,
      },
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(JSON.parse(result.stdout).edge).toBe("serving");
    expect(log.probed).toHaveLength(3);
    // 1s and 1.5s between tries, then held to 7.5s in all before the second purge.
    expect(log.sleeps).toEqual([1000, 1500, 5000]);
    expect(result.stderr).toContain("Waiting for the edge to serve deploy 1a2b3c4d...");
    expect(result.stderr).toContain("Done waiting for the edge to serve deploy 1a2b3c4d (7s 500ms)");
  });

  test("an edge that never serves it ends unconfirmed after 20s, and the deploy still succeeds", async () => {
    await build();
    const log = machineLog();
    const result = await runCli(["sites", "deploy", "dist", "--site", "42"], {
      routes: { ...reads, ...writes },
      storage: existing(),
      env: KEY,
      machine: { log },
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(JSON.parse(result.stdout).edge).toBe("unconfirmed");
    expect(log.sleeps.reduce((sum, each) => sum + each, 0)).toBe(20_000);
    expect(commands(result).filter((command) => command === "pullzones.purge")).toHaveLength(2);
  });

  test("--no-wait doesn't probe the edge or purge a second time", async () => {
    await build();
    const log = machineLog();
    const result = await runCli(["sites", "deploy", "dist", "--site", "42", "--no-wait"], {
      routes: { ...reads, ...writes },
      storage: existing(),
      env: KEY,
      machine: { edge: serving(), log },
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(JSON.parse(result.stdout).edge).toBe("not-checked");
    expect(log.probed).toEqual([]);
    expect(commands(result).filter((command) => command === "pullzones.purge")).toHaveLength(1);
  });

  test("a directory that isn't there fails before anything is sent", async () => {
    const result = await runCli(["sites", "deploy", "nope", "--site", "42"], { routes: {}, env: KEY });
    expect(result.exit).toBe(1);
    expect(result.requests).toEqual([]);
    expect(JSON.parse(result.stdout).error).toBe(
      "Nothing to deploy: nope is empty or doesn't exist (dotfiles and node_modules stay behind)",
    );
  });
});

describe("sites delete", () => {
  const linked = () =>
    writeFile(
      join(cwd, "bunny.jsonc"),
      '{\n  // mine\n  "version": "2026-12-15",\n  "name": "docs",\n  "sites": { "docs": { "id": 42 } },\n  "scripts": { "api": { "id": 12 } }\n}\n',
    );
  const deletes = { "pullzones.delete": { status: 204 }, "storage.zones.delete": { status: 204 } };

  test("deletes the pull zone, then the storage zone, and drops bunny.jsonc's link to it", async () => {
    await linked();
    const result = await runCli(["sites", "delete", "--force"], {
      routes: { ...reads, ...deletes },
      storage: existing(),
      env: KEY,
    });
    expect(result.exit, result.stdout + result.stderr).toBe(0);
    expect(commands(result).filter((command) => command.endsWith(".delete"))).toEqual([
      "pullzones.delete",
      "storage.zones.delete",
    ]);
    const config = await readFile(join(cwd, "bunny.jsonc"), "utf8");
    expect(config).not.toContain('"docs": { "id": 42 }');
    expect(config).toContain("// mine");
    expect(config).toContain('"api": { "id": 12 }');
  });

  test("asks first, and --dry-run says it would unlink without deleting anything", async () => {
    await linked();
    const unforced = await runCli(["sites", "delete"], { routes: reads, storage: existing(), env: KEY });
    expect(unforced.exit).toBe(1);
    const dry = await runCli(["sites", "delete", "--dry-run"], { routes: reads, storage: existing(), env: KEY });
    expect(dry.exit, dry.stdout).toBe(0);
    const plan = JSON.parse(dry.stdout);
    expect(plan.writes.map((write: { command: string }) => write.command)).toEqual([
      "pullzones.delete",
      "storage.zones.delete",
    ]);
    expect(plan.local).toContain("would unlink it from bunny.jsonc (sites.docs)");
    expect(await readFile(join(cwd, "bunny.jsonc"), "utf8")).toContain('"docs": { "id": 42 }');
  });
});
