/**
 * `bunny api`, `bunny open` and `bunny docs`, end to end against the fake API
 * and the harness's fake machine: requests never leave the process, and the
 * browser is a fake that records what it would open.
 */
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { machineLog, runCli } from "./testing/harness.ts";

const KEY = "test-key-0000";

let cwd: string;
let previous: string;
beforeEach(async () => {
  previous = process.cwd();
  cwd = await mkdtemp(join(tmpdir(), "bunny-interface-"));
  process.chdir(cwd);
});
afterEach(() => {
  process.chdir(previous);
});

describe("bunny api", () => {
  test("GET sends the run's key the way every command does, and prints the answer", async () => {
    const keys: string[] = [];
    const result = await runCli(["api", "get", "/pullzone?page=2"], {
      routes: { "pullzones.list": { body: [{ Id: 1, Name: "web" }] } },
      env: { BUNNYNET_API_KEY: KEY },
      onRequest: ({ headers }) => keys.push(headers.accesskey ?? ""),
    });
    expect(result.exit, result.stdout + result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual([{ Id: 1, Name: "web" }]);
    expect(result.requests).toEqual([
      { command: "pullzones.list", method: "GET", path: "/pullzone", query: { page: "2" } },
    ]);
    expect(keys).toEqual([KEY]);
  });

  test("--verbose traces it as any command's: the key never, secrets withheld", async () => {
    const result = await runCli(["api", "GET", "/storagezone/3", "--verbose"], {
      routes: { "storage.zones.get": { body: { Id: 3, Name: "assets", Password: "super-secret" } } },
      env: { BUNNYNET_API_KEY: KEY },
      terminal: { stderr: true },
    });
    expect(result.exit, result.stderr).toBe(0);
    expect(result.stderr).toContain("→ GET https://api.bunny.net/storagezone/3");
    expect(result.stderr).toContain("<withheld>");
    expect(result.stderr).not.toContain("super-secret");
    expect(result.stderr).not.toContain(KEY);
    // Printed as asked for: the person ran it to see the answer.
    expect(JSON.parse(result.stdout).Password).toBe("super-secret");
    expect(result.stderr).toContain("`bunny storage zones get` sends this too");
  });

  test("a write needs --force where nobody can answer, and sends its body", async () => {
    const refused = await runCli(["api", "DELETE", "/pullzone/5"], { env: { BUNNYNET_API_KEY: KEY } });
    expect(refused.exit).toBe(1);
    expect(JSON.parse(refused.stdout).error).toBe(
      "bunny api DELETE /pullzone/5 needs confirmation, and nobody can answer here",
    );
    expect(refused.requests).toEqual([]);

    const sent = await runCli(["api", "POST", "/dnszone", "--body", '{"Domain":"example.com"}', "--force"], {
      routes: { "dns.zones.create": { status: 201, body: { Id: 9, Domain: "example.com" } } },
      env: { BUNNYNET_API_KEY: KEY },
    });
    expect(sent.exit, sent.stdout).toBe(0);
    expect(sent.requests).toEqual([
      { command: "dns.zones.create", method: "POST", path: "/dnszone", body: { Domain: "example.com" } },
    ]);
    expect(JSON.parse(sent.stdout)).toEqual({ Id: 9, Domain: "example.com" });
  });

  test("the body from a pipe, from --body -, or from --file", async () => {
    const env = { BUNNYNET_API_KEY: KEY };
    const routes = { "dns.zones.create": { status: 201, body: { Id: 9, Domain: "example.com" } } };
    const sent = { command: "dns.zones.create", method: "POST", path: "/dnszone", body: { Domain: "example.com" } };
    const piped = await runCli(["api", "POST", "/dnszone", "--force"], {
      routes,
      env,
      stdin: '{"Domain":"example.com"}\n',
    });
    expect(piped.exit, piped.stdout).toBe(0);
    expect(piped.requests).toEqual([sent]);
    const dash = await runCli(["api", "POST", "/dnszone", "--body", "-", "--dry-run"], {
      stdin: '{"Domain":"example.com"}',
    });
    expect(JSON.parse(dash.stdout).body).toEqual({ Domain: "example.com" });
    await writeFile(join(cwd, "zone.json"), '{"Domain":"example.com"}');
    const file = await runCli(["api", "POST", "/dnszone", "--file", join(cwd, "zone.json"), "--force"], {
      routes,
      env,
    });
    expect(file.requests).toEqual([sent]);

    // A GET never reads standard input; text that isn't JSON says where it came from.
    const get = await runCli(["api", "GET", "/pullzone"], {
      routes: { "pullzones.list": { body: [] } },
      env,
      stdin: "not json",
    });
    expect(get.exit, get.stdout).toBe(0);
    const bad = await runCli(["api", "POST", "/dnszone", "--force"], { env, stdin: "not json" });
    expect(JSON.parse(bad.stdout).error).toBe("Standard input isn't JSON");
    const both = await runCli(["api", "POST", "/dnszone", "--body", "{}", "--file", "zone.json"], { env });
    expect(JSON.parse(both.stdout).error).toBe("Give --body or --file, not both");
  });

  test("--dry-run prints the request and needs no key; the API's refusal prints as any command's", async () => {
    const dry = await runCli(["api", "POST", "/dnszone", "--body", '{"Domain":"example.com"}', "--dry-run"]);
    expect(dry.exit, dry.stdout).toBe(0);
    expect(JSON.parse(dry.stdout)).toEqual({
      method: "POST",
      url: "https://api.bunny.net/dnszone",
      body: { Domain: "example.com" },
    });
    expect(dry.requests).toEqual([]);

    const refused = await runCli(["api", "GET", "/pullzone/5"], {
      routes: { "pullzones.get": { status: 404, body: { Message: "The requested Pull Zone was not found" } } },
      env: { BUNNYNET_API_KEY: KEY },
    });
    expect(refused.exit).toBe(1);
    expect(JSON.parse(refused.stdout)).toMatchObject({
      error: expect.stringContaining("The requested Pull Zone was not found"),
      status: 404,
    });
  });

  test("refuses a path off the API, a method it doesn't know, and a body on a GET", async () => {
    const env = { BUNNYNET_API_KEY: KEY };
    const off = await runCli(["api", "GET", "//evil.example/steal"], { env });
    expect(JSON.parse(off.stdout).error).toContain("the path must be one on https://api.bunny.net");
    const method = await runCli(["api", "TRACE", "/pullzone"], { env });
    expect(JSON.parse(method.stdout).error).toBe("TRACE isn't a method here: use one of GET, POST, PUT, PATCH, DELETE");
    const body = await runCli(["api", "GET", "/pullzone", "--body", "{}"], { env });
    expect(JSON.parse(body.stdout).error).toBe("--body: a GET sends no body");
    expect([...off.requests, ...method.requests, ...body.requests]).toEqual([]);
  });

  test("not logged in says so, as a command would", async () => {
    const result = await runCli(["api", "GET", "/pullzone"], { env: { HOME: cwd } });
    expect(result.exit).not.toBe(0);
    expect(result.requests).toEqual([]);
  });
});

const browser = (opened: string[]) => ({
  unavailable: Effect.succeed(undefined),
  open: (url: string) => Effect.sync(() => void opened.push(url)),
});

const link = (document: unknown) => writeFile(join(cwd, "bunny.jsonc"), JSON.stringify(document));

describe("bunny open and docs", () => {
  test("open with no project: the dashboard's home, through the browser; text output", async () => {
    const opened: string[] = [];
    const result = await runCli(["open"], { browser: browser(opened), terminal: { stdout: true } });
    expect(result.exit, result.stdout + result.stderr).toBe(0);
    expect(opened).toEqual(["https://dash.bunny.net"]);
  });

  test("open goes to what bunny.jsonc links: the one object, or the one named by entry or id", async () => {
    await link({ version: "2026-12-15", name: "p", scripts: { api: { id: 12 } }, storage: { assets: { id: 7 } } });
    const log = machineLog();
    const run = (args: string[]) =>
      runCli(["open", ...args, "--output", "text"], {
        browser: browser([]),
        machine: { log },
        env: { BUNNYNET_DASHBOARD_URL: "https://dash.example" },
      });
    expect((await run(["scripts"])).exit).toBe(0);
    expect((await run(["storage", "assets"])).exit).toBe(0);
    expect((await run(["dns", "99"])).exit).toBe(0);
    expect((await run(["sites"])).exit).toBe(0);
    expect(log.opened).toEqual([
      "https://dash.example/scripts/12",
      "https://dash.example/storage/7",
      "https://dash.example/dns/zones/99",
      // No site linked: the storage listing a site lives in.
      "https://dash.example/storage",
    ]);
  });

  test("JSON output, --print, or no browser that reaches you: the URL is printed, nothing opens", async () => {
    await link({ version: "2026-12-15", name: "p", databases: { main: { id: "db_01" } } });
    const log = machineLog();
    const json = await runCli(["open"], { browser: browser([]), machine: { log } });
    expect(JSON.parse(json.stdout)).toEqual({ url: "https://dash.bunny.net/database/db_01" });
    const printed = await runCli(["docs", "--print", "--output", "text"], { browser: browser([]), machine: { log } });
    expect(printed.stdout.trim()).toBe("https://bunny.net/docs/database");
    // The harness's default: no browser in tests.
    const headless = await runCli(["docs", "scripts", "--output", "text"], { machine: { log } });
    expect(headless.stdout.trim()).toBe("https://bunny.net/docs/scripting");
    expect(log.opened).toEqual([]);
  });

  test("open takes an app by id; a group that only borrows another's id page isn't a target", async () => {
    const app = await runCli(["open", "apps", "DJTl70120Q1ITxy", "--print"]);
    expect(JSON.parse(app.stdout)).toEqual({
      url: "https://dash.bunny.net/magic-containers/apps/DJTl70120Q1ITxy/overview",
    });
    // `statistics` takes pull zone ids; opening one there would land on a pull zone's page.
    const borrowed = await runCli(["open", "statistics", "5", "--print"]);
    expect(borrowed.exit).toBe(1);
    expect(JSON.parse(borrowed.stdout).error).toMatch(/^"statistics" isn't something with a dashboard page here/);
  });

  test("docs with no project or topic is the docs' home; an unknown name lists the ones there are", async () => {
    const result = await runCli(["docs"]);
    expect(JSON.parse(result.stdout)).toEqual({ url: "https://bunny.net/docs" });
    const unknown = await runCli(["open", "nope"]);
    expect(JSON.parse(unknown.stdout).error).toMatch(
      /^"nope" isn't something with a dashboard page here\. Try: .*scripts/,
    );
  });
});

describe("storage connection --format", () => {
  const zone = {
    Id: 5,
    Name: "assets",
    Region: "DE",
    StorageHostname: "storage.bunnycdn.com",
    Password: "rw-secret",
    ReadOnlyPassword: "ro-secret",
    StorageZoneType: 1,
  };
  const routes = { "storage.zones.get": { body: zone } };
  const env = { BUNNYNET_API_KEY: KEY };

  test("text output is the config alone, ready to append to a client's file", async () => {
    const result = await runCli(["storage", "connection", "5", "--format", "rclone", "--output", "text"], {
      env,
      routes,
    });
    expect(result.exit, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toBe(
      "[assets]\ntype = s3\nprovider = Other\naccess_key_id = assets\nsecret_access_key = rw-secret\nendpoint = https://de-s3.storage.bunnycdn.com\nregion = de",
    );
  });

  test("JSON carries the config beside the connection", async () => {
    const result = await runCli(["storage", "connection", "5", "--format", "env"], { env, routes });
    expect(result.exit, result.stdout + result.stderr).toBe(0);
    const document = JSON.parse(result.stdout);
    expect(document.format).toBe("env");
    expect(document.config).toContain("AWS_SECRET_ACCESS_KEY='rw-secret'");
  });
});
