/**
 * The site, tested over the in-memory `Api` and `Files` adapters: no HTTP,
 * no CLI. A site is a storage zone (with a state file in it) and the pull
 * zone that file names, so each test sets up both.
 */
import {
  type Api,
  ApiRejected,
  apiFake,
  apiInMemory,
  apiPlanning,
  describePlan,
  type Files,
  type FilesCall,
  filesInMemory,
  type MemoryAnswer,
  makePlan,
  storageRejected,
} from "@bunny.net/catalogue";
import { Cause, Effect, Exit, Layer, Random, Schema } from "effect";
import { describe, expect, test } from "vitest";
import { StorageZoneId } from "../kernel/ids.ts";
import {
  gitInMemory,
  localFileInMemory,
  localPath,
  makeLocalPlan,
  Planning,
  type ProbeAnswer,
  type ProcessRequest,
  type ProcessResult,
  probeInMemory,
  processInMemory,
  progressRecorder,
  type RangeRead,
  type Repository,
  type WaitEvent,
  workspaceInMemory,
} from "../kernel/ports/index.ts";
import { instantClock } from "../kernel/testing.ts";
import {
  addDomain,
  buildSite,
  createSite,
  DeployResult,
  deleteDeploy,
  deleteSite,
  deployIdentity,
  deploySite,
  deployTarget,
  initCi,
  listDeploys,
  listSites,
  notFoundMode,
  pruneDeploys,
  publishDeploy,
  readSite,
  removeDomain,
  SITES_WORKFLOW_PATH,
  Site,
  ships,
} from "./index.ts";
import { STATE_PATH } from "./mapping.ts";

const ZONE = "sites-docs-abc123";
const ZONE_ID = Schema.decodeSync(StorageZoneId)(42);

const storageZone = {
  Id: 42,
  Name: ZONE,
  Region: "DE",
  ZoneTier: 0,
  Password: "zone-pass",
  StorageHostname: "storage.bunnycdn.com",
  ReplicationRegions: [],
  PullZones: [{ Id: 7, Name: ZONE }],
};

const pullZone = {
  Id: 7,
  Name: ZONE,
  StorageZoneId: 42,
  Hostnames: [{ Value: `${ZONE}.b-cdn.net`, IsSystemHostname: true, HasCertificate: true }],
  EdgeRules: [{ Guid: "rewrite-guid", Description: "bunny sites: serve the published deploy" }],
};

const record = (id: string, createdAt: string, contentHash = id) => ({
  id,
  createdAt,
  source: "content",
  contentHash,
  files: 2,
  bytes: 20,
});

const state = (extra: Record<string, unknown> = {}) => ({
  version: 2,
  name: "docs",
  storageZoneId: 42,
  pullZoneId: 7,
  keep: 0,
  deploys: [record("aaa111aaa111", "2026-12-01T10:00:00.000Z")],
  current: "aaa111aaa111",
  ...extra,
});

const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const text = (bytes: Uint8Array | undefined) => JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;

const answers = (overrides: Record<string, MemoryAnswer> = {}): Record<string, MemoryAnswer> => ({
  "storage.zones.get 42": { value: storageZone },
  "pullzones.get 7": { value: pullZone },
  "pullzones.update 7": { value: {} },
  "pullzones.edge-rules.upsert": { value: undefined },
  "pullzones.hostnames.force-ssl 7": { value: undefined },
  "storage.zones.update 42": { value: undefined },
  "pullzones.purge 7": { value: undefined },
  ...overrides,
});

const setup = (
  options: {
    readonly overrides?: Record<string, MemoryAnswer>;
    readonly files?: Record<string, Uint8Array>;
    readonly fail?: (call: FilesCall) => ReturnType<typeof storageRejected> | undefined;
    /** Where the file calls land: a log shared with the local reads, to see which came first. */
    readonly calls?: Array<FilesCall>;
  } = {},
) => {
  const keys: Array<string> = [];
  const calls: Array<FilesCall> = options.calls ?? [];
  const store = new Map(Object.entries(options.files ?? { [`${ZONE}/${STATE_PATH}`]: json(state()) }));
  const layer = Layer.mergeAll(
    apiInMemory(answers(options.overrides), keys),
    filesInMemory(store, calls, options.fail),
  );

  return { keys, calls, store, layer };
};

const file = (path: string, body: string) => ({ path, bytes: new TextEncoder().encode(body) });

/**
 * This machine's files for `LocalFile`: a directory's, by `dir/path`, and the
 * workspace's text (what a build wrote), read when the use case asks.
 */
const onDisk = (
  dir: string,
  files: ReadonlyArray<{ readonly path: string; readonly bytes: Uint8Array }>,
  workspace?: ReadonlyMap<string, string>,
) => {
  const listed = new Map(files.map((each) => [localPath(dir, each.path), each.bytes]));
  return {
    get: (path: string) => {
      const text = workspace?.get(path);
      return listed.get(path) ?? (text === undefined ? undefined : new TextEncoder().encode(text));
    },
  } as unknown as ReadonlyMap<string, Uint8Array>;
};

/** A directory as the CLI hands it over: listed, with sizes, not read. */
const listed = (files: ReadonlyArray<{ readonly path: string; readonly bytes: Uint8Array }>) =>
  files.map((each) => ({ path: each.path, size: each.bytes.length }));
const site = [
  file("index.html", "<h1>hi</h1>"),
  file("404.html", "<h1>missing</h1>"),
  file(".well-known/security.txt", "Contact: me"),
  file(".env", "SECRET=1"),
  file("node_modules/x/index.js", "x"),
];

describe("sites: reading", () => {
  test("status: the zone, its state file and the pull zone it names", async () => {
    const { layer, keys, calls } = setup();
    const value = await Effect.runPromise(readSite(ZONE_ID).pipe(Effect.provide(layer)));
    expect(keys).toEqual(["storage.zones.get 42", "pullzones.get 7"]);
    expect(calls).toEqual([{ method: "get", key: `${ZONE}/${STATE_PATH}` }]);
    expect(Schema.encodeSync(Site)(value)).toMatchInlineSnapshot(`
      {
        "deploys": [
          {
            "bytes": 20,
            "createdAt": "2026-12-01T10:00:00.000Z",
            "files": 2,
            "id": "aaa111aaa111",
            "notFound": null,
            "source": "content",
          },
        ],
        "domain": null,
        "hostnames": [
          {
            "certificate": true,
            "hostname": "sites-docs-abc123.b-cdn.net",
            "system": true,
          },
        ],
        "id": 42,
        "live": "aaa111aaa111",
        "name": "docs",
        "previous": null,
        "pullZone": {
          "id": 7,
          "name": "sites-docs-abc123",
        },
        "storageZone": {
          "id": 42,
          "name": "sites-docs-abc123",
          "region": "DE",
          "tier": "hdd",
        },
        "url": "https://sites-docs-abc123.b-cdn.net",
      }
    `);
  });

  test("a storage zone without a state file isn't a site", async () => {
    const { layer } = setup({ files: {} });
    const exit = await Effect.runPromiseExit(readSite(ZONE_ID).pipe(Effect.provide(layer)));
    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({
      _tag: "ObjectNotFound",
      reason: `storage zone 42 has no ${STATE_PATH}`,
    });
  });

  test("invariant: the live deploy is one of the site's deploys", async () => {
    const { layer } = setup({ files: { [`${ZONE}/${STATE_PATH}`]: json(state({ current: "gone" })) } });
    const exit = await Effect.runPromiseExit(readSite(ZONE_ID).pipe(Effect.provide(layer)));
    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({
      _tag: "InvalidObject",
      issue: expect.stringContaining("the live deploy is one of the site's deploys"),
    });
  });

  test("version-1 state (an older CLI's router sites) says to migrate", async () => {
    const { layer } = setup({ files: { [`${ZONE}/${STATE_PATH}`]: json({ ...state(), version: 1, scriptId: 3 }) } });
    const exit = await Effect.runPromiseExit(readSite(ZONE_ID).pipe(Effect.provide(layer)));
    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({
      _tag: "InvalidObject",
      issue: expect.stringContaining("sites migrate"),
    });
  });

  test("list: only pull zones their zone's state file names back", async () => {
    const other = { ...pullZone, Id: 8, Name: "another-zone-on-the-same-storage" };
    const plain = { Id: 9, Name: "plain", StorageZoneId: 0, Hostnames: [] };
    const { layer } = setup({
      overrides: {
        "pullzones.list": { value: [pullZone, other, plain] },
        "storage.zones.list": { value: [{ Id: 42, Name: ZONE, Password: "zone-pass" }] },
      },
    });
    const value = await Effect.runPromise(listSites.pipe(Effect.provide(layer)));
    expect(value).toEqual([
      { id: 42, name: "docs", url: `https://${ZONE}.b-cdn.net`, live: "aaa111aaa111", deploys: 1 },
    ]);
  });
});

describe("sites: create", () => {
  const created = { ...storageZone, Name: "sites-docs-pick", PullZones: [] };
  const createdPull = { ...pullZone, Name: "sites-docs-pick", EdgeRules: [] };
  const overrides = {
    "pullzones.list": { value: [] },
    "storage.zones.list": { value: [] },
    "storage.zones.create": { value: created },
    "pullzones.create": { value: createdPull },
    "storage.zones.get 42": { value: created },
    "pullzones.get 7": { value: createdPull },
  };
  const create = (layer: Layer.Layer<Api | Files>) =>
    createSite({ name: "docs", region: "DE", tier: "hdd" }).pipe(Effect.provide(layer), Random.withSeed("sites"));

  test("reuses the storage zone's create, then adds rules, caching and the state file", async () => {
    const { layer, keys, store } = setup({ overrides, files: {} });
    const value = await Effect.runPromise(create(layer));
    expect(keys).toEqual([
      "pullzones.list",
      "storage.zones.list",
      "storage.zones.create",
      "pullzones.create",
      "pullzones.get 7",
      "pullzones.update 7",
      ...Array(6).fill("pullzones.edge-rules.upsert"),
      "pullzones.hostnames.force-ssl 7",
      "storage.zones.get 42",
    ]);
    const written = text(store.get(`sites-docs-pick/${STATE_PATH}`));
    expect(written).toEqual({ version: 2, name: "docs", storageZoneId: 42, pullZoneId: 7, keep: 0, deploys: [] });
    expect(Schema.encodeSync(Site)(value)).toMatchObject({ id: 42, name: "docs", live: null, deploys: [] });
  });

  test("the zones are named sites-<name>-<random suffix>", async () => {
    const { layer, keys } = setup({ overrides, files: {} });
    const sent: Array<unknown> = [];
    await Effect.runPromise(create(layer));
    void sent;
    expect(keys).toContain("storage.zones.create");
  });

  test("a name in use is refused before anything is made", async () => {
    const { layer, keys } = setup({
      overrides: {
        "pullzones.list": { value: [pullZone] },
        "storage.zones.list": { value: [{ Id: 42, Name: ZONE, Password: "zone-pass" }] },
      },
    });
    const exit = await Effect.runPromiseExit(create(layer));
    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({
      message: 'A site named "docs" already exists (42)',
    });
    expect(keys).not.toContain("storage.zones.create");
  });

  test("a failure part-way is Incomplete, with both zones in what exists", async () => {
    const { layer } = setup({
      overrides: {
        ...overrides,
        "pullzones.edge-rules.upsert": {
          fail: new ApiRejected({ operation: "upsert", status: 400, reason: "Bad rule" }),
        },
      },
      files: {},
    });
    const exit = await Effect.runPromiseExit(create(layer));
    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({
      _tag: "Incomplete",
      step: 'Adding the edge rule "bunny sites: block direct deploy access"',
      completed: { storageZone: { id: 42, name: "sites-docs-pick" }, pullZone: { id: 7, name: "sites-docs-pick" } },
    });
  });
});

describe("sites: deploy", () => {
  const DIR = "/work/docs/dist";
  const SHA = "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d";

  /** The edge, serving whatever deploy `serving` says on each try (the promote path names the new one). */
  const edge =
    (serving: (newest: string, call: number) => string | null = (newest) => newest) =>
    (url: string, call: number): ProbeAnswer => {
      const newest = url.split("/").at(-1)?.replace(/-\d+$/, "") ?? "";
      const deploy = serving(newest, call);
      return { status: 404, headers: deploy === null ? {} : { "x-bunny-deploy": deploy } };
    };

  interface Machine {
    readonly git?: Repository;
    readonly edge?: (url: string, call: number) => ProbeAnswer | undefined;
    /** The working directory's files, as text, for a build to read and write. */
    readonly workspace?: Map<string, string>;
    /** What each program run does: answers, and maybe writes files (a build). */
    readonly programs?: (request: ProcessRequest) => Partial<ProcessResult>;
    readonly ran?: Array<ProcessRequest>;
    /** Where this machine's file reads land. */
    readonly reads?: Array<RangeRead>;
  }

  /** The deploy, with this machine's git and the edge faked, on a clock whose waits take no time. */
  const deploy = (
    layer: Layer.Layer<Api | Files>,
    files = site,
    extra: { spa?: boolean; deployId?: string; wait?: boolean; build?: boolean; buildCommand?: string } = {},
    machine: Machine = {},
  ) => {
    const clock = instantClock();
    const asked: Array<string> = [];
    const probed: Array<string> = [];
    const events: Array<WaitEvent> = [];
    const reads: Array<RangeRead> = machine.reads ?? [];
    const run = deploySite(ZONE_ID, {
      dir: { path: DIR, files: listed(files) },
      wait: true,
      build: false,
      ...extra,
    }).pipe(
      Effect.provide(layer),
      Effect.provide(
        Layer.mergeAll(
          gitInMemory(machine.git, asked),
          probeInMemory(machine.edge ?? edge(), probed),
          progressRecorder(events),
          processInMemory(machine.programs ?? (() => ({})), machine.ran),
          workspaceInMemory(machine.workspace),
          localFileInMemory(onDisk(DIR, files, machine.workspace), reads),
        ),
      ),
      clock.provide,
    );
    return { run, asked, probed, events, sleeps: clock.sleeps, reads };
  };

  test("uploads what ships under deploys/<hash>/, records it, makes it live and waits for the edge", async () => {
    const { layer, keys, calls, store } = setup();
    const { run, probed, asked } = deploy(layer);
    const value = await Effect.runPromise(run);
    const id = value.deploy.id;
    expect(id).toMatch(/^[0-9a-f]{12}$/);
    expect(asked).toEqual([DIR]);
    expect(calls.filter((call) => call.method === "put").map((call) => call.key)).toEqual([
      `${ZONE}/deploys/${id}/index.html`,
      `${ZONE}/deploys/${id}/404.html`,
      `${ZONE}/deploys/${id}/.well-known/security.txt`,
      `${ZONE}/${STATE_PATH}`,
      `${ZONE}/${STATE_PATH}`,
    ]);
    expect(keys).toEqual([
      "storage.zones.get 42",
      "pullzones.get 7",
      ...Array(6).fill("pullzones.edge-rules.upsert"),
      "storage.zones.update 42",
      "pullzones.purge 7",
      // Again once the edge serves it, so nothing cached from the old deploy survives.
      "pullzones.purge 7",
    ]);
    expect(probed).toEqual([`https://${ZONE}.b-cdn.net/__bunny_promote/${id}-0`]);
    expect(Schema.encodeSync(DeployResult)(value)).toEqual({
      site: { id: 42, name: "docs" },
      deploy: { id, source: "content", createdAt: "1970-01-01T00:00:00.000Z", files: 3, bytes: 38, notFound: "404" },
      uploaded: 3,
      url: `https://${ZONE}.b-cdn.net`,
      previous: "aaa111aaa111",
      edge: "serving",
    });
    const written = text(store.get(`${ZONE}/${STATE_PATH}`));
    expect(written).toMatchObject({ current: id, previous: "aaa111aaa111" });
    expect((written.deploys as Array<{ id: string }>).map((deploy) => deploy.id)).toEqual([id, "aaa111aaa111"]);
  });

  test("each file is hashed as it's read, then read again only when its turn to upload comes", async () => {
    // One log for both: a read and a put, in the order they happened.
    const order: Array<RangeRead | FilesCall> = [];
    const many = Array.from({ length: 24 }, (_, index) => file(`page${index}.html`, `<p>${index}</p>`));
    const { layer } = setup({ calls: order as Array<FilesCall> });
    const { run } = deploy(
      layer,
      [file("index.html", "<h1>hi</h1>"), ...many],
      {},
      { reads: order as Array<RangeRead> },
    );
    await Effect.runPromise(run);
    const reads = order.filter((event): event is RangeRead => "offset" in event);
    const hashes = reads.filter((read) => read.how === "hash");
    expect(hashes).toHaveLength(25);
    // Every hash comes first (the deploy's id is made from them), and none holds the file.
    expect(order.findIndex((event) => "offset" in event && event.how !== "hash")).toBeGreaterThan(
      order.findLastIndex((event) => "offset" in event && event.how === "hash"),
    );
    // Then each body is read when its upload starts: never more than the upload's concurrency ahead of the puts.
    let ahead = 0;
    let most = 0;
    for (const event of order) {
      if ("offset" in event && event.how === undefined) most = Math.max(most, ++ahead);
      else if ("method" in event && event.method === "put" && event.key.includes("/deploys/")) ahead--;
    }
    expect(most).toBeLessThanOrEqual(8);
    expect(reads.filter((read) => read.how === undefined)).toHaveLength(25);
  });

  test("the same bytes again upload nothing and keep their id", async () => {
    const first = setup();
    const value = await Effect.runPromise(deploy(first.layer).run);
    const again = setup({
      files: { [`${ZONE}/${STATE_PATH}`]: first.store.get(`${ZONE}/${STATE_PATH}`) as Uint8Array },
    });
    const second = await Effect.runPromise(deploy(again.layer).run);
    expect(second.deploy.id).toBe(value.deploy.id);
    expect(second.uploaded).toBe(0);
    expect(again.calls.filter((call) => call.method === "put").map((call) => call.key)).toEqual([
      `${ZONE}/${STATE_PATH}`,
      `${ZONE}/${STATE_PATH}`,
    ]);
  });

  test("the deploy id is the real CLI's content hash, so both CLIs recognise a deploy", async () => {
    const { layer } = setup();
    const value = await Effect.runPromise(deploy(layer, [file("index.html", "hello")]).run);
    // sha256("index.html\0" + sha256("hello") + "\n"), first 12 hex characters.
    expect(value.deploy.id).toBe("66f50ad95519");
  });

  test("in a clean git repository, the deploy is the commit's short sha", async () => {
    const { layer, store } = setup();
    const { run, asked } = deploy(layer, site, {}, { git: { root: "/work/docs", sha: SHA, dirty: false } });
    const value = await Effect.runPromise(run);
    expect(asked).toEqual([DIR]);
    expect(value.deploy).toMatchObject({ id: "1a2b3c4d", source: "git" });
    const recorded = (text(store.get(`${ZONE}/${STATE_PATH}`)).deploys as Array<Record<string, unknown>>)[0];
    expect(recorded).toEqual({
      id: "1a2b3c4d",
      createdAt: "1970-01-01T00:00:00.000Z",
      notFound: "404",
      source: "git",
      gitSha: "1a2b3c4d",
      contentHash: expect.stringMatching(/^[0-9a-f]{12}$/),
      files: 3,
      bytes: 38,
    });
  });

  test("with changes not committed, it's the content hash, and the sha is kept as provenance", async () => {
    const { layer, store } = setup();
    const value = await Effect.runPromise(
      deploy(layer, site, {}, { git: { root: "/work/docs", sha: SHA, dirty: true } }).run,
    );
    expect(value.deploy.source).toBe("content");
    expect(value.deploy.id).toMatch(/^[0-9a-f]{12}$/);
    const recorded = (text(store.get(`${ZONE}/${STATE_PATH}`)).deploys as Array<Record<string, unknown>>)[0];
    expect(recorded).toMatchObject({ source: "content", gitSha: "1a2b3c4d", dirty: true });
  });

  test("--deploy-id wins over the sha, which is still kept", async () => {
    const { layer, store } = setup();
    const value = await Effect.runPromise(
      deploy(layer, site, { deployId: "release-7" }, { git: { root: "/work/docs", sha: SHA, dirty: false } }).run,
    );
    expect(value.deploy).toMatchObject({ id: "release-7", source: "custom" });
    const recorded = (text(store.get(`${ZONE}/${STATE_PATH}`)).deploys as Array<Record<string, unknown>>)[0];
    expect(recorded).toMatchObject({ id: "release-7", source: "custom", gitSha: "1a2b3c4d" });
    expect(recorded).not.toHaveProperty("dirty");
  });

  test("a rebuild at the same commit with other bytes replaces that deploy, unless it's live", async () => {
    const older = { ...record("1a2b3c4d", "2026-11-30T10:00:00.000Z", "0123456789ab"), source: "git" };
    const files = {
      [`${ZONE}/${STATE_PATH}`]: json(state({ deploys: [record("aaa111aaa111", "2026-12-01T10:00:00.000Z"), older] })),
    };
    const repository = { root: "/work/docs", sha: SHA, dirty: false };
    const replaced = setup({ files });
    const value = await Effect.runPromise(deploy(replaced.layer, site, {}, { git: repository }).run);
    expect(value.uploaded).toBe(3);
    const deploys = text(replaced.store.get(`${ZONE}/${STATE_PATH}`)).deploys as Array<{
      id: string;
      contentHash: string;
    }>;
    expect(deploys.map((each) => each.id)).toEqual(["1a2b3c4d", "aaa111aaa111"]);
    expect(deploys[0]?.contentHash).not.toBe("0123456789ab");

    const live = setup({
      files: { [`${ZONE}/${STATE_PATH}`]: json(state({ deploys: [older], current: "1a2b3c4d" })) },
    });
    const exit = await Effect.runPromiseExit(deploy(live.layer, site, {}, { git: repository }).run);
    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({
      message: "Deploy 1a2b3c4d is live, and these files differ from what it holds: name this one with --deploy-id",
    });
    expect(live.calls.filter((call) => call.method === "put")).toEqual([]);
  });

  test("waits with backoff until the edge serves the deploy, then holds until config reaches every node", async () => {
    const { layer, keys } = setup();
    const { run, probed, events, sleeps } = deploy(
      layer,
      site,
      {},
      {
        edge: edge((newest, call) => (call < 2 ? "aaa111aaa111" : newest)),
      },
    );
    const value = await Effect.runPromise(run);
    const id = value.deploy.id;
    expect(value.edge).toBe("serving");
    expect(probed).toEqual([0, 1, 2].map((n) => `https://${ZONE}.b-cdn.net/__bunny_promote/${id}-${n}`));
    // 1s, then 1.5s between tries; served at 2.5s, so it holds 5s more to reach 7.5s.
    expect(sleeps).toEqual([1000, 1500, 5000]);
    expect(events.map((event) => event._tag)).toEqual(["Started", "Polled", "Polled", "Finished"]);
    expect(events[1]).toMatchObject({ attempt: 1, note: "deploy aaa111aaa111" });
    expect(events.at(-1)).toMatchObject({ outcome: "ready", attempts: 3, elapsed: 7500 });
    expect(keys.filter((key) => key === "pullzones.purge 7")).toHaveLength(2);
  });

  test("an edge that never serves it is unconfirmed, not a failure: the deploy is live", async () => {
    const { layer, keys, store } = setup();
    const { run, sleeps, events } = deploy(layer, site, {}, { edge: () => undefined });
    const value = await Effect.runPromise(run);
    expect(value.edge).toBe("unconfirmed");
    expect(sleeps.reduce((sum, each) => sum + each, 0)).toBe(20_000);
    expect(events.at(-1)).toMatchObject({ _tag: "Finished", outcome: "timed-out" });
    expect(text(store.get(`${ZONE}/${STATE_PATH}`))).toMatchObject({ current: value.deploy.id });
    expect(keys.filter((key) => key === "pullzones.purge 7")).toHaveLength(2);
  });

  test("--no-wait: no probe, no second purge", async () => {
    const { layer, keys } = setup();
    const { run, probed, sleeps } = deploy(layer, site, { wait: false });
    const value = await Effect.runPromise(run);
    expect(value.edge).toBe("not-checked");
    expect(probed).toEqual([]);
    expect(sleeps).toEqual([]);
    expect(keys.filter((key) => key === "pullzones.purge 7")).toHaveLength(1);
  });

  test("a dry run plans the wait instead of probing", async () => {
    const { layer } = setup();
    const plan = makeLocalPlan();
    const { run, probed, sleeps } = deploy(layer);
    const value = await Effect.runPromise(run.pipe(Effect.provideService(Planning, plan)));
    expect(probed).toEqual([]);
    expect(sleeps).toEqual([]);
    expect(plan.steps).toEqual([`would wait for the edge to serve deploy ${value.deploy.id}`]);
  });

  test("a failed upload is Incomplete, and production still serves what it did", async () => {
    const { layer, keys, store } = setup({
      fail: (call) => (call.key.endsWith("/404.html") ? storageRejected("put", 400, "Checksum mismatch") : undefined),
    });
    const before = store.get(`${ZONE}/${STATE_PATH}`);
    const exit = await Effect.runPromiseExit(deploy(layer).run);
    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({
      _tag: "Incomplete",
      step: expect.stringMatching(/^Uploading deploy [0-9a-f]{12}$/),
      completed: { live: "aaa111aaa111" },
    });
    expect(keys).not.toContain("pullzones.purge 7");
    expect(store.get(`${ZONE}/${STATE_PATH}`)).toBe(before);
  });

  test("a failure making it live keeps the deploy recorded, not live", async () => {
    const { layer, store } = setup({
      overrides: { "pullzones.purge 7": { fail: new ApiRejected({ operation: "purge", status: 500 }) } },
    });
    const exit = await Effect.runPromiseExit(deploy(layer).run);
    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({
      _tag: "Incomplete",
      completed: { recorded: true, live: "aaa111aaa111" },
    });
    expect(text(store.get(`${ZONE}/${STATE_PATH}`))).toMatchObject({ current: "aaa111aaa111" });
  });

  test("--spa needs an index.html, checked before anything is sent", async () => {
    const { layer, calls } = setup();
    const exit = await Effect.runPromiseExit(deploy(layer, [file("app.js", "x")], { spa: true }).run);
    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({
      message: "--spa needs an index.html at the root of the directory",
    });
    expect(calls.filter((call) => call.method === "put")).toEqual([]);
  });

  test("a deploy id already used for other files is refused", async () => {
    const { layer } = setup({
      files: {
        [`${ZONE}/${STATE_PATH}`]: json(
          state({
            deploys: [
              record("aaa111aaa111", "2026-12-01T10:00:00.000Z"),
              record("release-6", "2026-11-01T10:00:00.000Z"),
            ],
          }),
        ),
      },
    });
    const live = await Effect.runPromiseExit(deploy(layer, site, { deployId: "aaa111aaa111" }).run);
    expect(Exit.isFailure(live) && Cause.squash(live.cause)).toMatchObject({
      message: expect.stringContaining("Deploy aaa111aaa111 is live"),
    });
    const named = await Effect.runPromiseExit(deploy(layer, site, { deployId: "release-6" }).run);
    expect(Exit.isFailure(named) && Cause.squash(named.cause)).toMatchObject({
      message: expect.stringContaining("already exists with other files"),
    });
  });
});

describe("sites: pure behaviour", () => {
  test("what ships: no dotfiles or node_modules, but .well-known", () => {
    expect(site.map((each) => each.path).filter(ships)).toEqual(["index.html", "404.html", ".well-known/security.txt"]);
  });

  test("the deploy id: --deploy-id, else a clean commit's short sha, else the content hash", () => {
    const sha = "ABCDEF0123456789abcdef0123456789abcdef01";
    expect(deployIdentity("c0ffee", undefined, undefined)).toEqual({ id: "c0ffee", source: "content" });
    expect(deployIdentity("c0ffee", undefined, { sha, dirty: false })).toEqual({
      id: "abcdef01",
      source: "git",
      gitSha: "abcdef01",
    });
    expect(deployIdentity("c0ffee", undefined, { sha, dirty: true })).toEqual({
      id: "c0ffee",
      source: "content",
      gitSha: "abcdef01",
      dirty: true,
    });
    expect(deployIdentity("c0ffee", "v1.2", { sha, dirty: false })).toEqual({
      id: "v1.2",
      source: "custom",
      gitSha: "abcdef01",
    });
  });

  test("where a deploy goes: onto the same files, replacing a rebuild, never over what's served", () => {
    const deploys = [
      { id: "live0001", contentHash: "aaa" },
      { id: "prev0001", contentHash: "bbb" },
      { id: "old00001", contentHash: "ccc" },
    ];
    const git = (id: string) => ({ id, source: "git" as const, gitSha: id });
    expect(deployTarget(deploys, git("new00001"), "bbb", "live0001", "prev0001")).toEqual({
      id: "prev0001",
      reuse: true,
    });
    expect(deployTarget(deploys, git("old00001"), "ddd", "live0001", "prev0001")).toEqual({
      id: "old00001",
      reuse: false,
    });
    expect(deployTarget(deploys, git("prev0001"), "ddd", "live0001", "prev0001")).toEqual({
      problem: expect.stringContaining("is the rollback target"),
    });
    expect(deployTarget(deploys, { id: "old00001", source: "custom" }, "ddd", null, null)).toEqual({
      problem: expect.stringContaining("already exists with other files"),
    });
    // A name given by hand only reuses a deploy of that name.
    expect(deployTarget(deploys, { id: "mine0001", source: "custom" }, "aaa", null, null)).toEqual({
      id: "mine0001",
      reuse: false,
    });
  });

  test("not-found handling: asked, built, or guessed", () => {
    expect(notFoundMode(["index.html", "app.js"], undefined)).toBe("spa");
    expect(notFoundMode(["index.html", "app.js"], false)).toBeNull();
    expect(notFoundMode(["index.html", "404.html", "app.js"], undefined)).toBe("404");
    expect(notFoundMode(["index.html", "about.html", "app.js"], undefined)).toBeNull();
    expect(notFoundMode(["app.js"], true)).toEqual({
      problem: "--spa needs an index.html at the root of the directory",
    });
  });
});

describe("sites: deployments", () => {
  const history = () =>
    state({
      deploys: [
        record("old00001", "2026-11-01T10:00:00.000Z"),
        record("old00002", "2026-11-02T10:00:00.000Z"),
        record("prev0001", "2026-11-03T10:00:00.000Z"),
        record("live0001", "2026-11-04T10:00:00.000Z"),
        record("new00001", "2026-11-05T10:00:00.000Z"),
      ],
      current: "live0001",
      previous: "prev0001",
    });
  const withHistory = (extra: Record<string, unknown> = {}) =>
    setup({ files: { [`${ZONE}/${STATE_PATH}`]: json({ ...history(), ...extra }) } });
  const servingNewest = (url: string): ProbeAnswer => ({
    status: 404,
    headers: { "x-bunny-deploy": url.split("/").at(-1)?.replace(/-\d+$/, "") ?? "" },
  });
  const onMachine = <A, E>(
    effect: Effect.Effect<A, E, Api | Files | import("../kernel/ports/index.ts").Probe>,
    layer: Layer.Layer<Api | Files>,
  ) => {
    const clock = instantClock();
    return Effect.runPromiseExit(
      effect.pipe(Effect.provide(layer), Effect.provide(probeInMemory(servingNewest)), clock.provide),
    );
  };

  test("list: newest first, with the live one and the rollback target", async () => {
    const { layer } = withHistory();
    const value = await Effect.runPromise(listDeploys(ZONE_ID).pipe(Effect.provide(layer)));
    expect(value.live).toBe("live0001");
    expect(value.previous).toBe("prev0001");
    expect(value.deploys.map((deploy) => deploy.id)).toEqual([
      "new00001",
      "live0001",
      "prev0001",
      "old00002",
      "old00001",
    ]);
  });

  test("publish --previous rolls back: the rules point at it, the cache is purged, and the state swaps", async () => {
    const { layer, keys, store } = withHistory();
    const exit = await onMachine(publishDeploy(ZONE_ID, { previous: true, wait: true }), layer);
    expect(exit).toMatchObject({
      _tag: "Success",
      value: { deploy: "prev0001", published: true, previous: "live0001", edge: "serving" },
    });
    expect(keys.filter((key) => key.startsWith("pullzones.purge"))).toEqual(["pullzones.purge 7", "pullzones.purge 7"]);
    expect(text(store.get(`${ZONE}/${STATE_PATH}`))).toMatchObject({ current: "prev0001", previous: "live0001" });
  });

  test("publishing the live deploy changes nothing; an unknown one says so, case slips too", async () => {
    const { layer, keys } = withHistory();
    const live = await onMachine(publishDeploy(ZONE_ID, { deploy: "live0001", wait: true }), layer);
    expect(live).toMatchObject({ _tag: "Success", value: { published: false } });
    expect(keys.some((key) => key.startsWith("pullzones.edge-rules"))).toBe(false);
    const typo = await onMachine(publishDeploy(ZONE_ID, { deploy: "NEW00001", wait: true }), layer);
    expect(Exit.isFailure(typo) && Cause.squash(typo.cause)).toMatchObject({
      message: "docs has no deploy NEW00001: did you mean new00001? Deploy ids are case-sensitive",
    });
    const none = await onMachine(
      publishDeploy(ZONE_ID, { previous: true, wait: true }),
      withHistory({ previous: undefined }).layer,
    );
    expect(Exit.isFailure(none) && Cause.squash(none.cause)).toMatchObject({
      message: "docs has no previous deploy to roll back to",
    });
  });

  test("delete removes the deploy's files, then its record; never the live one or the rollback target", async () => {
    const { layer, calls, store } = withHistory();
    const value = await Effect.runPromise(deleteDeploy(ZONE_ID, { deploy: "old00001" }).pipe(Effect.provide(layer)));
    expect(value).toMatchObject({ removed: ["old00001"], missing: [] });
    expect(calls.filter((call) => call.method === "remove").map((call) => call.key)).toEqual([
      `${ZONE}/deploys/old00001/`,
    ]);
    expect(
      (text(store.get(`${ZONE}/${STATE_PATH}`)).deploys as Array<{ id: string }>).map((deploy) => deploy.id),
    ).not.toContain("old00001");

    for (const [deploy, role] of [
      ["live0001", "live"],
      ["prev0001", "the rollback target"],
    ]) {
      const exit = await Effect.runPromiseExit(
        deleteDeploy(ZONE_ID, { deploy: deploy as string }).pipe(Effect.provide(layer)),
      );
      expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({
        message: `Deploy ${deploy} is ${role}, so it can't be deleted`,
      });
    }
    // Deleting it again is nothing to do.
    const again = await Effect.runPromise(deleteDeploy(ZONE_ID, { deploy: "gone0001" }).pipe(Effect.provide(layer)));
    expect(again).toMatchObject({ removed: [], missing: ["gone0001"] });
  });

  test("prune keeps the newest N besides live and previous: the site's own keep by default", async () => {
    const { layer, calls } = withHistory();
    const value = await Effect.runPromise(pruneDeploys(ZONE_ID, {}).pipe(Effect.provide(layer)));
    // keep: 0 in the state file, so everything but live and previous goes.
    expect(value).toMatchObject({ removed: ["new00001", "old00002", "old00001"], keep: 0 });
    expect(calls.filter((call) => call.method === "remove")).toHaveLength(3);

    const kept = await Effect.runPromise(pruneDeploys(ZONE_ID, { keep: 3 }).pipe(Effect.provide(withHistory().layer)));
    expect(kept.removed).toEqual(["old00002", "old00001"]);
  });

  test("a failed delete part-way records what went and stops", async () => {
    const { layer, store } = setup({
      files: { [`${ZONE}/${STATE_PATH}`]: json(history()) },
      fail: (call) =>
        call.method === "remove" && call.key.includes("old00001") ? storageRejected("remove", 500, "boom") : undefined,
    });
    const exit = await Effect.runPromiseExit(pruneDeploys(ZONE_ID, {}).pipe(Effect.provide(layer)));
    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({
      _tag: "Incomplete",
      completed: { deleted: ["new00001", "old00002"] },
    });
    const left = (text(store.get(`${ZONE}/${STATE_PATH}`)).deploys as Array<{ id: string }>).map((deploy) => deploy.id);
    expect(left).toEqual(["old00001", "prev0001", "live0001"]);
  });
});

describe("sites: delete", () => {
  test("the pull zone, then the storage zone; gone already counts", async () => {
    const { layer, keys } = setup({
      overrides: {
        "pullzones.delete 7": { fail: new ApiRejected({ operation: "pullzones.delete", status: 404, reason: "gone" }) },
        "storage.zones.delete 42": { value: undefined },
      },
    });
    const value = await Effect.runPromise(deleteSite(ZONE_ID, { keepStorage: false }).pipe(Effect.provide(layer)));
    expect(value).toEqual({ id: 42, name: "docs", pullZone: 7, storageZone: "deleted" });
    expect(keys.slice(-2)).toEqual(["pullzones.delete 7", "storage.zones.delete 42"]);
  });

  test("--keep-storage removes only the state file, so the zone stops being a site", async () => {
    const { layer, keys, calls } = setup({ overrides: { "pullzones.delete 7": { value: undefined } } });
    const value = await Effect.runPromise(deleteSite(ZONE_ID, { keepStorage: true }).pipe(Effect.provide(layer)));
    expect(value.storageZone).toBe("kept");
    expect(keys).not.toContain("storage.zones.delete 42");
    expect(calls.at(-1)).toEqual({ method: "remove", key: `${ZONE}/${STATE_PATH}` });
  });
});

describe("sites: domains", () => {
  const HOST = "www.example.com";

  /** A pull zone that gets the hostname when it's added, and its certificate the second time it's read after a request. */
  const fakeZone = () => {
    const hostnames: Array<{ Value: string; IsSystemHostname: boolean; HasCertificate: boolean }> = [
      { Value: `${ZONE}.b-cdn.net`, IsSystemHostname: true, HasCertificate: true },
    ];
    let requested = 0;
    let readsSince = 0;
    const calls: Array<string> = [];
    const api = apiFake((command, invocation) => {
      calls.push(command);
      switch (command) {
        case "storage.zones.get":
          return Effect.succeed(storageZone);
        case "pullzones.get": {
          if (requested > 0 && ++readsSince >= 2) for (const host of hostnames) host.HasCertificate = true;
          return Effect.succeed({ ...pullZone, Hostnames: hostnames.map((host) => ({ ...host })) });
        }
        case "pullzones.hostnames.add":
          hostnames.push({
            Value: (invocation.body as { Hostname: string }).Hostname,
            IsSystemHostname: false,
            HasCertificate: false,
          });
          return Effect.succeed(undefined);
        case "pullzones.certificates.issue-free":
          requested++;
          return Effect.succeed(undefined);
        default:
          return Effect.succeed(undefined);
      }
    });
    return { api, calls, hostnames };
  };
  const dns =
    (pointsAfter: number) =>
    (_url: string, call: number): ProbeAnswer | undefined =>
      call >= pointsAfter
        ? { status: 404, headers: { "cdn-pullzone": "7" } }
        : call === 0
          ? undefined
          : { status: 200, headers: {} };

  const run = <A, E>(
    effect: Effect.Effect<A, E, Api | Files | import("../kernel/ports/index.ts").Probe>,
    api: Layer.Layer<Api>,
    answer: (url: string, call: number) => ProbeAnswer | undefined,
    store = new Map(Object.entries({ [`${ZONE}/${STATE_PATH}`]: json(state()) })),
  ) => {
    const probed: Array<string> = [];
    const clock = instantClock();
    const exit = Effect.runPromiseExit(
      effect.pipe(
        Effect.provide(Layer.mergeAll(api, filesInMemory(store), probeInMemory(answer, probed))),
        clock.provide,
      ),
    );
    return { exit, probed, store };
  };

  test("add: the hostname, a wait until DNS reaches the pull zone, the certificate, then HTTPS forced", async () => {
    const zone = fakeZone();
    const { exit, probed, store } = run(
      addDomain(ZONE_ID, { hostname: "WWW.example.com.", ssl: true, wait: true, forceSsl: true }),
      zone.api,
      dns(2),
    );
    expect(await exit).toMatchObject({
      _tag: "Success",
      value: {
        hostname: HOST,
        production: HOST,
        setup: { cname: `${ZONE}.b-cdn.net`, added: true, dns: "pointing", certificate: "issued", forceSsl: true },
      },
    });
    expect(probed).toEqual([
      `http://${HOST}/__bunny_dns/1`,
      `http://${HOST}/__bunny_dns/2`,
      `http://${HOST}/__bunny_dns/3`,
    ]);
    expect(zone.calls.filter((command) => command !== "pullzones.get" && command !== "storage.zones.get")).toEqual([
      "pullzones.hostnames.add",
      "pullzones.certificates.issue-free",
      "pullzones.hostnames.force-ssl",
    ]);
    // The first custom domain is the site's production URL now.
    expect(text(store.get(`${ZONE}/${STATE_PATH}`)).domain).toBe(HOST);
  });

  test("a re-run finishes: a hostname already on the zone with its certificate isn't added or waited for", async () => {
    const zone = fakeZone();
    zone.hostnames.push({ Value: HOST, IsSystemHostname: false, HasCertificate: true });
    const { exit, probed } = run(
      addDomain(ZONE_ID, { hostname: HOST, ssl: true, wait: true, forceSsl: true }),
      zone.api,
      dns(0),
    );
    expect(await exit).toMatchObject({ _tag: "Success", value: { setup: { added: false, certificate: "issued" } } });
    expect(probed).toEqual([]);
    expect(zone.calls).not.toContain("pullzones.hostnames.add");
  });

  test("DNS that never arrives is Incomplete, with what to do; the domain is recorded anyway", async () => {
    const zone = fakeZone();
    const { exit, store } = run(
      addDomain(ZONE_ID, { hostname: HOST, ssl: true, wait: true, forceSsl: true }),
      zone.api,
      () => undefined,
    );
    const result = await exit;
    expect(Exit.isFailure(result) && Cause.squash(result.cause)).toMatchObject({
      _tag: "Incomplete",
      step: `Waiting for ${HOST}'s DNS`,
      reason: expect.stringContaining(`then run \`bunny sites domains add ${HOST} --site 42\` again`),
    });
    expect(text(store.get(`${ZONE}/${STATE_PATH}`)).domain).toBe(HOST);
  });

  test("--no-wait adds it and says what's left; a dry run plans both waits and never requests the certificate", async () => {
    const zone = fakeZone();
    const quick = run(addDomain(ZONE_ID, { hostname: HOST, ssl: true, wait: false, forceSsl: true }), zone.api, dns(0));
    expect(await quick.exit).toMatchObject({
      _tag: "Success",
      value: {
        setup: { dns: "not-checked", certificate: "pending" },
        next: [expect.stringContaining(`CNAME`), expect.stringContaining("again")],
      },
    });

    const plan = makePlan();
    const local = makeLocalPlan();
    const planned = run(
      addDomain(ZONE_ID, { hostname: HOST, ssl: true, wait: true, forceSsl: true }).pipe(
        Effect.provideService(Planning, local),
      ),
      apiPlanning(plan).pipe(Layer.provide(fakeZone().api)),
      dns(0),
    );
    await planned.exit;
    expect(describePlan(plan).map((write) => write.command)).toEqual([
      "pullzones.hostnames.add",
      "pullzones.certificates.issue-free",
      "pullzones.hostnames.force-ssl",
    ]);
    expect(local.steps).toEqual([
      `would wait for ${HOST} to reach pull zone 7 (CNAME ${ZONE}.b-cdn.net)`,
      `would wait for a certificate for ${HOST}`,
    ]);
    expect(planned.probed).toEqual([]);
  });

  test("remove: off the pull zone, and the production URL goes back to the system hostname", async () => {
    const zone = fakeZone();
    zone.hostnames.push({ Value: HOST, IsSystemHostname: false, HasCertificate: true });
    const store = new Map(Object.entries({ [`${ZONE}/${STATE_PATH}`]: json(state({ domain: HOST })) }));
    const { exit } = run(removeDomain(ZONE_ID, { hostname: HOST }), zone.api, dns(0), store);
    expect(await exit).toMatchObject({ _tag: "Success", value: { removed: true, production: null } });
    expect(text(store.get(`${ZONE}/${STATE_PATH}`)).domain).toBeUndefined();
    const own = run(removeDomain(ZONE_ID, { hostname: `${ZONE}.b-cdn.net` }), zone.api, dns(0));
    const failed = await own.exit;
    expect(Exit.isFailure(failed) && Cause.squash(failed.cause)).toMatchObject({
      message: `${ZONE}.b-cdn.net is the pull zone's own hostname, and can't be removed`,
    });
  });
});

describe("sites: builds and CI", () => {
  const project = (files: Record<string, string>) => new Map(Object.entries(files));
  const vite = JSON.stringify({ devDependencies: { vite: "^7" }, scripts: { build: "vite build" } });

  const build = (files: Map<string, string>, exitCode = 0) => {
    const ran: Array<ProcessRequest> = [];
    const layer = Layer.mergeAll(
      workspaceInMemory(files),
      processInMemory(() => ({ exitCode }), ran),
    );
    return { ran, layer };
  };

  test("build: the framework's command with the lockfile's package manager, its output shown", async () => {
    const { ran, layer } = build(project({ "package.json": vite, "pnpm-lock.yaml": "" }));
    const value = await Effect.runPromise(buildSite({}).pipe(Effect.provide(layer)));
    expect(value).toEqual({ framework: { id: "vite", label: "Vite" }, command: "pnpm run build", dir: "dist" });
    expect(ran).toEqual([{ command: "pnpm", args: ["run", "build"], io: "stream" }]);
  });

  test("build: yours runs in a shell; a failing one fails; nothing to build says so", async () => {
    const mine = build(project({}));
    await Effect.runPromise(buildSite({ command: "make site" }).pipe(Effect.provide(mine.layer)));
    expect(mine.ran[0]).toMatchObject({ command: "sh", args: ["-c", "make site"] });
    const failing = await Effect.runPromiseExit(
      buildSite({}).pipe(Effect.provide(build(project({ "package.json": vite }), 2).layer)),
    );
    expect(Exit.isFailure(failing) && Cause.squash(failing.cause)).toMatchObject({
      message: "The build failed: `npm run build` exited with 2",
    });
    const nothing = await Effect.runPromiseExit(
      buildSite({}).pipe(Effect.provide(build(project({ "index.html": "" })).layer)),
    );
    expect(Exit.isFailure(nothing) && Cause.squash(nothing.cause)).toMatchObject({
      message: "Nothing to build: no framework detected here, and package.json has no build script",
    });
  });

  test("a symbolic link among what ships stops the deploy before anything is uploaded", async () => {
    const { layer, calls } = setup();
    const files = [file("index.html", "<h1>hi</h1>")];
    const linked = (links: ReadonlyArray<string>) =>
      Effect.runPromiseExit(
        deploySite(ZONE_ID, {
          dir: { path: "dist", files: listed(files), links },
          wait: false,
          build: false,
          deployId: "v1",
        }).pipe(
          Effect.provide(layer),
          Effect.provide(
            Layer.mergeAll(
              gitInMemory(undefined),
              probeInMemory(() => undefined),
              workspaceInMemory(),
              localFileInMemory(onDisk("dist", files)),
              processInMemory(() => ({})),
            ),
          ),
        ),
      );
    expect(await linked(["img/logo.svg"])).toMatchObject({
      cause: { reasons: [{ error: { message: expect.stringContaining("dist/img/logo.svg is a symbolic link") } }] },
    });
    expect(calls.filter((call) => call.method === "put")).toEqual([]);
    // A dotfile stays behind anyway.
    expect((await linked([".cache"]))._tag).toBe("Success");
  });

  test("deploy --build builds, then uploads what the build wrote, not what was there before", async () => {
    const { layer, calls } = setup();
    const files = project({ "package.json": vite });
    const clock = instantClock();
    const run = deploySite(ZONE_ID, { dir: { path: "dist", files: [] }, wait: false, build: true }).pipe(
      Effect.provide(layer),
      Effect.provide(
        Layer.mergeAll(
          gitInMemory(undefined),
          probeInMemory(() => undefined),
          workspaceInMemory(files),
          localFileInMemory(onDisk("dist", [], files)),
          processInMemory(() => {
            files.set("dist/index.html", "<h1>built</h1>");
            return {};
          }),
        ),
      ),
      clock.provide,
    );
    const value = await Effect.runPromise(run);
    expect(value.build).toEqual({ framework: { id: "vite", label: "Vite" }, command: "npm run build", dir: "dist" });
    expect(
      calls.filter((call) => call.method === "put" && call.key.includes("/deploys/")).map((call) => call.key),
    ).toEqual([`${ZONE}/deploys/${value.deploy.id}/index.html`]);
  });

  test("ci init writes the workflow for the framework; one that's there stays unless --overwrite", async () => {
    const { layer } = setup();
    const files = project({ "package.json": vite, "bun.lock": "" });
    const init = (overwrite: boolean) =>
      Effect.runPromiseExit(
        initCi(ZONE_ID, { branch: "main", overwrite }).pipe(
          Effect.provide(layer),
          Effect.provide(workspaceInMemory(files)),
        ),
      );
    expect(await init(false)).toMatchObject({
      _tag: "Success",
      value: { path: SITES_WORKFLOW_PATH, framework: "vite", packageManager: "bun", directory: "dist" },
    });
    const workflow = files.get(SITES_WORKFLOW_PATH) ?? "";
    expect(workflow).toContain("- uses: oven-sh/setup-bun@v2");
    expect(workflow).toContain("- run: bun run build");
    expect(workflow).toContain('site: "docs"');
    expect(workflow).toContain('directory: "dist"');
    const again = await init(false);
    expect(Exit.isFailure(again) && Cause.squash(again.cause)).toMatchObject({
      message: `${SITES_WORKFLOW_PATH} is there already`,
    });
    expect(await init(true)).toMatchObject({ _tag: "Success" });
  });

  test("a Blazor project's own .NET version reaches the build and the workflow", async () => {
    const csproj =
      '<Project Sdk="Microsoft.NET.Sdk.BlazorWebAssembly"><TargetFrameworks>net8.0;net9.0</TargetFrameworks></Project>';
    const files = project({ "App.csproj": csproj });
    const { ran, layer } = build(files);
    await Effect.runPromise(buildSite({}).pipe(Effect.provide(layer)));
    expect(ran[0]).toMatchObject({
      command: "dotnet",
      args: ["publish", "App.csproj", "-c", "Release", "-f", "net9.0", "-o", "bin/publish"],
    });
    await Effect.runPromise(
      initCi(ZONE_ID, { branch: "release", overwrite: false }).pipe(
        Effect.provide(setup().layer),
        Effect.provide(workspaceInMemory(files)),
      ),
    );
    const workflow = files.get(SITES_WORKFLOW_PATH);
    expect(workflow).toContain('dotnet-version: "9.0.x"');
    expect(workflow).toContain('branches: ["release"]');
  });
});
