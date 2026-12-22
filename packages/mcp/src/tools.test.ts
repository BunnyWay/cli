/**
 * The MCP tools over the in-memory `Api` and `Files` ports, with the local
 * ones unavailable and a fake probe: no transport, no HTTP, no key. What a connection lists, what it can call, and what reaches
 * the agent.
 */
import {
  accountInMemory,
  apiInMemory,
  Catalogue,
  filesInMemory,
  type MemoryAnswer,
  registryInMemory,
} from "@bunny.net/catalogue";
import {
  describeEntry,
  discovery,
  localUnavailable,
  type MemoryConnection,
  offers,
  probeInMemory,
  REMOTE_CAPABILITIES,
  vaultInMemory,
  WebFailed,
  type WebFake,
  type WebRequest,
  webInMemory,
} from "@bunny.net/domain";
import { MAX_TOOL_NAME } from "@bunny.net/ir";
import { Effect, Layer } from "effect";
import type { McpSchema } from "effect/ai";
import { describe, expect, test } from "vitest";
import { callTool, listTools, narrow, type Options } from "./tools.ts";

const storageZone = {
  Id: 42,
  Name: "assets",
  Region: "DE",
  ZoneTier: 0,
  Password: "zone-pass",
  ReadOnlyPassword: "zone-read-pass",
  StorageHostname: "storage.bunnycdn.com",
  ReplicationRegions: [],
  PullZones: [{ Id: 7, Name: "assets" }],
};

const pullZone = { Id: 7, Name: "assets", Enabled: true, OriginUrl: "https://example.com", Hostnames: [] };

const answers: Record<string, MemoryAnswer> = {
  "storage.zones.get 42": { value: storageZone },
  "pullzones.list": { value: [pullZone] },
  "pullzones.get 7": { value: pullZone },
};

/** Options over the fakes, and the keys (`command id`) each call reached the API with. */
const setup = (
  overrides: Partial<Options> = {},
  files = new Map<string, Uint8Array>(),
  web: (request: WebRequest, call: number) => WebFake = (request) =>
    new WebFailed({ url: request.url, reason: "no fake web API in MCP's tests" }),
) => {
  const keys: Array<string> = [];
  const ports = Layer.mergeAll(
    apiInMemory(answers, keys),
    filesInMemory(files),
    registryInMemory({ namespace: "acct", repositories: { "acct/web": ["v1", "v2"] } }),
    accountInMemory("acct"),
    localUnavailable("MCP's tests"),
    probeInMemory(() => undefined),
    webInMemory(web),
  );
  const options: Options = { mode: "agent", transport: "stdio", groups: [], readOnly: false, ports, ...overrides };

  return { options, keys };
};

const names = (options: Options) => listTools(options).map((tool) => tool.name);

const tool = (options: Options, name: string) => {
  const found = listTools(options).find((each) => each.name === name);
  if (!found) throw new Error(`${name} is not listed`);
  return found;
};

/** Call a tool and read what the agent gets back. */
const call = async (options: Options, name: string, payload: Record<string, unknown> = {}) => {
  const result = await Effect.runPromise(callTool(options, name, payload));
  const text = (result.content[0] as McpSchema.TextContent).text;
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {}

  return { isError: result.isError === true, text, body: body as Record<string, unknown> & Array<unknown> };
};

describe("tool listing per mode", () => {
  test("search lists only the search trio", () => {
    expect(names(setup({ mode: "search" }).options)).toEqual(["bunny_search", "bunny_describe", "bunny_run"]);
  });

  test("agent lists business-object actions, the overlay's picks and the trio, and nothing else", () => {
    const listed = names(setup().options);
    expect(listed).toEqual(expect.arrayContaining(["bunny_storage_zones_create", "bunny_scripts_status"]));
    expect(listed).toEqual(
      expect.arrayContaining(Catalogue.agentTools.map(({ id }) => `bunny_${id.replace(/[.-]/g, "_")}`)),
    );
    expect(listed.slice(-3)).toEqual(["bunny_search", "bunny_describe", "bunny_run"]);
    // An unpicked command waits for bunny_search; a local action is never a tool.
    expect(listed).not.toContain("bunny_dns_zones_create");
    expect(listed).not.toContain("bunny_sites_deploy");
  });

  test("all lists every command and action once, an action standing in for the command it replaces", () => {
    const tools = listTools(setup({ mode: "all" }).options);
    const listed = tools.map((each) => each.name);
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed).not.toContain("bunny_search");
    // `storage zones create` is the business object's, with its own schema, not the generated POST's.
    const create = tools.find((each) => each.name === "bunny_storage_zones_create");
    expect(Object.keys(create?.inputSchema.properties ?? {})).toContain("pullZone");
    expect(Object.keys(create?.inputSchema.properties ?? {})).not.toContain("body");
    expect(listed).toContain("bunny_pullzones_get");
    expect(listed).not.toContain("bunny_sites_deploy");
  });

  test("apps console (a terminal) and registry push (docker) are never tools; the registry's reads are", async () => {
    const listed = names(setup({ mode: "all" }).options);
    expect(listed).not.toContain("bunny_apps_console");
    expect(listed).not.toContain("bunny_registry_push");
    expect(listed).toEqual(
      expect.arrayContaining(["bunny_registry_list", "bunny_registry_tags", "bunny_apps_containers_list"]),
    );
    const tags = await call(setup({ mode: "all" }).options, "bunny_registry_tags", { repository: "web" });
    expect(JSON.parse(tags.text)).toEqual({ repository: "web", tags: ["v1", "v2"] });
  });

  test("a sandbox's shell and files (SSH) are never tools; making, listing, its variables and URLs are", () => {
    const listed = names(setup({ mode: "all" }).options);
    for (const remote of ["exec", "ssh", "files_list", "files_cp"])
      expect(listed).not.toContain(`bunny_sandbox_${remote}`);
    expect(listed).toEqual(
      expect.arrayContaining([
        "bunny_sandbox_create",
        "bunny_sandbox_list",
        "bunny_sandbox_delete",
        "bunny_sandbox_env_list",
        "bunny_sandbox_env_set",
        "bunny_sandbox_env_remove",
        "bunny_sandbox_url_add",
        "bunny_sandbox_url_list",
        "bunny_sandbox_url_remove",
      ]),
    );
  });

  test("every tool name fits MCP clients", () => {
    const long = names(setup({ mode: "all" }).options).filter((name) => name.length > MAX_TOOL_NAME);
    expect(long).toEqual([]);
  });

  test("a tool the connection doesn't list can't be called", async () => {
    const { options, keys } = setup();
    expect((await call(options, "bunny_dns_zones_get", { id: 1 })).text).toBe("Unknown tool bunny_dns_zones_get");
    const search = setup({ mode: "search" });
    expect((await call(search.options, "bunny_storage_zones_status", { id: 42 })).isError).toBe(true);
    expect((await call(setup({ mode: "all" }).options, "bunny_search", { query: "dns" })).isError).toBe(true);
    expect([...keys, ...search.keys]).toEqual([]);
  });
});

describe("groups and read-only narrow, never widen", () => {
  const base: Options = { mode: "all", transport: "http", groups: ["dns"], readOnly: false };
  const params = (query: string) => new URLSearchParams(query);

  test("groups keep a server's tools to those groups", () => {
    const listed = names(setup({ mode: "all", groups: ["dns"] }).options);
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.every((name) => name.startsWith("bunny_dns_"))).toBe(true);
  });

  test("read-only lists only tools that read, actions included", () => {
    const tools = listTools(setup({ mode: "all", readOnly: true }).options);
    expect(tools.every((each) => each.annotations?.readOnlyHint === true)).toBe(true);
    expect(tools.map((each) => each.name)).toContain("bunny_storage_zones_status");
    expect(tools.map((each) => each.name)).not.toContain("bunny_storage_zones_create");
  });

  test("a connection can ask for fewer groups, not others", () => {
    expect(narrow({ ...base, groups: [] }, params("groups=dns,pullzones")).groups).toEqual(["dns", "pullzones"]);
    expect(narrow({ ...base, groups: ["dns", "pullzones"] }, params("groups=dns,storage")).groups).toEqual(["dns"]);
    // Asking only for groups outside the ceiling leaves nothing, never everything.
    const outside = narrow(base, params("groups=pullzones"));
    expect(listTools(outside)).toEqual([]);
    expect(listTools({ ...outside, mode: "agent" }).map((each) => each.name)).toEqual([
      "bunny_search",
      "bunny_describe",
      "bunny_run",
    ]);
  });

  test("a connection can turn read-only on, never off, and can't reach `all` from a smaller mode", () => {
    expect(narrow({ ...base, readOnly: true }, params("readOnly=0")).readOnly).toBe(true);
    expect(narrow(base, params("readOnly=1")).readOnly).toBe(true);
    expect(narrow({ ...base, mode: "agent" }, params("mode=all")).mode).toBe("agent");
    expect(narrow(base, params("mode=search")).mode).toBe("search");
  });

  test("bunny_run refuses what the connection doesn't allow", async () => {
    const { options, keys } = setup({ mode: "search", readOnly: true });
    const write = await call(options, "bunny_run", { tool: "bunny_storage_zones_create", input: { name: "x" } });
    expect(write.isError).toBe(true);
    const outside = await call(setup({ mode: "search", groups: ["dns"] }).options, "bunny_run", {
      tool: "bunny_pullzones_list",
    });
    expect(outside.isError).toBe(true);
    expect(keys).toEqual([]);
  });
});

describe("secrets are withheld from results", () => {
  test("a generated command's secret fields", async () => {
    const { options } = setup({ mode: "all" });
    const result = await call(options, "bunny_storage_zones_get", { id: 42 });
    expect(result.isError).toBe(false);
    expect(result.body.Name).toBe("assets");
    expect(result.text).not.toContain("zone-pass");
    expect(result.text).not.toContain("zone-read-pass");
  });

  test("naming a secret field or asking for full returns it only when the server allows it", async () => {
    const asks = [{ fields: ["Name", "Password"] }, { full: true }];
    for (const ask of asks) {
      for (const overrides of [{}, { readOnly: true }]) {
        const { options } = setup({ mode: "search", ...overrides });
        const result = await call(options, "bunny_run", { tool: "bunny_storage_zones_get", input: { id: 42 }, ...ask });
        expect(result.body.Name).toBe("assets");
        expect(result.text).not.toContain("zone-pass");
      }
      const { options } = setup({ mode: "search", secretFields: true });
      const allowed = await call(options, "bunny_run", { tool: "bunny_storage_zones_get", input: { id: 42 }, ...ask });
      expect(allowed.text).toContain("zone-pass");
    }
  });

  test("an action's secrets", async () => {
    const { options, keys } = setup();
    const result = await call(options, "bunny_storage_zones_status", { id: 42 });
    expect(result.isError).toBe(false);
    expect(result.body).toMatchObject({ id: 42, name: "assets", connection: { password: "<withheld>" } });
    expect(result.text).not.toContain("zone-pass");
    expect(keys).toEqual(["storage.zones.get 42"]);
  });
});

describe("dryRun on actions", () => {
  test("plans the writes and sends none", async () => {
    const { options, keys } = setup();
    const result = await call(options, "bunny_storage_zones_create", {
      name: "assets",
      region: "DE",
      pullZone: true,
      dryRun: true,
    });
    expect(result.isError).toBe(false);
    expect(result.body.dryRun).toBe(true);
    expect((result.body.writes as Array<{ command: string }>).map((write) => write.command)).toEqual([
      "storage.zones.create",
      "pullzones.create",
    ]);
    expect(keys.filter((key) => key.startsWith("storage.zones.create") || key.startsWith("pullzones.create"))).toEqual(
      [],
    );
  });

  test("a file remove's plan says what it would delete, and deletes nothing", async () => {
    const store = new Map([["assets/img/a.svg", new TextEncoder().encode("<svg/>")]]);
    const { options } = setup({}, store);
    const result = await call(options, "bunny_storage_files_remove", { id: 42, path: "img/", dryRun: true });
    expect(result.isError, result.text).toBe(false);
    expect(result.body).toMatchObject({ dryRun: true, files: ["would delete assets/img/ and everything under it"] });
    expect(store.size).toBe(1);
  });

  test("storage files: list and remove are tools; upload and download touch local files, so aren't", () => {
    const listed = names(setup().options);
    expect(listed).toEqual(expect.arrayContaining(["bunny_storage_files_list", "bunny_storage_files_remove"]));
    expect(listed).not.toContain("bunny_storage_files_upload");
    expect(listed).not.toContain("bunny_storage_files_download");
  });

  test("only actions that change something take it", () => {
    const { options } = setup();
    expect(tool(options, "bunny_storage_zones_create").inputSchema.properties).toHaveProperty("dryRun");
    expect(tool(options, "bunny_storage_zones_status").inputSchema.properties).not.toHaveProperty("dryRun");
  });

  test("bad input fails before anything is read", async () => {
    const { options, keys } = setup();
    const result = await call(options, "bunny_storage_zones_status", { id: 0 });
    expect(result.isError).toBe(true);
    expect(result.body.error).toContain("isn't a valid storage zone id");
    expect(keys).toEqual([]);
  });
});

describe("search, describe and run cover business-object actions", () => {
  const { options } = setup({ mode: "search" });

  test("bunny_search finds actions next to commands", async () => {
    const hits = (await call(options, "bunny_search", { query: "create site" })).body as Array<{ tool: string }>;
    expect(hits[0]?.tool).toBe("bunny_sites_create");
    const storage = (await call(options, "bunny_search", { query: "create storage zone" })).body as Array<{
      tool: string;
    }>;
    // Once: the action, not also the generated command it replaces.
    expect(storage.filter((hit) => hit.tool === "bunny_storage_zones_create")).toHaveLength(1);
  });

  test("bunny_search leaves out what MCP can't run, and what the connection can't reach", async () => {
    const deploy = (await call(options, "bunny_search", { query: "deploy site" })).body as Array<{ tool: string }>;
    expect(deploy.map((hit) => hit.tool)).not.toContain("bunny_sites_deploy");
    const readOnly = setup({ mode: "search", readOnly: true }).options;
    const hits = (await call(readOnly, "bunny_search", { query: "create storage zone" })).body as Array<{
      readOnly: boolean;
    }>;
    expect(hits.every((hit) => hit.readOnly)).toBe(true);
  });

  test("bunny_describe gives an action the schema its tool takes, its output and what it replaces", async () => {
    const described = (await call(options, "bunny_describe", { tool: "bunny_storage_zones_create" })).body;
    expect(described).toMatchObject({
      tool: "bunny_storage_zones_create",
      readOnly: false,
      destructive: false,
      replaces: "storage.zones.create",
    });
    expect(described.inputSchema).toEqual(tool(setup().options, "bunny_storage_zones_create").inputSchema);
    expect(described.output).toMatchObject({ type: "object" });
    expect((await call(options, "bunny_describe", { tool: "bunny_sites_deploy" })).isError).toBe(true);
  });

  test("bunny_run runs an action and a command", async () => {
    const { options: search, keys } = setup({ mode: "search" });
    const status = await call(search, "bunny_run", { tool: "bunny_storage_zones_status", input: { id: 42 } });
    expect(status.body).toMatchObject({ id: 42, connection: { password: "<withheld>" } });
    const list = await call(search, "bunny_run", { tool: "bunny_pullzones_list", fields: ["Id", "Name"] });
    expect(list.body).toEqual([{ Id: 7, Name: "assets" }]);
    const plan = await call(search, "bunny_run", {
      tool: "bunny_storage_zones_create",
      input: { name: "assets", region: "DE", pullZone: false, dryRun: true },
    });
    expect(plan.body.dryRun).toBe(true);
    expect(keys).toEqual(["storage.zones.get 42", "pullzones.list"]);
  });

  test("bunny_run checks a command's input before reaching the API", async () => {
    const { options: search, keys } = setup({ mode: "search" });
    const result = await call(search, "bunny_run", { tool: "bunny_pullzones_get", input: { id: 0 } });
    expect(result.isError).toBe(true);
    expect(keys).toEqual([]);
  });
});

describe("settings groups", () => {
  test("agent mode leaves them to bunny_search; all mode lists each action", () => {
    const agent = names(setup().options);
    expect(agent.filter((name) => name.startsWith("bunny_pullzones_caching"))).toEqual([]);
    expect(agent).not.toContain("bunny_stream_libraries_security_tokens_enable");
    expect(names(setup({ mode: "all" }).options)).toEqual(
      expect.arrayContaining([
        "bunny_pullzones_caching_status",
        "bunny_pullzones_caching_enable",
        "bunny_pullzones_caching_disable",
        "bunny_pullzones_caching_set",
        "bunny_pullzones_limits_status",
        "bunny_pullzones_limits_set",
      ]),
    );
    // A group of values only has nothing to turn on or off.
    expect(names(setup({ mode: "all" }).options)).not.toContain("bunny_pullzones_limits_enable");
  });

  test("a set tool's properties are typed from the spec: numbers, lists, an enum's names", () => {
    const all = setup({ mode: "all" }).options;
    const limits = tool(all, "bunny_pullzones_limits_set").inputSchema.properties as Record<string, { type?: string }>;
    expect(limits["rate-after"]?.type).toBe("number");
    expect(limits.burst?.type).toBe("integer");
    const logging = tool(all, "bunny_pullzones_logging_set").inputSchema.properties as Record<
      string,
      { enum?: Array<string> }
    >;
    expect(logging.format?.enum).toEqual(["Plain", "JSON"]);
    const cors = tool(all, "bunny_pullzones_cors_set").inputSchema.properties as Record<string, { type?: string }>;
    expect(cors.extensions?.type).toBe("array");
    expect(tool(all, "bunny_pullzones_caching_enable").inputSchema.properties).toHaveProperty("dryRun");
    expect(tool(all, "bunny_pullzones_caching_status").inputSchema.properties).not.toHaveProperty("dryRun");
  });

  test("bunny_search finds them, and bunny_run sets a value and reads the state back", async () => {
    const { options, keys } = setup({ mode: "search" });
    const hits = (await call(options, "bunny_search", { query: "pull zone origin shield" })).body as Array<{
      tool: string;
    }>;
    expect(hits.map((hit) => hit.tool)).toContain("bunny_pullzones_origin_shield_enable");
    const result = await call(options, "bunny_run", {
      tool: "bunny_pullzones_limits_set",
      input: { id: 7, burst: 20, dryRun: true },
    });
    expect(result.isError).toBe(false);
    expect((result.body.writes as Array<{ body: unknown }>)[0]?.body).toEqual({ BurstSize: 20 });
    // The dry run reads the zone's state, and never sends the update.
    expect(keys).toEqual(["pullzones.get 7"]);
  });
});

describe("destructive hints", () => {
  const all = setup({ mode: "all" }).options;
  const hint = (name: string) => tool(all, name).annotations?.destructiveHint;

  test("deletes, overlay-marked resets and destructive actions are marked; reads and plain writes aren't", () => {
    expect(hint("bunny_pullzones_delete")).toBe(true);
    expect(hint("bunny_storage_zones_reset_password")).toBe(true);
    expect(hint("bunny_stream_libraries_reset_api_key")).toBe(true);
    expect(hint("bunny_scripts_rotate_deployment_key")).toBe(true);
    expect(hint("bunny_stream_libraries_security_tokens_rotate")).toBe(true);
    expect(hint("bunny_pullzones_list")).toBe(false);
    expect(hint("bunny_dns_records_add")).toBe(false);
    expect(hint("bunny_storage_zones_create")).toBe(false);
  });

  test("search and describe say so too", async () => {
    const search = setup({ mode: "search" }).options;
    const hits = (await call(search, "bunny_search", { query: "reset storage password" })).body as Array<{
      tool: string;
      destructive: boolean;
    }>;
    expect(hits.find((hit) => hit.tool === "bunny_storage_zones_reset_password")?.destructive).toBe(true);
    const described = (await call(search, "bunny_describe", { tool: "bunny_stream_libraries_security_tokens_rotate" }))
      .body;
    expect(described.destructive).toBe(true);
  });
});

describe("credentials", () => {
  test("over HTTP without ports, a call with no key fails before reaching the API", async () => {
    const options: Options = { mode: "search", transport: "http", groups: [], readOnly: false };
    const result = await call(options, "bunny_run", { tool: "bunny_pullzones_list" });
    expect(result.isError).toBe(true);
    expect(result.body.error).toContain("AccessKey");
  });
});

describe("local capabilities", () => {
  test("MCP offers what any server has (probing a public URL, calling a web API), nothing of this machine", () => {
    expect(REMOTE_CAPABILITIES).toEqual(["probe", "web"]);
  });

  test("an action is a tool exactly when MCP offers everything it needs and it takes no secret", () => {
    const listed = names(setup({ mode: "all" }).options);
    const offered = new Set(REMOTE_CAPABILITIES);
    for (const entry of discovery.actions) {
      const secret = entry.action.fields.some((field) => field.secret === true);
      expect(listed.includes(entry.tool), entry.tool).toBe(offers(offered, entry.action) && !secret);
    }
    expect(listed).not.toContain("bunny_sites_deploy");
    expect(listed).toContain("bunny_sites_create");
    // Edge Scripts: the code is a local file, and .env is this machine's, so those stay with the CLI.
    for (const tool of [
      "bunny_scripts_deploy",
      "bunny_scripts_init",
      "bunny_scripts_env_pull",
      "bunny_scripts_env_push",
    ]) {
      expect(listed).not.toContain(tool);
    }
    expect(listed).toContain("bunny_scripts_status");
    // Builds and CI files are this machine's; deploys, domains (waited for by probing) and one variable aren't.
    for (const tool of ["bunny_sites_build", "bunny_sites_ci_init"]) expect(listed).not.toContain(tool);
    for (const tool of [
      "bunny_sites_deployments_publish",
      "bunny_sites_deployments_prune",
      "bunny_sites_domains_add",
      "bunny_sites_delete",
      "bunny_scripts_env_set",
      "bunny_scripts_domains_add",
    ]) {
      expect(listed).toContain(tool);
    }
    // A database's rows: no tool reads or changes them, so an agent never sees customer data or runs SQL.
    for (const tool of [
      "bunny_db_shell",
      "bunny_db_migrations_create",
      "bunny_db_migrations_list",
      "bunny_db_migrations_apply",
    ]) {
      expect(listed).not.toContain(tool);
    }
    expect(listed).toContain("bunny_db_status");
    // Magic Containers: building and pushing runs docker here; showing an app is a tool.
    expect(listed).not.toContain("bunny_apps_deploy");
    expect(listed).toContain("bunny_apps_show");
    // Stream: an upload reads a local file. An import reads a connection saved on the person's machine,
    // which a remote server doesn't have; saving one takes the credentials, so it's the CLI's everywhere.
    expect(listed).not.toContain("bunny_stream_videos_upload");
    for (const tool of [
      "bunny_stream_import_start",
      "bunny_stream_import_preview",
      "bunny_stream_import_connect",
      "bunny_stream_import_connections_list",
      "bunny_stream_import_connections_remove",
    ]) {
      expect(listed).not.toContain(tool);
    }
    expect(listed).toContain("bunny_stream_import_status");
    expect(listed).toContain("bunny_stream_import_sources");
    expect(listed).toContain("bunny_stream_videos_transcribe");
    // An embed URL is signed where the key is read, and only the URL comes back; replicas are API calls.
    expect(listed).toContain("bunny_stream_videos_embed");
    expect(listed).toContain("bunny_stream_libraries_replication_regions_add");
    // Live streams are generated, so they're tools like any command.
    expect(listed).toContain("bunny_stream_live_create");
    // A quickstart's token only ever goes to this machine's .env, so it's the CLI's.
    expect(listed).not.toContain("bunny_db_quickstart");
    // `bunny api` is the CLI's: a raw request would skip groups, hidden operations and secret shaping.
    expect(listed.filter((tool) => tool === "bunny_api" || tool.startsWith("bunny_api_raw"))).toEqual([]);
  });

  test("`bunny schema` says an action taking a secret is CLI only, even where the vault is offered", () => {
    const entry = discovery.find("stream import connect");
    if (!entry) throw new Error("stream import connect isn't discovered");
    for (const offered of [new Set<never>(), new Set(["vault" as const])]) {
      expect(describeEntry(entry, { offered })).toMatchObject({
        cliOnly: expect.stringContaining("that would pass through the agent's model"),
      });
      expect(describeEntry(entry, { offered })).not.toHaveProperty("tool");
    }
    const start = discovery.find("stream import start");
    if (!start) throw new Error("stream import start isn't discovered");
    expect(describeEntry(start)).toMatchObject({
      cliOnly:
        "It needs vault on this machine, so only `bunny mcp` running on this machine (stdio) offers it as a tool",
    });
    expect(describeEntry(start, { offered: new Set(["vault"]) })).toMatchObject({ tool: "bunny_stream_import_start" });
  });

  test("`bunny schema` says why an action needing this machine is CLI only", () => {
    const entry = discovery.find("sites deploy");
    if (!entry) throw new Error("sites deploy isn't discovered");
    expect(describeEntry(entry)).toMatchObject({
      cliOnly: "It needs local-files, process, git, workspace on this machine, so it isn't an MCP tool",
    });
    const shell = discovery.find("db shell");
    if (!shell) throw new Error("db shell isn't discovered");
    expect(describeEntry(shell)).toMatchObject({
      cliOnly: "It needs workspace on this machine and sql on a database's rows, so it isn't an MCP tool",
    });
  });
});

describe("ids by name", () => {
  test("a command's id takes a name, and its tool says so", async () => {
    const { options, keys } = setup({ mode: "all" });
    const schema = tool(options, "bunny_pullzones_get").inputSchema.properties as Record<string, unknown>;
    expect(schema.id).toEqual({
      anyOf: [{ type: "integer" }, { type: "string" }],
      description: "The pull zone's id, or its Name. The ID of the Pull Zone that should be returned",
    });
    const result = await call(options, "bunny_pullzones_get", { id: "assets", fields: ["Id", "Name"] });
    expect(result.body).toEqual({ Id: 7, Name: "assets" });
    expect(keys).toEqual(["pullzones.list", "pullzones.get 7"]);
  });

  test("bunny_run and an action's id take one too; a name nothing has is an error with a hint", async () => {
    const { options, keys } = setup({ mode: "search" });
    const status = await call(options, "bunny_run", { tool: "bunny_pullzones_status", input: { id: "assets" } });
    expect(status.isError, status.text).toBe(false);
    expect(status.body).toMatchObject({ id: 7, name: "assets" });
    const missing = await call(options, "bunny_run", { tool: "bunny_pullzones_get", input: { id: "nope" } });
    expect(missing.isError).toBe(true);
    expect(missing.body).toEqual({
      error: 'No pull zone named "nope"',
      hint: "Run `bunny pullzones list` to see them, or pass the pull zone's id.",
    });
    expect(keys.filter((key) => key === "pullzones.list")).toHaveLength(2);
  });

  test("an action's tool documents it", () => {
    const { options } = setup();
    expect((tool(options, "bunny_pullzones_status").inputSchema.properties as Record<string, unknown>).id).toEqual({
      anyOf: [{ type: "integer" }, { type: "string" }],
      description: "The pull zone's id, or its Name",
    });
  });
});

describe("connections saved on the person's machine (vault)", () => {
  const CONNECTION_TOOLS = [
    "bunny_stream_import_start",
    "bunny_stream_import_preview",
    "bunny_stream_import_connections_list",
    "bunny_stream_import_connections_remove",
  ];
  const saved = () =>
    new Map<string, MemoryConnection>([
      ["vimeo:work", { values: { vimeoToken: "vimeo-secret-token" }, savedAt: "2026-12-01T00:00:00.000Z" }],
    ]);
  /** A Vimeo account with two videos, one in a folder; and what each request carried. */
  const vimeo =
    (seen: Array<string>) =>
    (request: WebRequest): WebFake => {
      seen.push(request.headers?.Authorization ?? "");
      const path = new URL(request.url).pathname;
      const page = (data: ReadonlyArray<object>) => ({ json: { data, paging: { next: null } } });
      if (path === "/me/projects") return page([{ uri: "/users/1/projects/9", name: "Talks" }]);
      if (path === "/me/projects/9/videos") return page([{ uri: "/videos/100", name: "Keynote", duration: 600 }]);
      if (path === "/me/videos") {
        return page([
          { uri: "/videos/100", name: "Keynote", duration: 600 },
          { uri: "/videos/200", name: "Outtakes", duration: 60 },
        ]);
      }
      return { status: 404, json: {} };
    };

  test("a remote server (HTTP, the Edge Script) offers none of them", () => {
    const listed = names(setup({ mode: "all", transport: "http" }).options);
    for (const tool of CONNECTION_TOOLS) expect(listed).not.toContain(tool);
  });

  test("the stdio server's host offers the vault: imports name a connection, and saving one stays the CLI's", () => {
    const local = { vault: vaultInMemory(saved()) };
    for (const mode of ["all", "agent"] as const) {
      const listed = names(setup({ mode, local }).options);
      for (const tool of CONNECTION_TOOLS) expect(listed, `${mode}: ${tool}`).toContain(tool);
      expect(listed).not.toContain("bunny_stream_import_connect");
      // Nothing else of this machine comes with it.
      expect(listed).not.toContain("bunny_stream_videos_upload");
      expect(listed).not.toContain("bunny_sites_deploy");
    }
    const start = tool(setup({ local }).options, "bunny_stream_import_start");
    const properties = start.inputSchema.properties as Record<string, { pattern?: string }>;
    expect(Object.keys(properties)).toContain("connection");
    expect(Object.keys(properties).some((key) => /token|secret|key/i.test(key))).toBe(false);
  });

  test("preview reads the source through a saved connection and returns no credential", async () => {
    const seen: Array<string> = [];
    const { options } = setup({ local: { vault: vaultInMemory(saved()) } }, undefined, vimeo(seen));
    const result = await call(options, "bunny_stream_import_preview", { connection: "vimeo:work" });
    expect(result.isError, result.text).toBe(false);
    expect(result.body).toMatchObject({
      source: "vimeo",
      connection: "vimeo:work",
      total: { videos: 2, seconds: 660, timed: 2 },
      folders: [{ id: "9", name: "Talks", videos: 1 }],
    });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((header) => header === "Bearer vimeo-secret-token")).toBe(true);
    expect(result.text).not.toContain("vimeo-secret-token");
  });

  test("listing shows no value, a missing connection says how to save one, and a remote server can't call them", async () => {
    const vault = saved();
    const { options } = setup({ local: { vault: vaultInMemory(vault) } });
    const listed = await call(options, "bunny_stream_import_connections_list");
    expect(listed.body).toEqual({
      connections: [
        {
          source: "vimeo",
          name: "work",
          connection: "vimeo:work",
          savedAt: "2026-12-01T00:00:00.000Z",
          store: "memory",
        },
      ],
    });
    expect(listed.text).not.toContain("vimeo-secret-token");
    const missing = await call(options, "bunny_stream_import_preview", { connection: "vimeo:home" });
    expect(missing.isError).toBe(true);
    expect(missing.body).toMatchObject({ error: "There's no saved connection vimeo:home" });
    // Planned, a removal changes nothing.
    const planned = await call(options, "bunny_stream_import_connections_remove", {
      connection: "vimeo:work",
      dryRun: true,
    });
    expect(planned.body).toMatchObject({
      dryRun: true,
      local: ["would remove the connection vimeo:work from this machine"],
    });
    expect(vault.size).toBe(1);

    const remote = setup({ mode: "search", transport: "http" }).options;
    const refused = await call(remote, "bunny_run", {
      tool: "bunny_stream_import_preview",
      input: { connection: "vimeo:work" },
    });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("Unknown tool");
  });
});
