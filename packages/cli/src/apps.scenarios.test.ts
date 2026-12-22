/**
 * `bunny apps`, end to end against the fake API: generated Magic Containers
 * commands (a fourth generated client, at api.bunny.net/mc) and the `apps`
 * and `apps env` business objects, with their app linked through bunny.jsonc.
 */
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { machineLog, runCli, type SentRequest } from "./testing/harness.ts";

const KEY = { BUNNYNET_API_KEY: "test-key" };

/** A container template as the API sends it: every field the spec requires. */
const template = (name: string, variables: Record<string, string>) => ({
  id: `c_${name}`,
  name,
  packageId: "pkg",
  image: `ghcr.io/acme/${name}:v1`,
  imageName: name,
  imageNamespace: "acme",
  imageTag: "v1",
  imageRegistryId: "1",
  imageDigest: "",
  imagePullPolicy: "always",
  entryPoint: {},
  probes: {},
  environmentVariables: Object.entries(variables).map(([key, value]) => ({ name: key, value })),
  endpoints: [],
  volumeMounts: [],
});

const app = (variables: Record<string, string> = { PORT: "3000", SECRET: "s3cret" }) => ({
  id: "app_1",
  name: "shop",
  status: "active",
  runtimeType: "shared",
  rollingUpdateFailurePolicy: "rollback",
  displayEndpoint: { id: "e_1", address: "shop.b-cdn.net", type: "cdn" },
  regionSettings: { allowedRegionIds: ["DE", "UK"], requiredRegionIds: ["DE"] },
  autoScaling: { min: 1, max: 2 },
  containerTemplates: [template("api", variables)],
  containerInstances: [],
  volumes: [],
});

const overview = { activeInstances: { indicator: 1 }, desiredInstances: 1, monthlyCost: 4.2, regions: [] };

/** `PUT …/env` answers with the container as changed. */
const setEnv = (request: SentRequest) => ({
  body: template("api", request.body as Record<string, string>),
});

const routes = {
  // App ids have no shape of their own, so one given is checked against the list (an id wins over a name).
  "apps.list": { body: { items: [{ id: "app_1", name: "shop", status: "active", description: "" }], cursor: null } },
  "apps.get": { body: app() },
  "apps.overview": { body: overview },
  "apps.containers.set-env": setEnv,
};

const commands = (requests: ReadonlyArray<SentRequest>) => requests.map((request) => request.command);

let previous: string;
beforeEach(async () => {
  previous = process.cwd();
  process.chdir(await mkdtemp(join(tmpdir(), "bunny-apps-")));
});
afterEach(() => {
  process.chdir(previous);
});

describe("generated Magic Containers commands", () => {
  test("apps list reaches /mc through its client and shows the view's fields", async () => {
    const result = await runCli(["apps", "list", "--output", "json"], {
      env: KEY,
      routes: {
        "apps.list": {
          body: {
            items: [
              { id: "app_1", name: "shop", status: "active", description: "", displayEndpoint: app().displayEndpoint },
            ],
            meta: { totalItems: 1 },
          },
        },
      },
    });
    expect(result.exit).toBe(0);
    expect(result.requests).toEqual([{ command: "apps.list", method: "GET", path: "/mc/apps" }]);
    expect(JSON.parse(result.stdout)).toMatchObject({
      items: [{ id: "app_1", name: "shop", status: "active", displayEndpoint: { address: "shop.b-cdn.net" } }],
    });
  });

  test("apps undeploy is destructive though it isn't a DELETE: no terminal, no --force, nothing sent", async () => {
    const result = await runCli(["apps", "undeploy", "app_1"], { env: KEY });
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout).hint).toMatch(/--force/);
    expect(result.requests).toEqual([]);
  });
});

describe("apps show", () => {
  test("joins the app and its overview, by the id given", async () => {
    const result = await runCli(["apps", "show", "app_1", "--output", "json"], { env: KEY, routes });
    expect(result.exit).toBe(0);
    expect(commands(result.requests).sort()).toEqual(["apps.get", "apps.list", "apps.overview"]);
    expect(JSON.parse(result.stdout)).toMatchObject({
      id: "app_1",
      address: "shop.b-cdn.net",
      instances: { active: 1, desired: 1 },
      monthlyCost: 4.2,
      regions: [
        { id: "DE", required: true },
        { id: "UK", required: false },
      ],
      containers: [{ name: "api", variables: ["PORT", "SECRET"] }],
    });
  });

  test("by name: the app is found in the list", async () => {
    const result = await runCli(["apps", "show", "shop", "--output", "json"], { env: KEY, routes });
    expect(result.exit, result.stdout).toBe(0);
    expect(result.requests[0]).toMatchObject({ command: "apps.list", path: "/mc/apps" });
    expect(result.requests.find((request) => request.command === "apps.get")?.path).toBe("/mc/apps/app_1");
  });

  test("without an id, it's the app bunny.jsonc links in apps, with no lookup", async () => {
    await writeFile(
      "bunny.jsonc",
      JSON.stringify({ version: "2026-12-15", name: "shop", apps: { shop: { id: "app_1" } } }),
    );
    const result = await runCli(["apps", "show", "--output", "json"], { env: KEY, routes });
    expect(result.exit).toBe(0);
    expect(result.requests[0]?.path).toBe("/mc/apps/app_1");
    expect(commands(result.requests)).not.toContain("apps.list");
  });

  test("without an id or a link, and nobody to ask, it says how to name one", async () => {
    const result = await runCli(["apps", "show"], { env: KEY, routes });
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout).error).toMatch(
      /Which app\? Pass its id or name, or link one in bunny\.jsonc \(apps\)/,
    );
    expect(result.requests).toEqual([]);
  });
});

describe("apps env", () => {
  test("set sends the container's whole list back with one variable changed", async () => {
    const result = await runCli(["apps", "env", "set", "PORT", "8080", "--app", "app_1", "--output", "json"], {
      env: KEY,
      routes,
    });
    expect(result.exit).toBe(0);
    const put = result.requests.find((request) => request.command === "apps.containers.set-env");
    expect(put).toEqual({
      command: "apps.containers.set-env",
      method: "PUT",
      path: "/mc/apps/app_1/containers/c_api/env",
      body: { PORT: "8080", SECRET: "s3cret" },
    });
    expect(JSON.parse(result.stdout)).toMatchObject({ names: ["PORT", "SECRET"], variables: { PORT: "8080" } });
  });

  test("--dry-run reads the app, sends nothing, and withholds the variables it would send", async () => {
    const result = await runCli(["apps", "env", "set", "PORT", "8080", "--app", "app_1", "--dry-run"], {
      env: KEY,
      routes,
    });
    expect(result.exit).toBe(0);
    expect(commands(result.requests)).toEqual(["apps.list", "apps.get"]);
    expect(JSON.parse(result.stdout).writes).toMatchObject([
      { method: "PUT", url: "https://api.bunny.net/mc/apps/app_1/containers/c_api/env" },
    ]);
    expect(result.stdout).not.toMatch(/s3cret/);
  });

  test("--verbose traces the requests without the variables, sent or answered", async () => {
    const result = await runCli(["apps", "env", "set", "PORT", "8080", "--app", "app_1", "--verbose"], {
      env: KEY,
      routes,
    });
    expect(result.exit).toBe(0);
    expect(result.stderr).toMatch(
      /→ PUT https:\/\/api\.bunny\.net\/mc\/apps\/app_1\/containers\/c_api\/env\n {2}<withheld>/,
    );
    expect(result.stderr).not.toMatch(/s3cret/);
  });

  test("remove is destructive: with nobody to ask it needs --force, and sends nothing without it", async () => {
    const refused = await runCli(["apps", "env", "remove", "SECRET", "--app", "app_1"], { env: KEY, routes });
    expect(refused.exit).toBe(1);
    expect(JSON.parse(refused.stdout).hint).toMatch(/--force/);
    expect(commands(refused.requests)).not.toContain("apps.containers.set-env");

    const forced = await runCli(["apps", "env", "remove", "SECRET", "--app", "app_1", "--force"], {
      env: KEY,
      routes,
    });
    expect(forced.exit).toBe(0);
    expect(forced.requests.at(-1)?.body).toEqual({ PORT: "3000" });
  });

  test("pull merges the linked app's variables into .env, readable by you only, and prints names only", async () => {
    await writeFile(
      "bunny.jsonc",
      JSON.stringify({ version: "2026-12-15", name: "shop", apps: { shop: { id: "app_1" } } }),
    );
    await writeFile(".env", "# mine\nPORT=1\n", { mode: 0o644 });
    const result = await runCli(["apps", "env", "pull", "--output", "json"], { env: KEY, routes });
    expect(result.exit, result.stdout).toBe(0);
    expect(await readFile(".env", "utf8")).toBe("# mine\nPORT=3000\nSECRET=s3cret\n");
    expect((await stat(".env")).mode & 0o777).toBe(0o600);
    expect(JSON.parse(result.stdout)).toEqual({
      app: { id: "app_1", name: "shop" },
      container: { id: "c_api", name: "api" },
      file: ".env",
      added: ["SECRET"],
      changed: ["PORT"],
    });
    expect(result.stdout).not.toMatch(/s3cret/);
  });

  test("push sends the merged list once, per --container; --dry-run withholds it; values are never printed", async () => {
    await writeFile(".env.production", "PORT=8080\nNEW_TOKEN=t0ken\n");
    const result = await runCli(
      ["apps", "env", "push", "app_1", "--file", ".env.production", "--container", "api", "--output", "json"],
      { env: KEY, routes },
    );
    expect(result.exit, result.stdout).toBe(0);
    expect(result.requests.at(-1)).toMatchObject({
      command: "apps.containers.set-env",
      body: { PORT: "8080", SECRET: "s3cret", NEW_TOKEN: "t0ken" },
    });
    expect(JSON.parse(result.stdout)).toMatchObject({ added: ["NEW_TOKEN"], changed: ["PORT"], unchanged: false });
    expect(result.stdout).not.toMatch(/t0ken|s3cret/);

    const dry = await runCli(["apps", "env", "push", "app_1", "--file", ".env.production", "--dry-run"], {
      env: KEY,
      routes,
    });
    expect(dry.exit, dry.stdout).toBe(0);
    expect(commands(dry.requests)).toEqual(["apps.list", "apps.get"]);
    expect(dry.stdout).not.toMatch(/t0ken|s3cret/);
  });

  test("a name with = in it is refused before anything is sent", async () => {
    const result = await runCli(["apps", "env", "set", "A=B", "1", "--app", "app_1"], { env: KEY, routes });
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout).error).toMatch(/can't be empty, or hold = or spaces/);
    expect(result.requests).toEqual([]);
  });
});

describe("apps deploy", () => {
  const registries = {
    "apps.registries.list": {
      body: {
        items: [{ id: 1, displayName: "GitHub", hostName: "ghcr.io", userName: "acme", isPlatformManaged: false }],
      },
    },
  };
  const deployRoutes = (running: string) => ({
    ...routes,
    ...registries,
    "apps.containers.update": (request: SentRequest) => ({
      body: { ...template("api", {}), image: (request.body as { image: string }).image },
    }),
    "apps.rollout": { body: {} },
    "apps.overview": {
      body: {
        ...overview,
        status: "active",
        regions: [
          { region: "DE", pods: [{ name: "p1", containers: [{ name: "api", status: "ready", image: running }] }] },
        ],
      },
    },
  });
  const writes = (requests: ReadonlyArray<SentRequest>) => requests.filter((request) => request.method !== "GET");

  test("--dry-run reads the app and its registry, and lists the docker commands, requests and wait", async () => {
    const result = await runCli(["apps", "deploy", "--app", "app_1", "--tag", "v2", "--dry-run"], {
      env: KEY,
      routes: deployRoutes("ghcr.io/acme/shop-api:v2"),
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(writes(result.requests)).toEqual([]);
    const plan = JSON.parse(result.stdout);
    expect(plan.writes.map((write: { method: string; url: string }) => `${write.method} ${write.url}`)).toEqual([
      "PATCH https://api.bunny.net/mc/apps/app_1/containers/c_api",
      "POST https://api.bunny.net/mc/apps/app_1/deploy",
    ]);
    expect(plan.local).toEqual([
      "would run `docker build --platform linux/amd64 -f Dockerfile -t ghcr.io/acme/shop-api:v2 .`",
      "would run `docker push ghcr.io/acme/shop-api:v2`",
      "would wait for shop to run ghcr.io/acme/shop-api:v2",
    ]);
  });

  test("apps init --deploy --dry-run plans the build and the app it would make, and sends nothing", async () => {
    await writeFile(
      "bunny.jsonc",
      JSON.stringify({
        apps: {
          shop: { regions: ["DE"], containers: { api: { dockerfile: "Dockerfile", registry: "1", port: 8080 } } },
        },
      }),
    );
    const result = await runCli(["apps", "init", "--name", "shop", "--deploy", "--dry-run"], {
      env: KEY,
      routes: deployRoutes("ghcr.io/acme/shop-api:v2"),
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(writes(result.requests)).toEqual([]);
    const plan = JSON.parse(result.stdout);
    expect(plan.writes.map((write: { method: string; url: string }) => `${write.method} ${write.url}`)).toEqual([
      "POST https://api.bunny.net/mc/apps",
    ]);
    expect(plan.local.join("\n")).toMatch(/would run `docker build .* -t ghcr\.io\/acme\/shop-api:\S+ \.`/);
    expect(plan.local.join("\n")).toMatch(/would run `docker push ghcr\.io\/acme\/shop-api:/);
    expect(await readFile("bunny.jsonc", "utf8")).not.toMatch(/"id"/);
  });

  test("builds, pushes, rolls out and waits until every instance runs the new image", async () => {
    const log = machineLog();
    const result = await runCli(["apps", "deploy", "--app", "app_1", "--tag", "v2", "--output", "json"], {
      env: KEY,
      routes: deployRoutes("ghcr.io/acme/shop-api:v2"),
      machine: { programs: () => ({ exitCode: 0 }), log },
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(log.ran.map((request) => [request.command, ...request.args].join(" "))).toEqual([
      "docker build --platform linux/amd64 -f Dockerfile -t ghcr.io/acme/shop-api:v2 .",
      "docker push ghcr.io/acme/shop-api:v2",
    ]);
    expect(writes(result.requests).map((request) => request.command)).toEqual([
      "apps.containers.update",
      "apps.rollout",
    ]);
    expect(JSON.parse(result.stdout)).toMatchObject({
      containers: [
        {
          image: "ghcr.io/acme/shop-api:v2",
          previous: "ghcr.io/acme/api:v1",
          rollback: "bunny apps deploy ghcr.io/acme/api:v1 --app app_1",
        },
      ],
      running: true,
    });
  });

  test("a prebuilt image runs no program; docker missing never matters", async () => {
    const log = machineLog();
    const result = await runCli(["apps", "deploy", "ghcr.io/acme/api:v9", "--app", "app_1", "--no-wait"], {
      env: KEY,
      routes: deployRoutes("ghcr.io/acme/api:v9"),
      machine: { log },
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(log.ran).toEqual([]);
    expect(writes(result.requests)[0]?.body).toMatchObject({ image: "ghcr.io/acme/api:v9", imageRegistryId: "1" });
  });

  test("an image and a Dockerfile together are refused before anything runs", async () => {
    const result = await runCli(
      ["apps", "deploy", "ghcr.io/acme/api:v9", "--dockerfile", "Dockerfile", "--app", "app_1"],
      { env: KEY, routes: deployRoutes("x") },
    );
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout).error).toMatch(/not both/);
    expect(writes(result.requests)).toEqual([]);
  });
});

describe("bunny.jsonc's apps section", () => {
  const ghcr = {
    "apps.registries.list": {
      body: { items: [{ id: 1, displayName: "GitHub", hostName: "ghcr.io", userName: "acme" }] },
    },
  };
  const config = (apps: Record<string, unknown>) =>
    writeFile("bunny.jsonc", JSON.stringify({ version: "2026-12-15", name: "shop", apps }));
  const writesOf = (requests: ReadonlyArray<SentRequest>) =>
    requests.filter((request) => request.method !== "GET").map((request) => request.command);

  test("bunny deploy --dry-run plans a new app with each of its containers", async () => {
    await config({
      api: {
        regions: ["DE"],
        containers: {
          web: { image: "ghcr.io/acme/web:v1", port: 3000, env: { PORT: "3000" } },
          worker: { image: "ghcr.io/acme/worker:v1", command: ["node", "worker.js"] },
        },
      },
    });
    const result = await runCli(["deploy", "--dry-run", "--output", "json"], { env: KEY, routes: ghcr });
    expect(result.exit, result.stdout).toBe(0);
    const plan = JSON.parse(result.stdout);
    expect(plan.plan).toMatchObject([{ resource: "apps.api", action: "create", name: "shop-api" }]);
    expect(plan.writes[0]).toMatchObject({
      method: "POST",
      url: "https://api.bunny.net/mc/apps",
      body: {
        name: "shop-api",
        containerTemplates: [
          { name: "web", image: "ghcr.io/acme/web:v1", imageRegistryId: "1" },
          { name: "worker", entryPoint: { commandArray: ["node", "worker.js"] } },
        ],
      },
    });
    expect(result.requests.filter((request) => request.method !== "GET")).toEqual([]);
  });

  test("bunny deploy against a linked app changes only what differs, then rolls out once", async () => {
    await config({
      shop: {
        id: "app_1",
        containers: { api: { image: "ghcr.io/acme/api:v2" } },
        regions: ["DE"],
        scaling: { min: 1, max: 2 },
      },
    });
    const result = await runCli(["deploy", "--force", "--output", "json"], {
      env: KEY,
      routes: {
        ...routes,
        ...ghcr,
        "apps.containers.update": { body: template("api", {}) },
        "apps.rollout": { body: {} },
      },
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(writesOf(result.requests)).toEqual(["apps.containers.update", "apps.rollout"]);
  });

  test("a container built to bunny.net's registry, deployed again: registry bunny is the registry it runs from", async () => {
    await config({
      shop: {
        id: "app_1",
        containers: { api: { dockerfile: "Dockerfile", registry: "bunny" } },
        regions: ["DE"],
        scaling: { min: 1, max: 2 },
      },
    });
    const built = {
      ...app(),
      regionSettings: { allowedRegionIds: ["DE"], requiredRegionIds: ["DE"] },
      containerTemplates: [{ ...template("api", { PORT: "3000", SECRET: "s3cret" }), imageRegistryId: "9808" }],
    };
    const result = await runCli(["deploy", "--dry-run", "--output", "json"], {
      env: KEY,
      routes: {
        ...routes,
        "apps.get": { body: built },
        "apps.registries.list": {
          body: { items: [{ id: 9808, hostName: "registry.bunny.net", isPlatformManaged: true }] },
        },
      },
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(JSON.parse(result.stdout).plan).toMatchObject([{ resource: "apps.shop", action: "unchanged" }]);
  });

  test("a container in the file the app lacks is added; one the app has and the file doesn't is left alone", async () => {
    await config({
      shop: {
        id: "app_1",
        containers: { api: { image: "ghcr.io/acme/api:v1" }, cache: { image: "redis:7", port: 6379 } },
        regions: ["DE"],
        scaling: { min: 1, max: 2 },
      },
    });
    const twoContainers = { ...app(), containerTemplates: [template("api", { PORT: "3000", SECRET: "s3cret" })] };
    const dry = await runCli(["deploy", "--dry-run", "--output", "json"], {
      env: KEY,
      routes: { ...routes, "apps.get": { body: twoContainers }, ...ghcr },
    });
    expect(dry.exit, dry.stdout).toBe(0);
    const plan = JSON.parse(dry.stdout);
    expect(plan.plan).toMatchObject([{ resource: "apps.shop", action: "update" }]);
    expect(JSON.stringify(plan.plan)).toMatch(/containers \+ cache/);
  });

  test("a container only in the file and another only on the app look like a rename: deploy stops and says so", async () => {
    await config({
      shop: {
        id: "app_1",
        containers: { web: { image: "ghcr.io/acme/api:v1" } },
        regions: ["DE"],
        scaling: { min: 1, max: 2 },
      },
    });
    const result = await runCli(["deploy", "--force", "--output", "json"], {
      env: KEY,
      routes: { ...routes, ...ghcr },
    });
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout).error).toMatch(
      /containers has "web", which the app doesn't, and the app has "api", which bunny.jsonc doesn't: that looks like a rename/,
    );
    expect(writesOf(result.requests)).toEqual([]);
  });

  test("a container's port can't change once it's added", async () => {
    await config({
      shop: { id: "app_1", containers: { api: { port: 8080 } }, regions: ["DE"], scaling: { min: 1, max: 2 } },
    });
    const withPort = {
      ...app(),
      containerTemplates: [
        {
          ...template("api", { PORT: "3000", SECRET: "s3cret" }),
          endpoints: [
            {
              id: "e_1",
              displayName: "cdn",
              type: "cdn",
              publicHost: "shop.b-cdn.net",
              isSslEnabled: true,
              pullZoneId: "77",
              portMappings: [{ containerPort: 3000, exposedPort: 443, protocols: ["tcp"] }],
            },
          ],
        },
      ],
    };
    const result = await runCli(["deploy", "--force", "--output", "json"], {
      env: KEY,
      routes: { ...routes, "apps.get": { body: withPort }, ...ghcr },
    });
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout).error).toMatch(/containers.api.port is 3000 and can't change once it's added/);
  });
});

describe("apps containers", () => {
  test("list reads the app's containers", async () => {
    const result = await runCli(["apps", "containers", "list", "app_1", "--output", "json"], {
      env: KEY,
      routes,
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual([
      { id: "c_api", name: "api", image: "ghcr.io/acme/api:v1", registry: "1", variables: ["PORT", "SECRET"] },
    ]);
  });

  test("add takes the image as people write it, finds its registry, and rolls out", async () => {
    const result = await runCli(
      [
        "apps",
        "containers",
        "add",
        "worker",
        "--image",
        "ghcr.io/acme/worker:v3",
        "--app",
        "app_1",
        "--output",
        "json",
      ],
      {
        env: KEY,
        routes: {
          ...routes,
          "apps.registries.list": {
            body: { items: [{ id: 1, displayName: "GitHub", hostName: "ghcr.io", userName: "acme" }] },
          },
          "apps.containers.add": { status: 201, body: template("worker", {}) },
          "apps.rollout": { body: {} },
        },
      },
    );
    expect(result.exit, result.stdout).toBe(0);
    const add = result.requests.find((request) => request.command === "apps.containers.add");
    expect(add?.body).toMatchObject({ name: "worker", imageName: "worker", imageTag: "v3", imageRegistryId: "1" });
    expect(commands(result.requests).at(-2)).toBe("apps.rollout");
  });

  test("remove stays the generated DELETE, destructive: no --force without a terminal, nothing sent", async () => {
    const result = await runCli(["apps", "containers", "remove", "app_1", "c_api"], { env: KEY, routes });
    expect(result.exit).toBe(1);
    expect(result.requests.filter((request) => request.method === "DELETE")).toEqual([]);
  });
});

describe("apps console", () => {
  const overviewWithPods = {
    body: {
      ...overview,
      status: "active",
      regions: [
        {
          region: "DE",
          pods: [{ name: "shop-1", status: "ready", containers: [{ id: "c_api", name: "api", status: "ready" }] }],
        },
      ],
    },
  };
  const exec = { body: { url: "wss://exec.example/session/abc", token: "tok_secret" } };
  /** The container's shell: the command's output between the markers, and its code. */
  const shell = (output: string, code: number) => (frame: string) => {
    const nonce = /\\036B([0-9a-f]+)\\036/.exec(frame)?.[1];
    return nonce ? { output: [`${frame}\n\x1eB${nonce}\x1e${output}\x1eE${nonce}:${code}\x1e`] } : undefined;
  };

  test("-- <command>: runs it, streams its output, and exits with its code; the token is only the first frame", async () => {
    const log = machineLog();
    const result = await runCli(["apps", "console", "--app", "app_1", "--", "cat", "/etc/os-release"], {
      env: KEY,
      routes: { ...routes, "apps.overview": overviewWithPods },
      offSpec: { "POST api.bunny.net/mc/apps/app_1/exec": exec },
      console: { answer: shell("NAME=Alpine\r\n", 3) },
      terminal: { stdout: true },
      machine: { log },
    });
    expect(result.exit).toBe(3);
    expect(result.stdout).toBe("NAME=Alpine\n");
    const sent = result.requests.find((request) => request.command.includes("/exec"));
    expect(sent?.body).toEqual({ podName: "shop-1", containerName: "c_api" });
    expect(log.consoles).toHaveLength(1);
    expect(log.consoles[0]?.url).toBe("wss://exec.example/session/abc");
    expect(log.consoles[0]?.sent[0]).toBe("tok_secret");
    expect(log.consoles[0]?.sent[1]).toMatch(/; cat \/etc\/os-release; /);
  });

  test("with JSON output the command's output and code are the document; the token never is", async () => {
    const result = await runCli(["apps", "console", "--app", "app_1", "--output", "json", "--", "true"], {
      env: KEY,
      routes: { ...routes, "apps.overview": overviewWithPods },
      offSpec: { "POST api.bunny.net/mc/apps/app_1/exec": exec },
      console: { answer: shell("", 0) },
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      app: "app_1",
      pod: "shop-1",
      container: { id: "c_api", name: "api" },
      command: ["true"],
      exitCode: 0,
      output: "",
    });
    expect(result.stdout).not.toMatch(/tok_secret|wss:/);
  });

  test("--verbose shows the exec request without the session's token", async () => {
    const result = await runCli(["apps", "console", "--app", "app_1", "--verbose", "--", "true"], {
      env: KEY,
      routes: { ...routes, "apps.overview": overviewWithPods },
      offSpec: { "POST api.bunny.net/mc/apps/app_1/exec": exec },
      console: { answer: shell("", 0) },
    });
    expect(result.exit, result.stderr).toBe(0);
    expect(result.stderr).toMatch(/POST https:\/\/api.bunny.net\/mc\/apps\/app_1\/exec/);
    expect(result.stderr).not.toMatch(/tok_secret|test-key/);
  });

  test("a 403 on the session: the console isn't available for this account, exit 1", async () => {
    const result = await runCli(["apps", "console", "--app", "app_1", "--", "ls"], {
      env: KEY,
      routes: { ...routes, "apps.overview": overviewWithPods },
      offSpec: { "POST api.bunny.net/mc/apps/app_1/exec": { status: 403, body: { message: "Forbidden" } } },
      console: { answer: () => undefined },
    });
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout).error).toBe("The console isn't available for this account");
  });

  test("the socket closing before it opens: couldn't connect", async () => {
    const result = await runCli(["apps", "console", "--app", "app_1", "--", "ls"], {
      env: KEY,
      routes: { ...routes, "apps.overview": overviewWithPods },
      offSpec: { "POST api.bunny.net/mc/apps/app_1/exec": exec },
      console: { refuse: { code: 1006 }, answer: () => undefined },
    });
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout).error).toBe("Couldn't connect to the console session");
  });

  test("Ctrl-C while the command runs is sent on, and the CLI exits 130", async () => {
    const log = machineLog();
    const result = await runCli(["apps", "console", "--app", "app_1", "--", "sleep", "60"], {
      env: KEY,
      routes: { ...routes, "apps.overview": overviewWithPods },
      offSpec: { "POST api.bunny.net/mc/apps/app_1/exec": exec },
      console: {
        interruptAfter: 2,
        answer: (frame) => {
          const nonce = /\\036B([0-9a-f]+)\\036/.exec(frame)?.[1];
          return nonce ? { output: [`\x1eB${nonce}\x1e`] } : frame === "\x03" ? { close: { code: 1000 } } : undefined;
        },
      },
      machine: { log },
    });
    expect(result.exit).toBe(130);
    expect(log.consoles[0]?.sent.at(-1)).toBe("\x03");
  });

  test("a shell needs a terminal: without one it says how to run a command, and asks nothing of the API", async () => {
    const result = await runCli(["apps", "console", "--app", "app_1"], { env: KEY, routes });
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: "apps console needs an interactive terminal for a shell",
      hint: "Run one command with `bunny apps console -- <command>`.",
    });
    expect(result.requests.filter((request) => request.command !== "apps.list")).toEqual([]);
  });

  test("--dry-run picks the pod and container but opens no session", async () => {
    const log = machineLog();
    const result = await runCli(["apps", "console", "--app", "app_1", "--dry-run", "--", "ls"], {
      env: KEY,
      routes: { ...routes, "apps.overview": overviewWithPods },
      machine: { log },
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(JSON.parse(result.stdout).local).toEqual(["would run a command in api on pod shop-1 of app app_1"]);
    expect(log.consoles).toEqual([]);
  });
});

describe("bunny registry (preview)", () => {
  const account = { "GET api.bunny.net/user": { body: { AccountId: "AB12" } } };

  test("list: the account's repositories by short name", async () => {
    const result = await runCli(["registry", "list", "--output", "json"], {
      env: KEY,
      offSpec: {
        ...account,
        "GET registry.bunny.net/v2/_catalog": { body: { repositories: ["ab12/web", "ab12/team/api", "other/x"] } },
      },
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(["team/api", "web"]);
  });

  test("the account key is the basic-auth password for the user token, never in a URL", async () => {
    const seen: Array<{ host: string; headers: Readonly<Record<string, string>> }> = [];
    await runCli(["registry", "tags", "web", "--output", "json"], {
      env: KEY,
      offSpec: { ...account, "GET registry.bunny.net/v2/ab12/web/tags/list": { body: { tags: ["v2", "v1"] } } },
      onRequest: (request) => seen.push(request),
    });
    const registry = seen.find((request) => request.host === "registry.bunny.net");
    expect(registry?.headers.authorization).toBe(`Basic ${btoa("token:test-key")}`);
  });

  test("an account without the registry: 'isn't enabled on this account', exit 1", async () => {
    const result = await runCli(["registry", "list"], {
      env: KEY,
      offSpec: { ...account, "GET registry.bunny.net/v2/_catalog": { status: 403, body: {} } },
    });
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: expect.stringMatching(/^bunny\.net's container registry isn't enabled on this account/),
      hint: expect.stringMatching(/available to accounts with the registry feature enabled/),
    });
  });

  test("help says it's a preview", async () => {
    const result = await runCli(["registry", "--help"], { env: KEY });
    expect(result.stdout).toMatch(/Preview: available to accounts with the registry feature enabled/);
  });
});
