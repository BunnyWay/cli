/**
 * `bunny scripts deploy`, `init` and `env`, end to end against the fake API
 * and the harness's fake machine (git clones from templates in the test,
 * programs answered by the test). Files are real, in a temporary directory:
 * the code uploaded, the template cloned, the project's `.env`.
 */
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { machineLog, type RunOptions, runCli } from "./testing/harness.ts";

const KEY = { BUNNYNET_API_KEY: "test-key" };

const script = {
  Id: 12,
  Name: "api",
  ScriptType: 1,
  CurrentReleaseId: 300,
  LastModified: "2026-12-01T10:00:00Z",
  DefaultHostname: "api-x1.bunny.run",
  LinkedPullZones: [{ Id: 77, PullZoneName: "api", DefaultHostname: "api-x1.bunny.run" }],
  EdgeScriptVariables: [
    { Id: 1, Name: "REGION", Required: true, DefaultValue: "eu" },
    { Id: 2, Name: "API_URL", Required: false, DefaultValue: "https://example.com/a b" },
  ],
};
const reads = {
  "scripts.get": { body: script },
  "pullzones.get": {
    body: {
      Id: 77,
      Hostnames: [{ Id: 1, Value: "api-x1.b-cdn.net", IsSystemHostname: true, HasCertificate: true, ForceSSL: false }],
    },
  },
  "scripts.secrets.list": { body: { Secrets: [{ Id: 1, Name: "STRIPE_KEY" }] } },
  "scripts.releases.active": { body: { Id: 300, DatePublished: "2026-12-02T09:30:00Z", Note: "Fix CORS" } },
} satisfies RunOptions["routes"];
const deploys = {
  "scripts.code.set": { status: 204 },
  "scripts.publish": { status: 204 },
} satisfies RunOptions["routes"];

let cwd: string;
let previous: string;
beforeEach(async () => {
  previous = process.cwd();
  cwd = await mkdtemp(join(tmpdir(), "bunny-scripts-"));
  process.chdir(cwd);
});
afterEach(() => {
  process.chdir(previous);
});

const commands = (result: { readonly requests: ReadonlyArray<{ readonly command: string }> }) =>
  result.requests.map(({ command }) => command);
const writes = (result: {
  readonly requests: ReadonlyArray<{
    readonly method: string;
    readonly command: string;
    readonly path?: string;
    readonly body?: unknown;
  }>;
}) => result.requests.filter((request) => request.method !== "GET");

describe("scripts deploy", () => {
  beforeEach(async () => {
    await mkdir(join(cwd, "dist"));
    await writeFile(join(cwd, "dist/index.js"), "export default { fetch: () => new Response('hi') }");
  });

  test("uploads the file and publishes it, as the released CLI does", async () => {
    const result = await runCli(["scripts", "deploy", "dist/index.js", "--id", "12"], {
      routes: { ...reads, ...deploys },
      env: KEY,
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(writes(result)).toEqual([
      {
        command: "scripts.code.set",
        method: "POST",
        path: "/compute/script/12/code",
        body: { Code: "export default { fetch: () => new Response('hi') }" },
      },
      expect.objectContaining({ command: "scripts.publish", body: { Note: "bunny scripts deploy" } }),
    ]);
    expect(JSON.parse(result.stdout)).toEqual({
      id: 12,
      name: "api",
      bytes: 50,
      published: true,
      url: "https://api-x1.b-cdn.net",
    });
  });

  test("in a project: the script and its file come from bunny.jsonc", async () => {
    await writeFile(
      join(cwd, "bunny.jsonc"),
      JSON.stringify({ version: "2026-12-15", name: "api", scripts: { api: { id: 12, entry: "dist/index.js" } } }),
    );
    const result = await runCli(["scripts", "deploy", "--no-publish"], {
      routes: { ...reads, ...deploys },
      env: KEY,
      terminal: { stderr: true },
    });
    expect(result.exit, result.stderr).toBe(0);
    expect(commands(result)).toContain("scripts.code.set");
    expect(commands(result)).not.toContain("scripts.publish");
    expect(result.stderr).toContain("Using dist/index.js (bunny.jsonc: scripts.api.entry)");
  });

  test("--dry-run reads the script and prints the upload and publish without sending them", async () => {
    const result = await runCli(["scripts", "deploy", "dist/index.js", "--id", "12", "--dry-run"], {
      routes: reads,
      env: KEY,
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(writes(result)).toEqual([]);
    const plan = JSON.parse(result.stdout);
    expect(plan.writes.map((write: { command: string }) => write.command)).toEqual([
      "scripts.code.set",
      "scripts.publish",
    ]);
    // Script code is withheld from plans as it is from --verbose.
    expect(JSON.stringify(plan)).not.toContain("new Response");
  });

  test("a file that isn't there fails before anything is sent", async () => {
    const result = await runCli(["scripts", "deploy", "dist/missing.js", "--id", "12"], { routes: reads, env: KEY });
    expect(result.exit).toBe(1);
    expect(result.requests).toEqual([]);
    expect(JSON.parse(result.stdout).error).toBe("--file: dist/missing.js doesn't exist");
  });

  test("bunny deploy and scripts deploy send the code the same way: upload, then publish", async () => {
    await writeFile(
      join(cwd, "bunny.jsonc"),
      JSON.stringify({ version: "2026-12-15", name: "api", scripts: { api: { id: 12, entry: "dist/index.js" } } }),
    );
    const result = await runCli(["deploy", "--force"], {
      routes: {
        ...reads,
        ...deploys,
        "scripts.code.get": { body: { Code: "old" } },
      },
      env: KEY,
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(writes(result).map((write) => write.command)).toEqual(["scripts.code.set", "scripts.publish"]);
  });
});

describe("scripts deploy with assets", () => {
  const zone = {
    Id: 5,
    Name: "api-assets",
    Region: "DE",
    StorageHostname: "storage.bunnycdn.com",
    Password: "pw",
    Deleted: false,
  };
  const assetRoutes = {
    ...reads,
    ...deploys,
    "storage.zones.list": { body: { Items: [] } },
    "storage.zones.create": { body: zone },
    "storage.zones.get": { body: zone },
    "pullzones.update": { status: 204 },
    "pullzones.edge-rules.upsert": { status: 204 },
  } satisfies RunOptions["routes"];

  beforeEach(async () => {
    await mkdir(join(cwd, "dist"));
    await mkdir(join(cwd, "public"));
    await writeFile(join(cwd, "dist/index.js"), "export default {}");
    await writeFile(join(cwd, "public/index.html"), "<h1>hi</h1>");
    await writeFile(join(cwd, "public/.env"), "SECRET=1");
    await writeFile(
      join(cwd, "bunny.jsonc"),
      JSON.stringify({
        version: "2026-12-15",
        name: "api",
        scripts: {
          api: { id: 12, entry: "dist/index.js", assets: { directory: "public", binding: "api-assets" } },
        },
      }),
    );
  });

  test("a first deploy stops before making anything, saying what --force would do", async () => {
    const storage = new Map<string, Uint8Array>();
    const result = await runCli(["scripts", "deploy"], { routes: assetRoutes, env: KEY, storage });
    expect(result.exit).toBe(1);
    expect(writes(result)).toEqual([]);
    const { error, hint } = JSON.parse(result.stdout);
    expect(error).toContain("This deploy needs a confirmation. It would:\n  create the storage zone api-assets");
    expect(hint).toBe("Pass --force to go ahead.");
  });

  test("--force: the zone, the marker and files, the pull zone, then the code, as the released CLI does", async () => {
    const storage = new Map<string, Uint8Array>();
    const result = await runCli(["scripts", "deploy", "--force"], { routes: assetRoutes, env: KEY, storage });
    expect(result.exit, result.stdout).toBe(0);
    expect(writes(result).map((write) => write.command)).toEqual([
      "storage.zones.create",
      "storage.files.put",
      "storage.files.put",
      "pullzones.update",
      "pullzones.edge-rules.upsert",
      "pullzones.edge-rules.upsert",
      "scripts.code.set",
      "scripts.publish",
    ]);
    expect(new TextDecoder().decode(storage.get("api-assets/.bunny/assets.json"))).toBe('{"version":1,"script":12}\n');
    // The dotfile stays behind.
    expect([...storage.keys()].sort()).toEqual(["api-assets/.bunny/assets.json", "api-assets/index.html"]);
    expect(JSON.parse(result.stdout).assets).toMatchObject({
      storageZone: { id: 5, name: "api-assets", created: true },
      uploaded: 1,
      removed: 0,
    });
  });

  test("bunny deploy syncs them on every deploy, its own --force covering what scripts deploy asks about", async () => {
    const storage = new Map<string, Uint8Array>();
    const routes = { ...assetRoutes, "scripts.code.get": { body: { Code: "export default {}" } } };
    const result = await runCli(["deploy", "--force"], { routes, env: KEY, storage, terminal: { stderr: true } });
    expect(result.exit, result.stderr).toBe(0);
    expect(result.stderr).toContain("assets.directory (sync)");
    expect(result.stderr).toContain("Assets: 1 uploaded, 0 removed, 0 unchanged.");
    // The code is unchanged, so only the assets are sent.
    expect(writes(result).map((write) => write.command)).toEqual([
      "storage.zones.create",
      "storage.files.put",
      "storage.files.put",
      "pullzones.update",
      "pullzones.edge-rules.upsert",
      "pullzones.edge-rules.upsert",
    ]);
  });

  test("--no-publish leaves the assets alone, as the released CLI's --skip-publish does", async () => {
    const result = await runCli(["scripts", "deploy", "--no-publish"], { routes: assetRoutes, env: KEY });
    expect(result.exit, result.stdout).toBe(0);
    expect(writes(result).map((write) => write.command)).toEqual(["scripts.code.set"]);
  });
});

describe("scripts env", () => {
  const linked = () =>
    writeFile(
      join(cwd, "bunny.jsonc"),
      JSON.stringify({ version: "2026-12-15", name: "api", scripts: { api: { id: 12 } } }),
    );

  test("pull writes the linked script's variables into .env, keeping other lines, readable by you only", async () => {
    await linked();
    await writeFile(join(cwd, ".env"), "# mine\nREGION=us\nOTHER=1\n", { mode: 0o644 });
    const result = await runCli(["scripts", "env", "pull"], { routes: reads, env: KEY });
    expect(result.exit, result.stdout).toBe(0);
    expect(await readFile(join(cwd, ".env"), "utf8")).toBe(
      '# mine\nREGION=eu\nOTHER=1\nAPI_URL="https://example.com/a b"\n',
    );
    expect((await stat(join(cwd, ".env"))).mode & 0o777).toBe(0o600);
    expect(JSON.parse(result.stdout)).toEqual({
      id: 12,
      name: "api",
      file: ".env",
      added: ["API_URL"],
      changed: ["REGION"],
      secretsLeftOut: ["STRIPE_KEY"],
    });
  });

  test("pull --dry-run reads the script and says it would write the file, without writing it", async () => {
    await linked();
    const result = await runCli(["scripts", "env", "pull", "--dry-run"], { routes: reads, env: KEY });
    expect(result.exit, result.stdout).toBe(0);
    expect(JSON.parse(result.stdout).local).toEqual(["would write .env (readable by you only)"]);
    await expect(stat(join(cwd, ".env"))).rejects.toThrow();
  });

  test("push sets variables and secrets by name, skips a name held as the other kind, never prints a value", async () => {
    await linked();
    await writeFile(
      join(cwd, ".env.production"),
      'region=eu-west\nDB_TOKEN="s3cret value"\nSTRIPE_KEY=sk_live\nAPI_URL=https://a\n',
    );
    const result = await runCli(["scripts", "env", "push", "--file", ".env.production", "--plain", "STRIPE_KEY"], {
      routes: {
        ...reads,
        "scripts.variables.set": { status: 200, body: {} },
        "scripts.secrets.set": { status: 200, body: {} },
      },
      env: KEY,
    });
    expect(result.exit, result.stdout).toBe(0);
    expect(writes(result).map((write) => [write.command, write.body])).toEqual([
      ["scripts.variables.set", { Name: "REGION", DefaultValue: "eu-west" }],
      ["scripts.secrets.set", { Name: "DB_TOKEN", Secret: "s3cret value" }],
      ["scripts.variables.set", { Name: "API_URL", DefaultValue: "https://a" }],
    ]);
    expect(JSON.parse(result.stdout).pushed).toEqual([
      { name: "REGION", secret: false, action: "updated" },
      { name: "DB_TOKEN", secret: true, action: "created" },
      { name: "STRIPE_KEY", secret: false, action: "skipped", reason: "it's a secret on the script" },
      { name: "API_URL", secret: false, action: "updated" },
    ]);
    expect(result.stdout).not.toContain("s3cret");
  });

  test("push --dry-run withholds secrets from the plan; bad names fail before anything is sent", async () => {
    await linked();
    await writeFile(join(cwd, ".env"), "DB_TOKEN=s3cret\n");
    const dry = await runCli(["scripts", "env", "push", "--dry-run"], { routes: reads, env: KEY });
    expect(dry.exit, dry.stdout).toBe(0);
    expect(writes(dry)).toEqual([]);
    expect(dry.stdout).not.toContain("s3cret");
    expect(JSON.parse(dry.stdout).writes[0].command).toBe("scripts.secrets.set");
    const both = await runCli(["scripts", "env", "push", "--secrets", "DB_TOKEN", "--plain", "db_token"], {
      routes: reads,
      env: KEY,
    });
    expect(JSON.parse(both.stdout).error).toBe("DB_TOKEN: name each in --secrets or --plain, not both");
    expect(both.requests).toEqual([]);
    const missing = await runCli(["scripts", "env", "push", "--only", "NOPE"], { routes: reads, env: KEY });
    expect(JSON.parse(missing.stdout).error).toBe("--only names NOPE, which .env doesn't set");
  });

  test("a name held in another case keeps it: the API's names are case-sensitive, so MODE would be a second one", async () => {
    await linked();
    await writeFile(join(cwd, ".env"), "Mode=live\n");
    const routes = {
      ...reads,
      "scripts.get": { body: { ...script, EdgeScriptVariables: [{ Id: 5, Name: "Mode", DefaultValue: "old" }] } },
      "scripts.variables.set": { status: 204 },
    };
    const run = (...args: ReadonlyArray<string>) => runCli(["scripts", "env", ...args], { routes, env: KEY });

    const set = await run("set", "mode", "live");
    expect(set.exit, set.stdout + set.stderr).toBe(0);
    expect(writes(set).map((write) => write.body)).toEqual([{ Name: "Mode", DefaultValue: "live" }]);
    expect(JSON.parse(set.stdout).variables).toContainEqual({ name: "Mode", value: "live" });
    const push = await run("push");
    expect(writes(push).map((write) => write.body)).toEqual([{ Name: "Mode", DefaultValue: "live" }]);
    expect(JSON.parse(push.stdout).pushed).toEqual([{ name: "Mode", secret: false, action: "updated" }]);
  });

  test("names held twice, by case or by kind: the exact one is changed, an unclear one is refused", async () => {
    await linked();
    const routes = {
      ...reads,
      "scripts.get": {
        body: {
          ...script,
          EdgeScriptVariables: [
            { Id: 5, Name: "Mode", DefaultValue: "a" },
            { Id: 6, Name: "MODE", DefaultValue: "b" },
          ],
        },
      },
      "scripts.secrets.list": { body: { Secrets: [{ Id: 7, Name: "MODE" }] } },
      "scripts.variables.set": { status: 204 },
      "scripts.secrets.set": { status: 204 },
      "scripts.variables.delete": { status: 204 },
      "scripts.secrets.delete": { status: 204 },
    };
    const run = (...args: ReadonlyArray<string>) => runCli(["scripts", ...args], { routes, env: KEY });

    const status = await run("status");
    expect(status.exit, status.stdout).toBe(0);
    const set = await run("env", "set", "MODE", "c");
    expect(writes(set).map((write) => write.body)).toEqual([{ Name: "MODE", DefaultValue: "c" }]);
    expect(JSON.parse(set.stdout).variables).toEqual([
      { name: "Mode", value: "a" },
      { name: "MODE", value: "c" },
    ]);
    const secret = await run("env", "set", "mode", "s3cret", "--secret");
    expect(writes(secret).map((write) => write.body)).toEqual([{ Name: "MODE", Secret: "s3cret" }]);

    await writeFile(join(cwd, ".env"), "Mode=x\nMODE=y\n");
    const push = await run("env", "push");
    expect(writes(push).map((write) => write.body)).toEqual([
      { Name: "Mode", DefaultValue: "x" },
      { Name: "MODE", DefaultValue: "y" },
    ]);
    // An unclear name stops the push before anything is sent, even after a clear one.
    await writeFile(join(cwd, ".env"), "OTHER=1\nmode=x\n");
    for (const unclear of [await run("env", "push"), await run("env", "remove", "mode", "--force")]) {
      expect(JSON.parse(unclear.stdout).error).toBe("api has Mode and MODE: write the one you mean exactly");
      expect(writes(unclear)).toEqual([]);
    }

    const variable = await run("env", "remove", "MODE", "--force");
    expect(writes(variable).map((write) => write.path)).toEqual(["/compute/script/12/variables/6"]);
    expect(JSON.parse(variable.stdout)).toMatchObject({ variables: [{ name: "Mode" }], secrets: ["MODE"] });
    const kept = await run("env", "remove", "MODE", "--secret", "--force");
    expect(writes(kept).map((write) => write.path)).toEqual(["/compute/script/12/secrets/7"]);
    expect(JSON.parse(kept.stdout)).toMatchObject({ variables: [{ name: "Mode" }, { name: "MODE" }], secrets: [] });
  });

  test("set and remove one at a time, as apps env does: names upper-cased, the other kind refused", async () => {
    await linked();
    const routes = {
      ...reads,
      "scripts.variables.set": { status: 200, body: {} },
      "scripts.secrets.set": { status: 200, body: {} },
      "scripts.variables.delete": { status: 204 },
      "scripts.secrets.delete": { status: 204 },
    };
    const set = await runCli(["scripts", "env", "set", "debug", "1"], { routes, env: KEY });
    expect(set.exit, set.stdout + set.stderr).toBe(0);
    expect(writes(set).map((write) => [write.command, write.body])).toEqual([
      ["scripts.variables.set", { Name: "DEBUG", DefaultValue: "1" }],
    ]);
    expect(JSON.parse(set.stdout).variables).toContainEqual({ name: "DEBUG", value: "1" });

    const secret = await runCli(["scripts", "env", "set", "DB_TOKEN", "s3cret", "--secret"], { routes, env: KEY });
    expect(secret.exit, secret.stdout).toBe(0);
    expect(writes(secret).map((write) => write.command)).toEqual(["scripts.secrets.set"]);
    expect(secret.stdout).not.toContain("s3cret");

    const clash = await runCli(["scripts", "env", "set", "region", "us", "--secret"], { routes, env: KEY });
    expect(clash.exit).toBe(1);
    expect(JSON.parse(clash.stdout).error).toBe(
      "api has a variable named REGION: remove it first (bunny scripts env remove REGION --script 12) to set it as a secret",
    );
    expect(writes(clash)).toEqual([]);

    const variable = await runCli(["scripts", "env", "remove", "region", "--force"], { routes, env: KEY });
    expect(variable.exit, variable.stdout).toBe(0);
    expect(writes(variable).map((write) => write.path)).toEqual(["/compute/script/12/variables/1"]);
    const removedSecret = await runCli(["scripts", "env", "remove", "STRIPE_KEY", "--force"], { routes, env: KEY });
    expect(writes(removedSecret).map((write) => write.path)).toEqual(["/compute/script/12/secrets/1"]);
    expect(JSON.parse(removedSecret.stdout).secrets).toEqual([]);
    const missing = await runCli(["scripts", "env", "remove", "NOPE", "--force"], { routes, env: KEY });
    expect(JSON.parse(missing.stdout).error).toBe("api has no variable or secret NOPE");
    // Removing is destructive: without a terminal, it needs --force.
    const unforced = await runCli(["scripts", "env", "remove", "REGION"], { routes, env: KEY });
    expect(unforced.exit).toBe(1);
    expect(JSON.parse(unforced.stdout).hint).toBe("Pass --force to go ahead without asking.");
    expect(writes(unforced)).toEqual([]);
  });
});

describe("scripts init", () => {
  const RETURN_JSON = "https://github.com/BunnyWay/es-return-json";
  const template = {
    "package.json": '{ "name": "es-return-json" }\n',
    "bun.lock": "{}\n",
    "src/index.ts": "export default {};\n",
    ".github/workflows/deploy.yml": "on: push\n",
    ".changeset/config.json": "{}\n",
    ".gitignore": "node_modules",
  };
  const created = {
    Id: 31,
    Name: "my-api",
    ScriptType: 1,
    DefaultHostname: "my-api-x9.bunny.run",
    LinkedPullZones: [{ Id: 90, PullZoneName: "my-api", DefaultHostname: "my-api-x9.b-cdn.net" }],
  };
  const programs: NonNullable<RunOptions["machine"]>["programs"] = (request) =>
    request.command === "bun" ? { exitCode: 0 } : { exitCode: 127 };

  test("clones the template, keeps only the project's files, installs, starts git, creates and links the script", async () => {
    const log = machineLog();
    const result = await runCli(["scripts", "init", "my-api", "--template", "Return JSON", "--create"], {
      routes: { "scripts.create": { status: 201, body: created } },
      machine: { templates: { [RETURN_JSON]: template }, programs, log },
      env: KEY,
    });
    expect(result.exit, result.stdout + result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      directory: "my-api",
      type: "standalone",
      template: "Return JSON",
      githubActions: false,
      installedWith: "bun",
      git: true,
      id: 31,
      name: "my-api",
      url: "https://my-api-x9.bunny.run",
      next: [],
    });
    expect(log.cloned).toEqual([{ url: RETURN_JSON, dir: "my-api" }]);
    expect(log.initialised).toEqual(["my-api"]);
    // bun's lockfile, bun on the PATH: `bun --version`, then the install, in the project, without the account key.
    expect(log.ran.map((request) => [request.command, ...request.args, request.cwd])).toEqual([
      ["bun", "--version", undefined],
      ["bun", "install", "my-api"],
    ]);
    expect(log.ran.every((request) => request.credentials !== true)).toBe(true);
    for (const gone of [".git", ".github", ".changeset"]) {
      await expect(stat(join(cwd, "my-api", gone))).rejects.toThrow();
    }
    expect(await readFile(join(cwd, "my-api/src/index.ts"), "utf8")).toBe("export default {};\n");
    expect(await readFile(join(cwd, "my-api/.gitignore"), "utf8")).toBe("node_modules\n.env\n");
    expect(await readFile(join(cwd, "my-api/bunny.jsonc"), "utf8")).toContain('"id": 31');
    expect(writes(result).map((write) => [write.command, write.body])).toEqual([
      ["scripts.create", { Name: "my-api", ScriptType: 1, CreateLinkedPullZone: true }],
    ]);
  });

  test("a DNS script: the starter written, not cloned, and the script made without a pull zone", async () => {
    const log = machineLog();
    const result = await runCli(["scripts", "init", "geo", "--type", "dns", "--template", "Geo routing", "--create"], {
      routes: { "scripts.create": { status: 201, body: { Id: 41, Name: "geo", ScriptType: 0 } } },
      machine: { programs, log },
      env: KEY,
    });
    expect(result.exit, result.stdout + result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ directory: "geo", type: "dns", template: "Geo routing", id: 41 });
    expect(log.cloned).toEqual([]);
    expect(await readFile(join(cwd, "geo/handleQuery.js"), "utf8")).toContain('country === "DE"');
    expect(JSON.parse(await readFile(join(cwd, "geo/package.json"), "utf8")).name).toBe("geo");
    expect(writes(result).map((write) => [write.command, write.body])).toEqual([
      ["scripts.create", { Name: "geo", ScriptType: 0, CreateLinkedPullZone: false }],
    ]);

    const domain = await runCli(["scripts", "init", "x", "--type", "dns", "--create", "--domain", "a.example.com"], {
      env: KEY,
    });
    expect(domain.exit).toBe(1);
    expect(domain.stdout + domain.stderr).toContain("A DNS script has no domain of its own");
  });

  test("a --repo of your own: GitHub shorthand, its CI kept on request, and nothing installed unasked", async () => {
    const log = machineLog();
    const result = await runCli(["scripts", "init", "edge", "--repo", "me/starter", "--github-actions", "--no-git"], {
      machine: { templates: { "https://github.com/me/starter": template }, programs, log },
      env: KEY,
    });
    expect(result.exit, result.stdout + result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      template: "https://github.com/me/starter",
      githubActions: true,
      // Deploying from CI needs a repository, --no-git or not.
      git: true,
    });
    expect(log.ran).toEqual([]);
    expect(await readFile(join(cwd, "edge/.github/workflows/deploy.yml"), "utf8")).toBe("on: push\n");
    expect(result.requests).toEqual([]);
  });

  test("an install that fails, or no package manager, is left to you, and said", async () => {
    const failing = await runCli(["scripts", "init", "a"], {
      machine: {
        templates: { "https://github.com/BunnyWay/es-empty-script": template },
        programs: (request) => (request.args[0] === "install" ? { exitCode: 1 } : { exitCode: 0 }),
      },
      env: KEY,
    });
    expect(failing.exit, failing.stdout).toBe(0);
    expect(JSON.parse(failing.stdout).next).toEqual(["Installing the dependencies failed: run `bun install` in a"]);
    const none = await runCli(["scripts", "init", "b"], {
      machine: { templates: { "https://github.com/BunnyWay/es-empty-script": template } },
      env: KEY,
    });
    expect(JSON.parse(none.stdout).next).toEqual([
      "Install bun, npm, pnpm or yarn, then install the dependencies in b",
    ]);
  });

  test("refuses a directory that exists, a template the type hasn't, and --template with --repo", async () => {
    const log = machineLog();
    await mkdir(join(cwd, "taken"));
    const taken = await runCli(["scripts", "init", "taken"], { machine: { log }, env: KEY });
    expect(JSON.parse(taken.stdout).error).toBe("taken already exists: name a new directory, or remove it first");
    const unknown = await runCli(["scripts", "init", "x", "--type", "middleware", "--template", "Return JSON"], {
      machine: { log },
      env: KEY,
    });
    expect(JSON.parse(unknown.stdout).error).toBe(
      `--template: there's no middleware template called "Return JSON". There are: Empty, Simple Middleware`,
    );
    const both = await runCli(["scripts", "init", "x", "--template", "Empty", "--repo", "me/starter"], {
      machine: { log },
      env: KEY,
    });
    expect(JSON.parse(both.stdout).error).toContain("Give --template or --repo, not both");
    const unsafe = await runCli(["scripts", "init", "../elsewhere"], { machine: { log }, env: KEY });
    expect(unsafe.exit).not.toBe(0);
    expect(log.cloned).toEqual([]);
  });

  test("--domain: once the script exists, the domain steps sites take; one that doesn't finish is left in next", async () => {
    const log = machineLog();
    let added = false;
    let issued = false;
    const zone = (hostnames: ReadonlyArray<Record<string, unknown>>) => ({
      Id: 90,
      Hostnames: [{ Value: "my-api-x9.b-cdn.net", IsSystemHostname: true, HasCertificate: true }, ...hostnames],
    });
    const routes: RunOptions["routes"] = {
      "scripts.create": { status: 201, body: created },
      "scripts.get": { body: { ...created, CurrentReleaseId: 0 } },
      "scripts.secrets.list": { body: { Secrets: [] } },
      "pullzones.get": () => ({
        body: zone(added ? [{ Value: "api.example.com", IsSystemHostname: false, HasCertificate: issued }] : []),
      }),
      "pullzones.hostnames.add": () => {
        added = true;
        return { status: 204 };
      },
      "pullzones.certificates.issue-free": () => {
        issued = true;
        return { status: 200, body: {} };
      },
      "pullzones.hostnames.force-ssl": { status: 204 },
    };
    const result = await runCli(
      ["scripts", "init", "my-api", "--template", "Return JSON", "--create", "--domain", "API.example.com"],
      {
        routes,
        machine: {
          templates: { [RETURN_JSON]: template },
          programs,
          log,
          edge: () => ({ status: 404, headers: { "cdn-pullzone": "90" } }),
        },
        env: KEY,
      },
    );
    expect(result.exit, result.stdout + result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      id: 31,
      domain: { hostname: "api.example.com", added: true, dns: "pointing", certificate: "issued", forceSsl: true },
      next: [],
    });
    // The free certificate is requested with a GET, so it's picked out by name.
    expect(commands(result).filter((command) => !/\.(get|list)$/.test(command))).toEqual([
      "scripts.create",
      "pullzones.hostnames.add",
      "pullzones.certificates.issue-free",
      "pullzones.hostnames.force-ssl",
    ]);

    // DNS that never arrives: the project and the script stay, and what's left is said.
    added = false;
    issued = false;
    const waiting = await runCli(
      ["scripts", "init", "other", "--template", "Return JSON", "--create", "--domain", "api.example.com"],
      { routes, machine: { templates: { [RETURN_JSON]: template }, programs }, env: KEY },
    );
    expect(waiting.exit, waiting.stdout + waiting.stderr).toBe(0);
    const project = JSON.parse(waiting.stdout);
    expect(project.domain).toBeUndefined();
    expect(project.next[0]).toMatch(
      /^Couldn't finish setting up api\.example\.com: Waiting for api\.example\.com's DNS failed/,
    );
    expect(project.next[0]).toContain("bunny scripts domains add api.example.com --script 31");

    // A refusal waiting can't fix (the key's permissions) stops at once, and doesn't blame DNS.
    added = false;
    const log403 = machineLog();
    const refused = await runCli(["scripts", "domains", "add", "api.example.com", "--script", "31"], {
      routes: { ...routes, "pullzones.certificates.issue-free": { status: 403, body: { Message: "Not allowed" } } },
      machine: { log: log403, edge: () => ({ status: 404, headers: { "cdn-pullzone": "90" } }) },
      env: KEY,
    });
    expect(refused.exit).toBe(1);
    expect(JSON.parse(refused.stdout).error).toContain("certificate failed: HTTP 403");
    expect(JSON.parse(refused.stdout).error).toContain(
      "run `bunny scripts domains add api.example.com --script 31` again",
    );
    expect(commands(refused).filter((command) => command.endsWith("issue-free"))).toHaveLength(1);
    expect(log403.sleeps).toEqual([]);

    const alone = await runCli(["scripts", "init", "x", "--domain", "api.example.com"], { env: KEY });
    expect(JSON.parse(alone.stdout).error).toContain("--domain goes on the script --create makes: add --create");
  });

  test("--dry-run says what it would clone, start and create, and does none of it", async () => {
    const log = machineLog();
    const result = await runCli(["scripts", "init", "my-api", "--create", "--dry-run"], {
      machine: { templates: { "https://github.com/BunnyWay/es-empty-script": template }, programs, log },
      env: KEY,
    });
    expect(result.exit, result.stdout + result.stderr).toBe(0);
    const plan = JSON.parse(result.stdout);
    expect(plan.local).toEqual(
      expect.arrayContaining([
        "would run `git clone --depth 1 -- https://github.com/BunnyWay/es-empty-script my-api`",
        "would run `git init` in my-api",
      ]),
    );
    expect(plan.writes.map((write: { command: string }) => write.command)).toEqual(["scripts.create"]);
    expect(log.cloned).toEqual([]);
    await expect(stat(join(cwd, "my-api"))).rejects.toThrow();
    expect(result.requests).toEqual([]);
  });
});
