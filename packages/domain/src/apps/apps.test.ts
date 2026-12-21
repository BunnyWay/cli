/**
 * Magic Containers apps over the in-memory `Api` adapter: no HTTP, no CLI.
 * Answers are typed values, as the generated client decodes them.
 */
import {
  ApiRejected,
  apiFake,
  apiInMemory,
  type Invocation,
  type MemoryAnswer,
  registryInMemory,
} from "@bunny.net/catalogue";
import { Effect, Exit, Layer, Schema } from "effect";
import { describe, expect, test } from "vitest";
import type { AppsDeployInput } from "../generated/inputs.ts";
import { AppId } from "../kernel/ids.ts";
import { gitInMemory, type ProcessRequest, processInMemory, workspaceInMemory } from "../kernel/ports/index.ts";
import { instantClock } from "../kernel/testing.ts";
import {
  App,
  AppContainers,
  AppDeploy,
  AppEnv,
  AppEnvPull,
  AppEnvPush,
  addContainer,
  buildRepository,
  buildTag,
  createApp,
  DeployedApp,
  deployApp,
  imageHost,
  imageParts,
  listContainers,
  pickContainer,
  pullEnv,
  pushEnv,
  pushedVariables,
  readApp,
  readDeployedApp,
  readEnv,
  registryFor,
  removeEnv,
  rolloutOf,
  sameImage,
  setEnv,
  updateApp,
} from "./index.ts";

const id = Schema.decodeUnknownSync(AppId)("app_1");

const container = (name: string, variables: Record<string, string> = {}) => ({
  id: `c_${name}`,
  name,
  image: `ghcr.io/acme/${name}:v1`,
  endpoints:
    name === "api"
      ? [
          {
            id: "e_1",
            displayName: "cdn",
            type: "cdn",
            publicHost: "api-acme.b-cdn.net",
            isSslEnabled: true,
            pullZoneId: "77",
            portMappings: [{ containerPort: 3000, exposedPort: 443, protocols: ["tcp"] }],
          },
        ]
      : [],
  environmentVariables: Object.entries(variables).map(([name, value]) => ({ name, value })),
});

const app = (containers = [container("api", { PORT: "3000", DATABASE_URL: "libsql://db" })]) => ({
  id: "app_1",
  name: "shop",
  status: "active",
  displayEndpoint: { id: "e_1", address: "api-acme.b-cdn.net", type: "cdn" },
  regionSettings: { allowedRegionIds: ["DE", "UK", "NY"], requiredRegionIds: ["DE"] },
  autoScaling: { min: 1, max: 3 },
  containerTemplates: containers,
});

const overview = {
  activeInstances: { indicator: 2 },
  desiredInstances: 2,
  monthlyCost: 12.5,
  regions: [
    { region: "DE", instances: 1, status: "active" },
    { region: "UK", instances: 1, status: "progressing" },
  ],
};

const answers = (overrides: Record<string, MemoryAnswer> = {}): Record<string, MemoryAnswer> => ({
  "apps.get": { value: app() },
  "apps.overview": { value: overview },
  ...overrides,
});

const failureOf = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? (exit.cause.reasons[0] as { error?: unknown } | undefined)?.error : undefined;

describe("showing an app", () => {
  test("joins the app and its overview: regions with what runs there, scaling, cost, containers", async () => {
    const shown = await Effect.runPromise(readApp(id).pipe(Effect.provide(apiInMemory(answers()))));
    expect(Schema.encodeSync(App)(shown)).toMatchInlineSnapshot(`
      {
        "address": "api-acme.b-cdn.net",
        "containers": [
          {
            "endpoints": [
              {
                "host": "api-acme.b-cdn.net",
                "id": "e_1",
                "name": "cdn",
                "ports": [
                  {
                    "container": 3000,
                    "public": 443,
                  },
                ],
                "ssl": true,
                "type": "cdn",
              },
            ],
            "id": "c_api",
            "image": "ghcr.io/acme/api:v1",
            "name": "api",
            "variables": [
              "PORT",
              "DATABASE_URL",
            ],
          },
        ],
        "id": "app_1",
        "instances": {
          "active": 2,
          "desired": 2,
        },
        "monthlyCost": 12.5,
        "name": "shop",
        "regions": [
          {
            "id": "DE",
            "instances": 1,
            "required": true,
            "status": "active",
          },
          {
            "id": "UK",
            "instances": 1,
            "required": false,
            "status": "progressing",
          },
          {
            "id": "NY",
            "required": false,
          },
        ],
        "scaling": {
          "max": 3,
          "min": 1,
        },
        "status": "active",
      }
    `);
  });

  test("an app without an overview yet is shown without what's running", async () => {
    const rejected = new ApiRejected({ operation: "apps.overview", status: 400, reason: "Not deployed" });
    const shown = await Effect.runPromise(
      readApp(id).pipe(Effect.provide(apiInMemory(answers({ "apps.overview": { fail: rejected } })))),
    );
    expect(shown.instances).toBeUndefined();
    expect(shown.monthlyCost).toBeUndefined();
    expect(shown.regions.map((region) => region.id)).toEqual(["DE", "UK", "NY"]);
  });

  test("an app that isn't there is ObjectNotFound", async () => {
    const exit = await Effect.runPromiseExit(readApp(id).pipe(Effect.provide(apiInMemory({}))));
    expect(failureOf(exit)).toMatchObject({ _tag: "ObjectNotFound", object: "App" });
  });

  test("an app scaled below its minimum breaks the model, and says so", async () => {
    const broken = { ...app(), autoScaling: { min: 4, max: 2 } };
    const exit = await Effect.runPromiseExit(
      readApp(id).pipe(Effect.provide(apiInMemory(answers({ "apps.get": { value: broken } })))),
    );
    expect(failureOf(exit)).toMatchObject({ _tag: "InvalidObject", issue: expect.stringMatching(/minimum/) });
  });

  test("two containers with one name break the model", async () => {
    const twice = app([container("api"), { ...container("api"), id: "c_other" }]);
    const exit = await Effect.runPromiseExit(
      readApp(id).pipe(Effect.provide(apiInMemory(answers({ "apps.get": { value: twice } })))),
    );
    expect(failureOf(exit)).toMatchObject({ _tag: "InvalidObject", issue: expect.stringMatching(/share a name/) });
  });
});

describe("picking a container", () => {
  const containers = [
    { id: "c_api", name: "api" },
    { id: "c_worker", name: "worker" },
  ];

  test("by name or id; the only one when there's one; never a guess between several", () => {
    expect(pickContainer(containers, "worker").found?.id).toBe("c_worker");
    expect(pickContainer(containers, "c_api").found?.name).toBe("api");
    expect(pickContainer([containers[0] as (typeof containers)[0]], undefined).found?.name).toBe("api");
    expect(pickContainer(containers, undefined).problem).toBe(
      "The app has 2 containers. Pick one with --container: api, worker",
    );
    expect(pickContainer(containers, "db").problem).toMatch(/no container "db"/);
  });
});

describe("a container's variables", () => {
  /** The in-memory API, recording the variables each replace sends. */
  const recording = (current = app()) => {
    const sent: Array<unknown> = [];
    const layer = apiFake((command: string, invocation: Invocation) => {
      if (command === "apps.get") return Effect.succeed(current);
      if (command === "apps.containers.set-env") {
        sent.push(invocation.body);
        const variables = Object.entries(invocation.body as Record<string, string>).map(([name, value]) => ({
          name,
          value,
        }));
        return Effect.succeed({ ...container("api"), environmentVariables: variables });
      }
      return Effect.fail(new ApiRejected({ operation: command, status: 404, reason: "Not found" }));
    });
    return { sent, layer };
  };

  test("list shows names to anyone and values in variables", async () => {
    const env = await Effect.runPromise(readEnv(id, {}).pipe(Effect.provide(apiInMemory(answers()))));
    expect(Schema.encodeSync(AppEnv)(env)).toEqual({
      app: { id: "app_1", name: "shop" },
      container: { id: "c_api", name: "api" },
      names: ["DATABASE_URL", "PORT"],
      variables: { PORT: "3000", DATABASE_URL: "libsql://db" },
    });
  });

  test("set changes one and sends every other back as it was", async () => {
    const { sent, layer } = recording();
    const env = await Effect.runPromise(setEnv(id, { name: "PORT", value: "8080" }).pipe(Effect.provide(layer)));
    expect(sent).toEqual([{ PORT: "8080", DATABASE_URL: "libsql://db" }]);
    expect(env.variables).toEqual({ PORT: "8080", DATABASE_URL: "libsql://db" });
  });

  test("remove sends the rest; a name the container doesn't have is refused before anything is sent", async () => {
    const { sent, layer } = recording();
    const env = await Effect.runPromise(removeEnv(id, { name: "PORT" }).pipe(Effect.provide(layer)));
    expect(sent).toEqual([{ DATABASE_URL: "libsql://db" }]);
    expect(env.names).toEqual(["DATABASE_URL"]);

    const missing = await Effect.runPromiseExit(removeEnv(id, { name: "NOPE" }).pipe(Effect.provide(layer)));
    expect(failureOf(missing)).toMatchObject({ _tag: "CommandInputError", message: "api has no variable NOPE" });
    expect(sent).toHaveLength(1);
  });

  test("an app with several containers needs one named", async () => {
    const { sent, layer } = recording(app([container("api"), container("worker")]));
    const exit = await Effect.runPromiseExit(setEnv(id, { name: "A", value: "1" }).pipe(Effect.provide(layer)));
    expect(failureOf(exit)).toMatchObject({ message: expect.stringMatching(/--container: api, worker/) });
    expect(sent).toEqual([]);

    await Effect.runPromise(setEnv(id, { name: "A", value: "1", container: "worker" }).pipe(Effect.provide(layer)));
    expect(sent).toEqual([{ A: "1" }]);
  });
});

describe("a container's variables and the project's .env", () => {
  const recording = (current = app()) => {
    const sent: Array<unknown> = [];
    const layer = apiFake((command: string, invocation: Invocation) => {
      if (command === "apps.get") return Effect.succeed(current);
      if (command === "apps.containers.set-env") {
        sent.push(invocation.body);
        return Effect.succeed({ ...container("api") });
      }
      return Effect.fail(new ApiRejected({ operation: command, status: 404, reason: "Not found" }));
    });
    return { sent, layer };
  };

  test("pull merges into the file, keeps its other lines, and leaves it readable by you only", async () => {
    const files = new Map([[".env", "# mine\nPORT=1\nOTHER=x\n"]]);
    const privateFiles = new Set<string>();
    const pulled = await Effect.runPromise(
      pullEnv(id, { file: ".env" }).pipe(
        Effect.provide(Layer.merge(apiInMemory(answers()), workspaceInMemory(files, { privateFiles }))),
      ),
    );
    expect(files.get(".env")).toBe("# mine\nPORT=3000\nOTHER=x\nDATABASE_URL=libsql://db\n");
    expect(privateFiles.has(".env")).toBe(true);
    expect(Schema.encodeSync(AppEnvPull)(pulled)).toEqual({
      app: { id: "app_1", name: "shop" },
      container: { id: "c_api", name: "api" },
      file: ".env",
      added: ["DATABASE_URL"],
      changed: ["PORT"],
    });
    // Names, never values.
    expect(JSON.stringify(pulled)).not.toContain("libsql://db");
  });

  test("push merges with the container's variables in one request; the result has names, never values", async () => {
    const { sent, layer } = recording();
    const files = new Map([[".env", "PORT=3000\nAPI_TOKEN=s3cret\n"]]);
    const pushed = await Effect.runPromise(
      pushEnv(id, { file: ".env", replace: false }).pipe(Effect.provide(Layer.merge(layer, workspaceInMemory(files)))),
    );
    expect(sent).toEqual([{ PORT: "3000", DATABASE_URL: "libsql://db", API_TOKEN: "s3cret" }]);
    expect(Schema.encodeSync(AppEnvPush)(pushed)).toMatchObject({
      added: ["API_TOKEN"],
      changed: [],
      removed: [],
      unchanged: false,
    });
    expect(JSON.stringify(pushed)).not.toContain("s3cret");
  });

  test("push --replace removes what the file doesn't set; nothing differing sends nothing", async () => {
    const replaced = recording();
    const pushed = await Effect.runPromise(
      pushEnv(id, { file: ".env", replace: true }).pipe(
        Effect.provide(Layer.merge(replaced.layer, workspaceInMemory(new Map([[".env", "PORT=3000\n"]])))),
      ),
    );
    expect(replaced.sent).toEqual([{ PORT: "3000" }]);
    expect(pushed.removed).toEqual(["DATABASE_URL"]);

    const same = recording();
    const unchanged = await Effect.runPromise(
      pushEnv(id, { file: ".env", replace: false, only: ["PORT"] }).pipe(
        Effect.provide(Layer.merge(same.layer, workspaceInMemory(new Map([[".env", "PORT=3000\nX=1\n"]])))),
      ),
    );
    expect(unchanged.unchanged).toBe(true);
    expect(same.sent).toEqual([]);
  });

  test("push refuses a missing file, an unclosed quote, and --only naming what the file lacks, before reading the app", async () => {
    const { sent, layer } = recording();
    const run = (files: Map<string, string>, only?: ReadonlyArray<string>) =>
      Effect.runPromiseExit(
        pushEnv(id, {
          file: ".env",
          replace: false,
          ...(only ? { only: [...only] as [string, ...string[]] } : {}),
        }).pipe(Effect.provide(Layer.merge(layer, workspaceInMemory(files)))),
      );
    expect(failureOf(await run(new Map()))).toMatchObject({ message: "--file: .env doesn't exist" });
    expect(failureOf(await run(new Map([[".env", 'A="open\n']])))).toMatchObject({
      message: expect.stringMatching(/Unclosed quote in \.env: A/),
    });
    expect(failureOf(await run(new Map([[".env", "A=1\n"]]), ["B"]))).toMatchObject({
      message: "--only names B, which .env doesn't set",
    });
    expect(sent).toEqual([]);
  });

  test("the merge, as a pure function", () => {
    expect(
      pushedVariables(
        { A: "1", B: "2" },
        [
          ["B", "3"],
          ["C", "4"],
        ],
        false,
      ),
    ).toEqual({
      next: { A: "1", B: "3", C: "4" },
      added: ["C"],
      changed: ["B"],
      removed: [],
    });
    expect(pushedVariables({ A: "1", B: "2" }, [["B", "2"]], true).removed).toEqual(["A"]);
  });
});

describe("images", () => {
  test("split as the API takes them: Docker Hub's official images are in library, no tag is latest", () => {
    expect(imageParts("ghcr.io/acme/api:v1.2")).toEqual({
      image: "ghcr.io/acme/api:v1.2",
      imageName: "api",
      imageNamespace: "acme",
      imageTag: "v1.2",
    });
    expect(imageParts("postgres")).toMatchObject({
      imageName: "postgres",
      imageNamespace: "library",
      imageTag: "latest",
    });
    expect(imageParts("localhost:5000/team/svc/api@sha256:abc")).toMatchObject({
      imageName: "api",
      imageNamespace: "team/svc",
      imageTag: "latest",
      imageDigest: "sha256:abc",
    });
  });

  test("one image however it's written, a host only when it looks like one", () => {
    expect(imageHost("acme/api")).toBeUndefined();
    expect(imageHost("registry.bunny.net/acme/api:1")).toBe("registry.bunny.net");
    expect(sameImage("nginx", "docker.io/library/nginx:latest")).toBe(true);
    expect(sameImage("ghcr.io/acme/api:v1@sha256:abc", "ghcr.io/acme/api:v1")).toBe(true);
    expect(sameImage("ghcr.io/acme/api:v1", "ghcr.io/acme/api:v2")).toBe(false);
  });

  test("the registry for an image's host, its owner's first; Docker Hub by any of its names", () => {
    const registries = [
      { id: 1, hostName: "ghcr.io", userName: "someone" },
      { id: 2, hostName: "ghcr.io", userName: "acme" },
      { id: 3, hostName: "docker.io", userName: null },
    ];
    expect(registryFor(registries, "ghcr.io/acme/api:v1")?.id).toBe(2);
    expect(registryFor(registries, "ghcr.io/other/api:v1")?.id).toBe(1);
    expect(registryFor(registries, "nginx:1.27")?.id).toBe(3);
    expect(registryFor(registries, "quay.io/acme/api")).toBeUndefined();
  });

  test("a build's repository and tag, as the released CLI names them", () => {
    expect(buildRepository("Acme", "My Shop", "api")).toBe("acme/my-shop-api");
    expect(buildRepository(undefined, "shop", "api")).toBe("shop-api");
    expect(buildTag("a1b2c3d4e5f6", 1_700_000_000)).toBe("a1b2c3d-1700000000");
    expect(buildTag(undefined, 1_700_000_000)).toBe("1700000000");
  });

  test("a rollout is done when the app is active and every instance of the container is ready on the image", () => {
    const pod = (status: string, image: string) => ({ containers: [{ name: "api", status, image }] });
    const at = (status: string, ...pods: ReadonlyArray<ReturnType<typeof pod>>) => ({ status, regions: [{ pods }] });
    const image = "ghcr.io/acme/api:v2";
    expect(rolloutOf(at("progressing", pod("ready", image)), "api", image).ready).toBe(false);
    expect(rolloutOf(at("active", pod("ready", image), pod("ready", "ghcr.io/acme/api:v1")), "api", image)).toEqual({
      ready: false,
      note: "active, 1 of 2 ready on the new image",
    });
    expect(rolloutOf(at("active", pod("ready", image), pod("ready", image)), "api", image).ready).toBe(true);
    expect(rolloutOf(at("active"), "api", image).ready).toBe(false);
  });
});

/** The full template, as the API sends it: what `apps deploy` and bunny.jsonc read. */
const fullContainer = (name: string, image = `ghcr.io/acme/${name}:v1`) => ({
  ...container(name, { PORT: "3000" }),
  image,
  imageRegistryId: "2",
});

/**
 * The fake API: the app (its containers, `api` by default), registries,
 * each write recorded, and the overview a few tries into a rollout. A
 * container added or pointed at an image runs it from the third poll on.
 */
const mcApi = (options: { readonly containers?: ReadonlyArray<string> } = {}) => {
  const writes: Array<{ command: string; body?: unknown }> = [];
  let polls = 0;
  const images = new Map((options.containers ?? ["api"]).map((name) => [name, `ghcr.io/acme/${name}:v1`]));
  const layer = apiFake((command: string, invocation: Invocation) => {
    switch (command) {
      case "apps.get":
        return Effect.succeed(app([...images].map(([name, image]) => fullContainer(name, image))));
      case "apps.registries.list":
        return Effect.succeed({
          items: [
            { id: 2, hostName: "ghcr.io", userName: "acme" },
            { id: 9808, hostName: "registry.bunny.net", namespaceId: "ab12", isPlatformManaged: true },
          ],
        });
      case "apps.overview": {
        polls += 1;
        return Effect.succeed({
          status: polls < 3 ? "progressing" : "active",
          regions: [
            {
              region: "DE",
              pods: [
                {
                  name: "shop-7f9c",
                  status: "ready",
                  containers: [...images].map(([name, image]) => ({
                    id: `c_${name}`,
                    name,
                    status: "ready",
                    image: polls < 3 ? `ghcr.io/acme/${name}:v1` : image,
                  })),
                },
              ],
            },
          ],
        });
      }
      case "apps.create":
        writes.push({ command, body: invocation.body });
        return Effect.succeed({ id: "app_1" });
      default: {
        writes.push({ command, ...(invocation.body !== undefined ? { body: invocation.body } : {}) });
        const body = invocation.body as { image?: string; name?: string } | undefined;
        if (command === "apps.containers.update" && body?.image) {
          const name = String(invocation.params.containerId).replace(/^c_/, "");
          images.set(name, body.image);
          return Effect.succeed(fullContainer(name, body.image));
        }
        if (command === "apps.containers.add" && body?.name && body.image) images.set(body.name, body.image);
        return Effect.succeed({});
      }
    }
  });
  return { layer, writes, polls: () => polls };
};

describe("apps deploy", () => {
  const deployInput = (input: Partial<AppsDeployInput> = {}): AppsDeployInput => ({ push: true, wait: true, ...input });

  /** The deploy over the fake API, programs that answer `exit`, and git at a commit, on a clock that doesn't wait. */
  const run = (
    input: AppsDeployInput,
    options: { exit?: (request: ProcessRequest) => number; api?: ReturnType<typeof mcApi>; registry?: number } = {},
  ) => {
    const api = options.api ?? mcApi();
    const ran: Array<ProcessRequest> = [];
    const clock = instantClock(1_700_000_000_000);
    const effect = deployApp(id, input).pipe(
      Effect.provide(api.layer),
      Effect.provide(
        Layer.mergeAll(
          processInMemory((request) => ({ exitCode: options.exit?.(request) ?? 0, stderr: "denied" }), ran),
          gitInMemory({ root: "/repo", sha: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678", dirty: false }),
          registryInMemory({
            namespace: "ab12",
            ...(options.registry !== undefined ? { refuse: options.registry } : {}),
          }),
        ),
      ),
      clock.provide,
    );
    return { effect, ran, api };
  };
  const commands = (ran: ReadonlyArray<ProcessRequest>) =>
    ran.map((request) => [request.command, ...request.args].join(" "));

  test("builds for amd64, pushes, points the container at it, rolls out, and waits until it runs", async () => {
    const { effect, ran, api } = run(deployInput());
    const done = await Effect.runPromise(effect);
    const image = "ghcr.io/acme/shop-api:a1b2c3d-1700000000";
    expect(commands(ran)).toEqual([
      `docker build --platform linux/amd64 -f Dockerfile -t ${image} .`,
      `docker push ${image}`,
    ]);
    expect(ran.every((request) => request.credentials === undefined)).toBe(true);
    expect(api.writes).toEqual([
      {
        command: "apps.containers.update",
        body: {
          image,
          imageName: "shop-api",
          imageNamespace: "acme",
          imageTag: "a1b2c3d-1700000000",
          imageRegistryId: "2",
        },
      },
      { command: "apps.rollout" },
    ]);
    expect(api.polls()).toBe(3);
    expect(Schema.encodeSync(AppDeploy)(done)).toEqual({
      app: { id: "app_1", name: "shop" },
      containers: [
        {
          container: { id: "c_api", name: "api" },
          image,
          built: true,
          pushed: true,
          previous: "ghcr.io/acme/api:v1",
          rollback: "bunny apps deploy ghcr.io/acme/api:v1 --app app_1",
        },
      ],
      rolledOut: true,
      running: true,
      address: "api-acme.b-cdn.net",
    });
  });

  test("the bunny.net registry: logged in with the account key on stdin, under the account's namespace", async () => {
    const { effect, ran } = run(
      deployInput({ registry: "bunny", tag: "v3", dockerfile: "api/Dockerfile", context: "api" }),
    );
    await Effect.runPromise(effect);
    const image = "registry.bunny.net/ab12/shop-api:v3";
    expect(commands(ran)).toEqual([
      `docker build --platform linux/amd64 -f api/Dockerfile -t ${image} api`,
      "docker login registry.bunny.net -u token --password-stdin",
      `docker push ${image}`,
    ]);
    expect(ran[1]?.credentials).toBe("stdin");
    expect(ran.filter((request) => request.credentials !== undefined)).toHaveLength(1);
  });

  test("the bunny.net registry on an account without it: stops before docker runs, saying it isn't enabled", async () => {
    const { effect, ran, api } = run(deployInput({ registry: "9808" }), { registry: 403 });
    expect(failureOf(await Effect.runPromiseExit(effect))).toMatchObject({
      _tag: "RegistryFailed",
      message: expect.stringMatching(/isn't enabled on this account/),
    });
    expect(ran).toEqual([]);
    expect(api.writes).toEqual([]);
  });

  test("a prebuilt image runs nothing here: its registry is the one serving its host", async () => {
    const { effect, ran, api } = run(deployInput({ image: "ghcr.io/acme/api:v9", wait: false }));
    const done = await Effect.runPromise(effect);
    expect(ran).toEqual([]);
    expect(api.writes[0]).toMatchObject({ body: { image: "ghcr.io/acme/api:v9", imageRegistryId: "2" } });
    expect(api.polls()).toBe(0);
    expect(done).toMatchObject({ containers: [{ built: false, pushed: false }], rolledOut: true, running: false });
  });

  test("--no-push builds and stops: nothing is pushed or changed", async () => {
    const { effect, ran, api } = run(deployInput({ push: false }));
    const done = await Effect.runPromise(effect);
    expect(ran.map((request) => request.args[0])).toEqual(["build"]);
    expect(api.writes).toEqual([]);
    expect(done).toMatchObject({ containers: [{ built: true, pushed: false }], rolledOut: false });
  });

  test("a failed push stops before the app changes, with how to log docker in", async () => {
    const { effect, api } = run(deployInput(), { exit: (request) => (request.args[0] === "push" ? 1 : 0) });
    const exit = await Effect.runPromiseExit(effect);
    expect(failureOf(exit)).toMatchObject({
      _tag: "CommandInputError",
      message: expect.stringMatching(/^`docker push ghcr\.io\/acme\/shop-api:.*` failed \(exit 1\): denied$/),
      hint: expect.stringMatching(/docker login ghcr\.io -u acme/),
    });
    expect(api.writes).toEqual([]);
  });

  test("an image whose host no registry serves is refused before anything changes", async () => {
    const { effect, api } = run(deployInput({ image: "quay.io/acme/api:v1" }));
    expect(failureOf(await Effect.runPromiseExit(effect))).toMatchObject({
      message: expect.stringMatching(/No registry is connected for quay\.io/),
    });
    expect(api.writes).toEqual([]);
  });

  test("several containers: each bunny.jsonc builds is built and pushed with one tag, then one rollout and one wait", async () => {
    const api = mcApi({ containers: ["api", "worker", "redis"] });
    const { effect, ran } = run(
      deployInput({
        tag: "v4",
        containers: {
          api: { dockerfile: "api/Dockerfile", context: "api" },
          worker: { dockerfile: "worker/Dockerfile" },
          redis: { image: "redis:7" },
        },
      }),
      { api },
    );
    const done = await Effect.runPromise(effect);
    expect(commands(ran)).toEqual([
      "docker build --platform linux/amd64 -f api/Dockerfile -t ghcr.io/acme/shop-api:v4 api",
      "docker push ghcr.io/acme/shop-api:v4",
      "docker build --platform linux/amd64 -f worker/Dockerfile -t ghcr.io/acme/shop-worker:v4 .",
      "docker push ghcr.io/acme/shop-worker:v4",
    ]);
    expect(api.writes.map((write) => write.command)).toEqual([
      "apps.containers.update",
      "apps.containers.update",
      "apps.rollout",
    ]);
    expect(done.containers.map((each) => [each.container.name, each.image, each.rollback])).toEqual([
      ["api", "ghcr.io/acme/shop-api:v4", "bunny apps deploy ghcr.io/acme/api:v1 --app app_1 --container api"],
      [
        "worker",
        "ghcr.io/acme/shop-worker:v4",
        "bunny apps deploy ghcr.io/acme/worker:v1 --app app_1 --container worker",
      ],
    ]);
    expect(done.running).toBe(true);
  });

  test("--container deploys only that one", async () => {
    const api = mcApi({ containers: ["api", "worker"] });
    const { effect, ran } = run(
      deployInput({
        tag: "v4",
        container: "worker",
        containers: { api: { dockerfile: "api/Dockerfile" }, worker: { dockerfile: "worker/Dockerfile" } },
      }),
      { api },
    );
    await Effect.runPromise(effect);
    expect(commands(ran)[0]).toBe(
      "docker build --platform linux/amd64 -f worker/Dockerfile -t ghcr.io/acme/shop-worker:v4 .",
    );
    expect(ran).toHaveLength(2);
  });

  test("a container bunny.jsonc builds that the app lacks is added with its port and plain variables", async () => {
    const api = mcApi();
    const { effect } = run(
      deployInput({
        tag: "v4",
        containers: {
          worker: {
            dockerfile: "worker/Dockerfile",
            port: 8080,
            command: ["node", "worker.js"],
            env: { QUEUE: "jobs", DATABASE_URL: "${databases.main.url}" },
          },
        },
      }),
      { api },
    );
    const done = await Effect.runPromise(effect);
    expect(api.writes[0]).toEqual({
      command: "apps.containers.add",
      body: {
        name: "worker",
        image: "ghcr.io/acme/shop-worker:v4",
        imageName: "shop-worker",
        imageNamespace: "acme",
        imageTag: "v4",
        imageRegistryId: "2",
        imagePullPolicy: "always",
        entryPoint: { commandArray: ["node", "worker.js"], argumentsArray: [] },
        environmentVariables: [{ name: "QUEUE", value: "jobs" }],
        endpoints: [{ displayName: "cdn", cdn: { isSslEnabled: true, portMappings: [{ containerPort: 8080 }] } }],
      },
    });
    expect(done).toMatchObject({ containers: [{ added: true }], later: ["worker: DATABASE_URL"] });
  });

  test("--dockerfile with several containers to build asks which one", async () => {
    const { effect } = run(
      deployInput({ dockerfile: "x", containers: { a: { dockerfile: "a" }, b: { dockerfile: "b" } } }),
    );
    expect(failureOf(await Effect.runPromiseExit(effect))).toMatchObject({
      hint: "Pick it with --container: a, b",
    });
  });
});

describe("bunny.jsonc's apps section", () => {
  test("read: every container by name, regions, scaling and variables, as deploy compares them", async () => {
    const read = await Effect.runPromise(
      readDeployedApp(id).pipe(Effect.provide(mcApi({ containers: ["api", "worker"] }).layer)),
    );
    expect(Schema.encodeSync(DeployedApp)(read)).toEqual({
      id: "app_1",
      name: "shop",
      status: "active",
      containers: [
        { name: "api", image: "ghcr.io/acme/api:v1", registry: "2", port: 3000, env: { PORT: "3000" } },
        { name: "worker", image: "ghcr.io/acme/worker:v1", registry: "2", env: { PORT: "3000" } },
      ],
      regions: ["DE"],
      scaling: { min: 1, max: 3 },
      url: "https://api-acme.b-cdn.net",
    });
  });

  test("create: one request with every container, each registry found by its image's host or named", async () => {
    const api = mcApi();
    await Effect.runPromise(
      createApp({
        name: "shop",
        containers: {
          api: { image: "ghcr.io/acme/api:v1", port: 3000, env: { A: "1" } },
          cache: { image: "registry.bunny.net/ab12/cache:v1", registry: "bunny", command: ["redis-server"] },
        },
        regions: ["DE"],
      }).pipe(Effect.provide(Layer.mergeAll(api.layer, registryInMemory({ namespace: "ab12" })))),
    );
    expect(api.writes).toEqual([
      {
        command: "apps.create",
        body: {
          name: "shop",
          runtimeType: "shared",
          autoScaling: { min: 1, max: 1 },
          regionSettings: { allowedRegionIds: ["DE"], requiredRegionIds: ["DE"] },
          containerTemplates: [
            {
              name: "api",
              image: "ghcr.io/acme/api:v1",
              imageName: "api",
              imageNamespace: "acme",
              imageTag: "v1",
              imageRegistryId: "2",
              imagePullPolicy: "always",
              environmentVariables: [{ name: "A", value: "1" }],
              endpoints: [{ displayName: "cdn", cdn: { isSslEnabled: true, portMappings: [{ containerPort: 3000 }] } }],
            },
            {
              name: "cache",
              image: "registry.bunny.net/ab12/cache:v1",
              imageName: "cache",
              imageNamespace: "ab12",
              imageTag: "v1",
              imageRegistryId: "9808",
              imagePullPolicy: "always",
              entryPoint: { commandArray: ["redis-server"], argumentsArray: [] },
              environmentVariables: [],
              endpoints: [],
            },
          ],
        },
      },
    ]);
  });

  test("update: containers changed or added by name, variables kept, those not named left alone, one rollout", async () => {
    const api = mcApi({ containers: ["api", "legacy"] });
    await Effect.runPromise(
      updateApp(id, {
        containers: {
          api: { image: "ghcr.io/acme/api:v2", env: { B: "2" }, dockerfile: "Dockerfile" },
          worker: { image: "ghcr.io/acme/worker:v1" },
        },
        max: 5,
      }).pipe(Effect.provide(Layer.mergeAll(api.layer, registryInMemory({})))),
    );
    expect(api.writes.map((write) => write.command)).toEqual([
      "apps.containers.update",
      "apps.containers.set-env",
      "apps.containers.add",
      "apps.update",
      "apps.rollout",
    ]);
    expect(api.writes[0]?.body).toMatchObject({ image: "ghcr.io/acme/api:v2", imageRegistryId: "2" });
    expect(api.writes[1]?.body).toEqual({ PORT: "3000", B: "2" });
    expect(api.writes[2]?.body).toMatchObject({ name: "worker", image: "ghcr.io/acme/worker:v1" });
    expect(api.writes[3]?.body).toEqual({ autoScaling: { min: 1, max: 5 }, deploy: false });
  });

  test("update: nothing sent for a container that already matches", async () => {
    const api = mcApi();
    await Effect.runPromise(
      updateApp(id, { containers: { api: { image: "ghcr.io/acme/api:v1", env: { PORT: "3000" } } } }).pipe(
        Effect.provide(Layer.mergeAll(api.layer, registryInMemory({}))),
      ),
    );
    expect(api.writes.map((write) => write.command)).toEqual(["apps.rollout"]);
  });
});

describe("apps containers", () => {
  test("list: each container's image, registry, port and variable names", async () => {
    const listed = await Effect.runPromise(
      listContainers(id).pipe(Effect.provide(mcApi({ containers: ["api", "worker"] }).layer)),
    );
    expect(Schema.encodeSync(AppContainers)(listed)).toEqual([
      {
        id: "c_api",
        name: "api",
        image: "ghcr.io/acme/api:v1",
        registry: "2",
        port: 3000,
        host: "api-acme.b-cdn.net",
        variables: ["PORT"],
      },
      { id: "c_worker", name: "worker", image: "ghcr.io/acme/worker:v1", registry: "2", variables: ["PORT"] },
    ]);
  });

  test("add: the image as people write it, then a rollout; a name the app has is refused", async () => {
    const api = mcApi();
    const layer = Layer.mergeAll(api.layer, registryInMemory({}));
    await Effect.runPromise(
      addContainer(id, { name: "worker", image: "ghcr.io/acme/worker:v2", rollout: true }).pipe(Effect.provide(layer)),
    );
    expect(api.writes.map((write) => write.command)).toEqual(["apps.containers.add", "apps.rollout"]);
    expect(api.writes[0]?.body).toMatchObject({ name: "worker", imageTag: "v2", imageRegistryId: "2" });
    const again = await Effect.runPromiseExit(
      addContainer(id, { name: "api", image: "nginx", rollout: false }).pipe(Effect.provide(layer)),
    );
    expect(failureOf(again)).toMatchObject({ message: "shop already has a container api" });
  });
});
