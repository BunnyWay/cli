/**
 * The deploy engine over the real `Api` port and fake clients: the
 * catalogue still builds every request, so these pin what is sent.
 */
import { BunnyCompute } from "@bunny.net/api-client-effect-v4-compute";
import { BunnyCore } from "@bunny.net/api-client-effect-v4-core";
import { BunnyDatabase } from "@bunny.net/api-client-effect-v4-database";
import { BunnyMagicContainers } from "@bunny.net/api-client-effect-v4-magic-containers";
import { accountInMemory, apiLive, filesInMemory, registryInMemory } from "@bunny.net/catalogue";
import { Effect, Exit, Layer } from "effect";
import { expect, test } from "vitest";
import { deployObjects } from "../index.ts";
import { apply, type Declaration, plan } from "./deploy/index.ts";
import { localUnavailable, probeInMemory, WebFailed, webInMemory } from "./ports/index.ts";
import { ref, template } from "./refs.ts";

type Handler = (input: { path?: Record<string, unknown>; body?: Record<string, unknown> }) => unknown;

/** A handler's answer that makes the call fail as the API would, with a 500. */
const REJECT = Symbol("reject");

/** A fake API: records every call and answers from `handlers`, by client method name. */
const fakeApi = (handlers: Record<string, Handler>) => {
  const calls: Array<{ method: string; input: Parameters<Handler>[0] }> = [];
  const client = new Proxy(
    {},
    {
      get: (_, method: string) => (input: Parameters<Handler>[0]) => {
        calls.push({ method, input });
        const handler = handlers[method];
        if (!handler) return Effect.die(new Error(`unexpected call ${method}`));
        const value = handler(input);
        if (value === REJECT) {
          return Effect.fail({ _tag: "BunnyUnexpectedStatusError", operation: method, status: 500, body: undefined });
        }

        return Effect.succeed({ status: 200, value });
      },
    },
  );

  return {
    calls,
    methods: () => calls.map((call) => call.method),
    // The real port over fake clients: the catalogue still builds every request.
    // Deploy never touches files or this machine; the ports are there because every action may.
    layer: Layer.mergeAll(
      accountInMemory(),
      localUnavailable("deploy's tests"),
      probeInMemory(() => undefined),
      webInMemory((request) => new WebFailed({ url: request.url, reason: "deploy never reaches the web" })),
      apiLive.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(BunnyCore, client as BunnyCore["Service"]),
            Layer.succeed(BunnyCompute, client as BunnyCompute["Service"]),
            Layer.succeed(BunnyDatabase, client as BunnyDatabase["Service"]),
            Layer.succeed(BunnyMagicContainers, client as BunnyMagicContainers["Service"]),
          ),
        ),
      ),
      filesInMemory(new Map()),
      registryInMemory({}),
    ),
  };
};

const declare = (id: string, values: Record<string, unknown>, objectId?: string | number): Declaration => {
  const [section = "", key = ""] = id.split(".");
  const object = deployObjects.get(section);
  if (!object) throw new Error(`no section ${section}`);

  return { id, section, key, object, values, ...(objectId !== undefined ? { objectId } : {}), name: `shop-${key}` };
};

const code = (text: string) => [{ path: "script.js", bytes: new TextEncoder().encode(text) }];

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
  Hostnames: [{ Value: "shop-cdn.b-cdn.net", IsSystemHostname: true }],
};
const script = {
  Id: 9,
  Name: "shop-api",
  ScriptType: 1,
  DefaultHostname: "shop-api.bunny.run",
  EdgeScriptVariables: [],
};
const db = {
  Id: "db_1",
  Name: "shop-main",
  Url: "libsql://shop-main",
  PrimaryRegions: ["DE"],
  ReplicasRegions: [],
  StorageRegion: "eu",
  BlockReads: false,
  BlockWrites: false,
  SizeMaxBytes: 1000,
  CurrentSizeBytes: 10,
};

const project = [
  // Declared out of order on purpose: the engine puts storage before the pull zone that serves it.
  declare("pullzones.cdn", { "origin.storage": "assets" }),
  declare("scripts.api", {
    entry: code("export default {}"),
    vars: { ASSETS_URL: ref("pullzones.cdn", "url"), DB: template(["url=", ref("databases.main", "url")]) },
    secrets: { DATABASE_TOKEN: ref("databases.main", "token") },
  }),
  declare("storage.assets", { region: "DE", tier: "hdd" }),
  declare("databases.main", { "regions.primary": ["DE"], storageRegion: "eu" }),
];

test("creates a project in dependency order, minting the token and sending forward refs last", async () => {
  const api = fakeApi({
    storageZonePublicAdd: () => zone,
    pullZonePublicAdd: () => pullZone,
    createEdgeScriptEndpointAddScript: () => script,
    upsertEdgeScriptVariableEndpointUpsertEdgeScriptVariable: () => ({}),
    upsertEdgeScriptSecretEndpointUpsertEdgeScriptSecret: () => ({}),
    publishEdgeScriptReleaseEndpointPublish: () => ({}),
    createDatabaseV3: () => ({ DbId: "db_1" }),
    getDatabaseV3: () => ({ Db: db }),
    generateDatabaseTokenV3: () => ({ Token: "tok" }),
    // An update reads the script back, so the late entries do too.
    getEdgeScriptByIdEndpointGetEdgeScriptById: () => script,
    getEdgeScriptCodeEndpointGetCode: () => ({ Code: "export default {}" }),
    listEdgeScriptSecretsEndpointListEdgeScriptSecrets: () => ({ Secrets: [] }),
  });
  const created: string[] = [];
  const program = Effect.gen(function* () {
    const planned = yield* plan(project);
    expect(planned.steps.map((step) => [step.id, step.action])).toEqual([
      ["storage.assets", "create"],
      ["pullzones.cdn", "create"],
      ["scripts.api", "create"],
      ["databases.main", "create"],
    ]);
    // Planning reads nothing and writes nothing for objects that don't exist yet.
    expect(api.calls).toEqual([]);

    return yield* apply(planned, {
      onApplied: ({ step, outputs }) => Effect.sync(() => created.push(`${step.id}=${outputs.id}`)),
    });
  });
  const applied = await Effect.runPromise(program.pipe(Effect.provide(api.layer)));

  expect(created).toEqual(["storage.assets=42", "pullzones.cdn=7", "scripts.api=9", "databases.main=db_1"]);
  expect(applied.find((entry) => entry.step.id === "pullzones.cdn")?.outputs.url).toBe("https://shop-cdn.b-cdn.net");

  const body = (method: string) => api.calls.filter((call) => call.method === method).map((call) => call.input.body);
  expect(body("storageZonePublicAdd")).toEqual([{ Name: "shop-assets", Region: "DE", ZoneTier: 0 }]);
  expect(body("pullZonePublicAdd")).toEqual([{ Name: "shop-cdn", OriginType: 2, StorageZoneId: 42 }]);
  // The code rides along in the create body, and a release is published for it.
  expect(body("createEdgeScriptEndpointAddScript")[0]).toMatchObject({ Name: "shop-api", Code: "export default {}" });
  expect(api.methods()).toContain("publishEdgeScriptReleaseEndpointPublish");
  // The database comes after the script, so its url and token are sent at the end.
  expect(body("upsertEdgeScriptVariableEndpointUpsertEdgeScriptVariable")).toEqual([
    { Name: "ASSETS_URL", DefaultValue: "https://shop-cdn.b-cdn.net", Required: false },
    { Name: "DB", DefaultValue: "url=libsql://shop-main", Required: false },
  ]);
  expect(body("upsertEdgeScriptSecretEndpointUpsertEdgeScriptSecret")).toEqual([
    { Name: "DATABASE_TOKEN", Secret: "tok" },
  ]);
  expect(api.methods().indexOf("generateDatabaseTokenV3")).toBeGreaterThan(api.methods().indexOf("createDatabaseV3"));
});

test("an existing object with nothing to change plans no writes", async () => {
  const api = fakeApi({ storageZonePublicIndex: () => zone });
  const planned = await Effect.runPromise(
    plan([declare("storage.assets", { region: "DE", tier: "hdd", replicas: ["NY"] }, 42)]).pipe(
      Effect.provide(api.layer),
    ),
  );
  expect(planned.steps.map((step) => step.action)).toEqual(["unchanged"]);
  expect(api.methods().every((method) => method === "storageZonePublicIndex")).toBe(true);
});

test("a script's assets are synced on every deploy, their binding sent with them and never compared", async () => {
  const api = fakeApi({
    getEdgeScriptByIdEndpointGetEdgeScriptById: () => script,
    getEdgeScriptCodeEndpointGetCode: () => ({ Code: "export default {}" }),
    listEdgeScriptSecretsEndpointListEdgeScriptSecrets: () => ({ Secrets: [] }),
  });
  const planned = await Effect.runPromise(
    plan([
      declare(
        "scripts.api",
        {
          entry: code("export default {}"),
          "assets.directory": { path: "public", files: [{ path: "index.html", size: 3 }] },
          "assets.binding": "my-assets",
        },
        9,
      ),
    ]).pipe(Effect.provide(api.layer)),
  );
  // The code is unchanged; only the sync can tell what the directory changes.
  expect(planned.steps.map(({ action, changes }) => [action, changes])).toEqual([
    ["update", ["assets.directory (sync)"]],
  ]);
  expect(planned.entries[0]?.sends.map((send) => [send.kind, send.field.key])).toEqual([
    ["value", "assets.directory"],
    ["value", "assets.binding"],
  ]);
});

test("plan stops on changes the API can't make, before anything is written", async () => {
  const api = fakeApi({ storageZonePublicIndex: () => zone });
  const attempt = (values: Record<string, unknown>) =>
    Effect.runPromiseExit(plan([declare("storage.assets", values, 42)]).pipe(Effect.provide(api.layer)));
  const message = (exit: Exit.Exit<unknown, unknown>) => JSON.stringify(exit);

  expect(message(await attempt({ region: "NY" }))).toContain("region is DE and can't change");
  expect(message(await attempt({ tier: "ssd" }))).toContain("tier is hdd and can't change");
  expect(message(await attempt({ replicas: [] }))).toContain("can only grow");
  expect(api.methods().every((method) => method === "storageZonePublicIndex")).toBe(true);
});

test("a new object is checked against its create action's input before anything is written", async () => {
  const api = fakeApi({});
  const exit = await Effect.runPromiseExit(
    plan([declare("storage.assets", { region: "NY", tier: "ssd" })]).pipe(Effect.provide(api.layer)),
  );
  // The rule is the storage zone's own invariant, from the IR.
  expect(JSON.stringify(exit)).toContain("The ssd tier only exists in DE");
  expect(api.calls).toEqual([]);
});

test("refs must name a declared object and an output it has", async () => {
  const api = fakeApi({});
  const attempt = (value: unknown) =>
    Effect.runPromiseExit(plan([declare("scripts.api", { vars: { X: value } })]).pipe(Effect.provide(api.layer)));

  expect(JSON.stringify(await attempt(ref("storage.nope", "id")))).toContain("isn't declared");
  expect(
    JSON.stringify(
      await Effect.runPromiseExit(
        plan([
          declare("storage.assets", { region: "DE" }),
          declare("scripts.api", { vars: { X: ref("storage.assets", "colour") } }),
        ]).pipe(Effect.provide(api.layer)),
      ),
    ),
  ).toContain('has no \\"colour\\"');
});

test("objects that need each other first are refused", async () => {
  const api = fakeApi({});
  const exit = await Effect.runPromiseExit(
    plan([
      // The pull zone serves the storage zone, whose region names the pull zone: neither can go first.
      declare("pullzones.cdn", { "origin.storage": "assets" }),
      declare("storage.assets", { region: ref("pullzones.cdn", "name") }),
    ]).pipe(Effect.provide(api.layer)),
  );
  expect(JSON.stringify(exit)).toContain("depends on itself: pullzones.cdn → storage.assets → pullzones.cdn");
  // A variable can wait for a later object, so it never makes a cycle.
  const late = await Effect.runPromiseExit(
    plan([
      declare("scripts.a", { vars: { B: ref("pullzones.cdn", "url") } }),
      declare("pullzones.cdn", { "origin.script": "a" }),
    ]).pipe(Effect.provide(api.layer)),
  );
  expect(Exit.isSuccess(late)).toBe(true);
});

test("an object made before a later part of its create fails is still reported, so its id isn't lost", async () => {
  const api = fakeApi({ pullZonePublicAdd: () => pullZone, pullZonePublicAddHostname: () => REJECT });
  const created: string[] = [];
  const exit = await Effect.runPromiseExit(
    Effect.gen(function* () {
      // Adding the domain fails after the create.
      const planned = yield* plan([
        declare("pullzones.cdn", { "origin.url": "https://example.com", domains: ["cdn.example.com"] }),
      ]);

      return yield* apply(planned, {
        onCreated: ({ step, outputs }) => Effect.sync(() => created.push(`${step.id}=${outputs.id}`)),
      });
    }).pipe(Effect.provide(api.layer)),
  );
  expect(Exit.isFailure(exit)).toBe(true);
  expect(created).toEqual(["pullzones.cdn=7"]);
});
