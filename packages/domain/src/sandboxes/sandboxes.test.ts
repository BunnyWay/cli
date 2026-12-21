/**
 * Sandboxes over the in-memory `Api` and `Remote` adapters: no HTTP, no SSH.
 * What a sandbox is made of comes from the IR, as the handlers get it.
 */
import { type ApiCall, ApiRejected, apiFake, type Invocation } from "@bunny.net/catalogue";
import { ir } from "@bunny.net/ir/data";
import { Effect, Exit, Layer, Schema } from "effect";
import { describe, expect, test } from "vitest";
import {
  type LocalPlan,
  Planning,
  RemoteFailed,
  remoteInMemory,
  remoteLog,
  remotePlanning,
} from "../kernel/ports/index.ts";
import { instantClock } from "../kernel/testing.ts";
import {
  addSandboxUrl,
  copySandboxFile,
  createSandbox,
  deleteSandbox,
  execInSandbox,
  inWorkplace,
  listSandboxes,
  listSandboxFiles,
  listSandboxUrls,
  parsePairs,
  readSandboxEnv,
  remoteRef,
  removeSandboxEnv,
  removeSandboxUrl,
  Sandbox,
  SandboxArgs,
  setSandboxEnv,
  TIMED_OUT,
} from "./index.ts";

const spec = Schema.decodeUnknownSync(SandboxArgs)(
  ir.objects.find((object) => object.path.join(" ") === "sandbox")?.actions.find((action) => action.name === "create")
    ?.args,
).sandbox;

const TOKEN = "s3cr3t-agent-token";

const agent = (endpoints: ReadonlyArray<unknown> = [], variables: Record<string, string> = {}) => ({
  id: "c_agent",
  name: "agent",
  image: "bunnyway/sandbox-agent:latest",
  endpoints,
  environmentVariables: Object.entries({ AGENT_TOKEN: TOKEN, ...variables }).map(([name, value]) => ({ name, value })),
});

const anycast = { id: "e_ssh", displayName: "ssh", type: "anycast", publicHost: "203.0.113.7", portMappings: [] };

const sandboxApp = (status = "active", endpoints: ReadonlyArray<unknown> = [anycast], variables = {}) => ({
  id: "app_9",
  name: "sandbox-dev",
  status,
  runtimeType: "shared",
  regionSettings: { allowedRegionIds: ["AMS"], requiredRegionIds: ["AMS"] },
  containerTemplates: [agent(endpoints, variables)],
});

const endpoint = (id: string, displayName: string, port: number, publicHost = "", type = "cdn") => ({
  id,
  displayName,
  type,
  publicHost,
  isSslEnabled: false,
  pullZoneId: "1",
  containerName: "agent",
  containerId: "c_agent",
  portMappings: [{ containerPort: port, exposedPort: 80, protocols: ["tcp"] }],
});

/** An account with a page of apps, then another, and a sandbox among them. */
const account = (
  options: { app?: () => unknown; endpoints?: () => ReadonlyArray<unknown>; sandbox?: boolean } = {},
) => {
  const calls: Array<ApiCall> = [];
  const layer = apiFake((command: string, invocation: Invocation) => {
    switch (command) {
      case "apps.list":
        return Effect.succeed(
          invocation.params.nextCursor === "p2"
            ? { items: options.sandbox === false ? [] : [{ id: "app_9", name: "sandbox-dev", status: "active" }] }
            : { items: [{ id: "app_1", name: "shop", status: "active" }], cursor: "p2" },
        );
      case "apps.get":
        return Effect.succeed(options.app?.() ?? sandboxApp());
      case "apps.create":
        return Effect.succeed({ ...sandboxApp("progressing", []), name: "sandbox-new", id: "app_10" });
      case "apps.endpoints.list":
        return Effect.succeed({ items: options.endpoints?.() ?? [] });
      case "apps.endpoints.add":
        return Effect.succeed(endpoint("e_new", "port-3000", 3000));
      case "apps.containers.set-env":
      case "apps.delete":
      case "apps.endpoints.remove":
        return Effect.succeed({});
      default:
        return Effect.fail(new ApiRejected({ operation: command, status: 404, reason: "Not found" }));
    }
  }, calls);
  return { layer, calls, of: (command: string) => calls.filter((call) => call.command === command) };
};

const failureOf = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? (exit.cause.reasons[0] as { error?: unknown } | undefined)?.error : undefined;

describe("what a sandbox is made of, and how it's named", () => {
  test("comes from the overlay through the IR: the agent image, its volume and SSH port", () => {
    expect(spec).toMatchObject({
      prefix: "sandbox-",
      image: { registryId: "1156", namespace: "bunnyway", name: "sandbox-agent", tag: "latest" },
      workplace: "/workplace",
      sshPort: 8023,
      tokenVariable: "AGENT_TOKEN",
    });
  });

  test("<sandbox>:<path> is in a sandbox; paths here, ~ and dotted names aren't", () => {
    expect(remoteRef("dev:src/app.js")).toEqual({ sandbox: "dev", path: "src/app.js" });
    expect(remoteRef("dev:/etc/hosts")).toEqual({ sandbox: "dev", path: "/etc/hosts" });
    for (const local of ["./dev:x", "app.js", "~/x:y", "a.b:c", "dev:", ":x", "C:\\x"]) {
      expect(remoteRef(local), local).toBeUndefined();
    }
  });

  test("a relative path is in /workplace; a trailing / is kept", () => {
    expect(inWorkplace(".", "/workplace")).toBe("/workplace");
    expect(inWorkplace("./src/", "/workplace")).toBe("/workplace/src/");
    expect(inWorkplace("/tmp/x", "/workplace")).toBe("/tmp/x");
  });

  test("NAME=value pairs, a value keeping its own =", () => {
    expect(parsePairs(["A=1", "URL=x?a=b", "EMPTY="])).toEqual({ variables: { A: "1", URL: "x?a=b", EMPTY: "" } });
    expect(parsePairs(["=1"])).toHaveProperty("problem");
    expect(parsePairs(["NOEQUALS"])).toHaveProperty("problem");
  });
});

describe("making, listing and deleting sandboxes", () => {
  test("create: one app with the agent image, its volume, the SSH endpoint and a new token; waits for the address", async () => {
    let reads = 0;
    const api = account({ sandbox: false, app: () => (++reads < 3 ? sandboxApp("progressing", []) : sandboxApp()) });
    const clock = instantClock();
    const made = await Effect.runPromise(
      createSandbox(spec, { name: "new", region: "NY", disk: 20, env: { NODE_ENV: "dev" } }).pipe(
        Effect.provide(api.layer),
        clock.provide,
      ),
    );
    const body = api.of("apps.create")[0]?.invocation.body as {
      name: string;
      volumes: unknown;
      regionSettings: unknown;
      containerTemplates: Array<{ environmentVariables: Array<{ name: string; value: string }> } & object>;
    };
    expect(body.name).toBe("sandbox-new");
    expect(body.volumes).toEqual([{ name: "workplace", size: 20 }]);
    expect(body.regionSettings).toEqual({ allowedRegionIds: ["NY"], requiredRegionIds: ["NY"] });
    const container = body.containerTemplates[0];
    expect(container).toMatchObject({
      name: "agent",
      imageRegistryId: "1156",
      imageNamespace: "bunnyway",
      imageName: "sandbox-agent",
      volumeMounts: [{ name: "workplace", mountPath: "/workplace" }],
      endpoints: [
        {
          displayName: "ssh",
          anycast: { type: "iPv4", portMappings: [{ containerPort: 8023, exposedPort: 8023, protocols: ["tcp"] }] },
        },
      ],
    });
    const [token, ...rest] = container?.environmentVariables ?? [];
    expect(token?.name).toBe("AGENT_TOKEN");
    expect(token?.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(rest).toEqual([{ name: "NODE_ENV", value: "dev" }]);

    // Shown: where to reach it, never the token.
    const shown = Schema.encodeSync(Sandbox)(made);
    expect(shown).toMatchObject({ name: "dev", id: "app_9", ssh: "203.0.113.7:8023", region: "AMS" });
    expect(JSON.stringify(shown)).not.toContain(token?.value);
    expect(reads).toBe(3);
  });

  test("create refuses a name in use, and AGENT_TOKEN among the variables", async () => {
    const taken = await Effect.runPromiseExit(
      createSandbox(spec, { name: "dev", region: "AMS", disk: 10 }).pipe(Effect.provide(account().layer)),
    );
    expect(String(failureOf(taken))).toContain("named dev already");
    const api = account({ sandbox: false });
    const reserved = await Effect.runPromiseExit(
      createSandbox(spec, { name: "new", region: "AMS", disk: 10, env: { AGENT_TOKEN: "mine" } }).pipe(
        Effect.provide(api.layer),
      ),
    );
    expect(String(failureOf(reserved))).toContain("AGENT_TOKEN");
    expect(api.of("apps.create")).toEqual([]);
  });

  test("a sandbox that fails to start is deleted, not left to pay for", async () => {
    const api = account({ sandbox: false, app: () => sandboxApp("failing", []) });
    const exit = await Effect.runPromiseExit(
      createSandbox(spec, { name: "new", region: "AMS", disk: 10 }).pipe(
        Effect.provide(api.layer),
        instantClock().provide,
      ),
    );
    expect(String(failureOf(exit))).toContain("failing; it was deleted");
    expect(api.of("apps.delete").map((call) => call.invocation.params.appId)).toEqual(["app_10"]);
  });

  test("list: every page of the account's apps, the sandboxes among them by name", async () => {
    const listed = await Effect.runPromise(listSandboxes(spec).pipe(Effect.provide(account().layer)));
    expect(listed).toEqual([{ name: "dev", id: "app_9", status: "active" }]);
  });

  test("delete: the app found by name; a name that isn't one says so", async () => {
    const api = account();
    await Effect.runPromise(deleteSandbox(spec, { name: "dev" }).pipe(Effect.provide(api.layer)));
    expect(api.of("apps.delete").map((call) => call.invocation.params.appId)).toEqual(["app_9"]);
    const exit = await Effect.runPromiseExit(deleteSandbox(spec, { name: "nope" }).pipe(Effect.provide(api.layer)));
    expect(failureOf(exit)).toMatchObject({ message: "No sandbox named nope" });
  });
});

describe("a sandbox's shell and files, through the Remote port", () => {
  const remote = (script: Parameters<typeof remoteInMemory>[0] = {}) => {
    const log = remoteLog();
    return { log, layer: Layer.merge(account().layer, remoteInMemory(script, log)) };
  };

  test("exec: the words, in /workplace (or --cwd within it), its exit code and output back", async () => {
    const { log, layer } = remote({ answer: () => ({ exitCode: 3, stdout: "hi\n" }) });
    const ran = await Effect.runPromise(
      execInSandbox(spec, { name: "dev", command: ["sh", "-c", "echo hi; exit 3"], cwd: "src" }).pipe(
        Effect.provide(layer),
      ),
    );
    expect(ran).toMatchObject({ exitCode: 3, stdout: "hi\n", cwd: "/workplace/src" });
    expect(log.commands).toEqual([
      { app: "app_9", sandbox: "dev", command: ["sh", "-c", "echo hi; exit 3"], cwd: "/workplace/src", env: {} },
    ]);
  });

  test("exec past --time-limit: stopped (the command interrupted) and exit 124", async () => {
    const { log, layer } = remote({ hang: () => true });
    const ran = await Effect.runPromise(
      execInSandbox(spec, { name: "dev", command: ["sleep", "999"], cwd: "/workplace", limit: 5 }).pipe(
        Effect.provide(layer),
        instantClock().provide,
      ),
    );
    expect(ran).toMatchObject({ exitCode: TIMED_OUT, timedOut: true });
    expect(log.interrupted).toEqual(["sleep 999"]);
  });

  test("files list: <sandbox> is /workplace, <sandbox>:<path> that path; a missing directory says so", async () => {
    const { layer } = remote({
      files: new Map([["/workplace/src/app.js", new Uint8Array(12)]]),
      dirs: new Set(["/workplace", "/workplace/src"]),
    });
    const top = await Effect.runPromise(listSandboxFiles(spec, { target: "dev" }).pipe(Effect.provide(layer)));
    expect(top).toEqual({
      sandbox: "dev",
      path: "/workplace",
      entries: [{ name: "src", type: "directory", size: 0, mode: "755" }],
    });
    const src = await Effect.runPromise(listSandboxFiles(spec, { target: "dev:src" }).pipe(Effect.provide(layer)));
    expect(src.entries).toEqual([{ name: "app.js", type: "file", size: 12, mode: "644" }]);
    const missing = await Effect.runPromiseExit(
      listSandboxFiles(spec, { target: "dev:nope" }).pipe(Effect.provide(layer)),
    );
    expect(String(failureOf(missing))).toContain("no directory /workplace/nope");
  });

  test("files cp: up into a directory keeping the name, down to a path here; one end must be remote", async () => {
    const files = new Map<string, Uint8Array>([["/workplace/out.txt", new Uint8Array([1, 2])]]);
    const local = new Map([["./app.js", new Uint8Array([1, 2, 3])]]);
    const { layer } = remote({ files, local, dirs: new Set(["/workplace"]) });
    const up = await Effect.runPromise(
      copySandboxFile(spec, { source: "./app.js", destination: "dev:." }).pipe(Effect.provide(layer)),
    );
    expect(up).toEqual({ sandbox: "dev", direction: "up", from: "./app.js", to: "dev:/workplace/app.js", bytes: 3 });
    expect(files.has("/workplace/app.js")).toBe(true);
    const down = await Effect.runPromise(
      copySandboxFile(spec, { source: "dev:out.txt", destination: "copy.txt" }).pipe(Effect.provide(layer)),
    );
    expect(down).toMatchObject({ direction: "down", from: "dev:/workplace/out.txt", to: "copy.txt", bytes: 2 });
    expect(local.get("copy.txt")).toEqual(new Uint8Array([1, 2]));
    for (const [source, destination] of [
      ["a", "b"],
      ["dev:a", "dev:b"],
    ] as const) {
      const exit = await Effect.runPromiseExit(
        copySandboxFile(spec, { source, destination }).pipe(Effect.provide(layer)),
      );
      expect(String(failureOf(exit))).toMatch(/(Both ends are|Neither end is) in a sandbox/);
    }
  });

  test("a sandbox the adapter can't reach fails with its reason", async () => {
    const { layer } = remote({ refuse: new RemoteFailed({ reason: "Sandbox dev has no SSH address yet" }) });
    const exit = await Effect.runPromiseExit(
      execInSandbox(spec, { name: "dev", command: ["true"], cwd: "/workplace" }).pipe(Effect.provide(layer)),
    );
    expect(failureOf(exit)).toMatchObject({ _tag: "RemoteFailed", reason: "Sandbox dev has no SSH address yet" });
  });

  test("a dry run lists, and records commands and copies without making them", async () => {
    const plan: LocalPlan = { steps: [] };
    const log = remoteLog();
    const layer = Layer.merge(
      account().layer,
      remotePlanning(plan).pipe(Layer.provide(remoteInMemory({ local: new Map([["a", new Uint8Array(1)]]) }, log))),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* execInSandbox(spec, { name: "dev", command: ["rm", "-rf", "x"], cwd: "/workplace" });
        yield* copySandboxFile(spec, { source: "a", destination: "dev:b" });
        yield* listSandboxFiles(spec, { target: "dev" });
      }).pipe(Effect.provide(layer), Effect.provideService(Planning, plan)),
    );
    expect(plan.steps).toEqual(["would run `rm -rf x` in sandbox dev", "would copy a to dev:/workplace/b"]);
    expect(log.commands).toEqual([]);
  });
});

describe("a sandbox's variables and URLs", () => {
  const withVariables = () => account({ app: () => sandboxApp("active", [anycast], { NODE_ENV: "dev", DEBUG: "1" }) });

  test("list hides the agent token", async () => {
    const env = await Effect.runPromise(
      readSandboxEnv(spec, { name: "dev" }).pipe(Effect.provide(withVariables().layer)),
    );
    expect(env).toEqual({ sandbox: "dev", variables: { NODE_ENV: "dev", DEBUG: "1" } });
  });

  test("set merges and sends every variable back, the token unchanged; setting the token is refused", async () => {
    const api = withVariables();
    const env = await Effect.runPromise(
      setSandboxEnv(spec, { name: "dev", variables: ["DEBUG=0", "PORT=3000"] }).pipe(Effect.provide(api.layer)),
    );
    expect(env.variables).toEqual({ NODE_ENV: "dev", DEBUG: "0", PORT: "3000" });
    expect(api.of("apps.containers.set-env")[0]?.invocation).toMatchObject({
      params: { appId: "app_9", containerId: "c_agent" },
      body: { AGENT_TOKEN: TOKEN, NODE_ENV: "dev", DEBUG: "0", PORT: "3000" },
    });
    const refused = await Effect.runPromiseExit(
      setSandboxEnv(spec, { name: "dev", variables: ["AGENT_TOKEN=x"] }).pipe(Effect.provide(api.layer)),
    );
    expect(String(failureOf(refused))).toContain("can't be set or removed");
  });

  test("remove keeps the token; a name it doesn't have says so", async () => {
    const api = withVariables();
    const env = await Effect.runPromise(
      removeSandboxEnv(spec, { name: "dev", names: ["DEBUG"] }).pipe(Effect.provide(api.layer)),
    );
    expect(env.variables).toEqual({ NODE_ENV: "dev" });
    expect(api.of("apps.containers.set-env")[0]?.invocation.body).toEqual({ AGENT_TOKEN: TOKEN, NODE_ENV: "dev" });
    const missing = await Effect.runPromiseExit(
      removeSandboxEnv(spec, { name: "dev", names: ["NOPE"] }).pipe(Effect.provide(api.layer)),
    );
    expect(String(failureOf(missing))).toContain("no variable NOPE");
  });

  test("url list shows CDN endpoints, not the image's own", async () => {
    const api = account({
      endpoints: () => [
        endpoint("e_ssh", "ssh", 8023, "203.0.113.7", "anycast"),
        endpoint("e_api", "api", 8080, "api.b-cdn.net"),
        endpoint("e_1", "port-3000", 3000, "dev-3000.b-cdn.net"),
      ],
    });
    const urls = await Effect.runPromise(listSandboxUrls(spec, { name: "dev" }).pipe(Effect.provide(api.layer)));
    expect(urls).toEqual({
      sandbox: "dev",
      urls: [{ name: "port-3000", port: 3000, url: "http://dev-3000.b-cdn.net" }],
    });
  });

  test("url add: a CDN endpoint for the port, then waits for its host", async () => {
    let reads = 0;
    const api = account({
      endpoints: () =>
        ++reads < 3 ? [] : [endpoint("e_new", "port-3000", 3000, reads < 4 ? "" : "dev-3000.b-cdn.net")],
    });
    const urls = await Effect.runPromise(
      addSandboxUrl(spec, { name: "dev", port: 3000 }).pipe(Effect.provide(api.layer), instantClock().provide),
    );
    expect(api.of("apps.endpoints.add")[0]?.invocation).toMatchObject({
      params: { appId: "app_9", containerId: "c_agent" },
      body: {
        displayName: "port-3000",
        cdn: { isSslEnabled: false, portMappings: [{ containerPort: 3000, protocols: ["Tcp"] }] },
      },
    });
    expect(urls.urls).toEqual([{ name: "port-3000", port: 3000, url: "http://dev-3000.b-cdn.net" }]);
  });

  test("url remove: by name; the image's own can't be", async () => {
    const api = account({ endpoints: () => [endpoint("e_1", "port-3000", 3000, "x.b-cdn.net")] });
    const left = await Effect.runPromise(
      removeSandboxUrl(spec, { name: "dev", url: "port-3000" }).pipe(Effect.provide(api.layer)),
    );
    expect(left.urls).toEqual([]);
    expect(api.of("apps.endpoints.remove")[0]?.invocation.params).toEqual({ appId: "app_9", endpointId: "e_1" });
    const own = await Effect.runPromiseExit(
      removeSandboxUrl(spec, { name: "dev", url: "ssh" }).pipe(Effect.provide(api.layer)),
    );
    expect(String(failureOf(own))).toContain("sandbox's own endpoint");
  });
});
