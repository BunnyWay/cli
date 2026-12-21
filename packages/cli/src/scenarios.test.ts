/**
 * One scenario per building block of the CLI, run end to end against the
 * fake API: what's sent, what's printed, how it exits. The commands here
 * stand in for every command built the same way, so a new generated
 * command needs no scenario of its own.
 *
 * Read scenarios marked "recorded" answer from real API responses
 * (`pnpm record`, see docs/contract-tests.md) instead of invented ones.
 * Re-recording changes their snapshots: review the diff, then update.
 */
import { chmod, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadCassettes } from "@bunny.net/catalogue/testing";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { machineLog, runCli, type SentRequest } from "./testing/harness.ts";

const KEY = { BUNNYNET_API_KEY: "test-key" };

const recordings = loadCassettes();

/** The id a recorded `get` was made for: the last segment of its path. */
const recordedId = (command: string) => {
  const cassette = recordings.find((recording) => recording.command === command);
  if (!cassette) throw new Error(`No recording for ${command}. Run \`pnpm record\`.`);

  return cassette.request.path.split("/").at(-1) as string;
};

const zone = (id: number, name: string) => ({
  Id: id,
  Name: name,
  Enabled: true,
  OriginUrl: `https://${name}.example.com`,
  Hostnames: [{ Id: id * 10, Value: `${name}.b-cdn.net`, HasCertificate: true, ForceSSL: false }],
});

const dnsPage = (page: number, of: number) => ({
  Items: [{ Id: page, Domain: `zone${page}.example`, DnsSecEnabled: false }],
  CurrentPage: page,
  TotalItems: of,
  HasMoreItems: page < of,
});

let cwd: string;
let previous: string;
beforeEach(async () => {
  previous = process.cwd();
  cwd = await mkdtemp(join(tmpdir(), "bunny-cli-"));
  process.chdir(cwd);
});
afterEach(() => process.chdir(previous));

describe("output", () => {
  const routes = { "pullzones.list": { body: [zone(1, "assets"), zone(2, "site")] } };

  test("piped: one JSON document on stdout", async () => {
    expect(await runCli(["pullzones", "list"], { routes, env: KEY })).toMatchSnapshot();
  });

  test("in a terminal: a table", async () => {
    expect(
      await runCli(["pullzones", "list"], { routes, env: KEY, terminal: { stdout: true, stderr: true } }),
    ).toMatchSnapshot();
  });

  test("--output json wins over a terminal", async () => {
    const result = await runCli(["pullzones", "list", "--output", "json"], {
      routes,
      env: KEY,
      terminal: { stdout: true },
    });
    expect(() => JSON.parse(result.stdout)).not.toThrow();
  });
});

describe("failures and exit codes", () => {
  test("the API refuses: exit 1, the error document with the API's reason", async () => {
    const routes = {
      "pullzones.get": { status: 404, body: { ErrorKey: "pullzone.not_found", Message: "Pull zone not found" } },
    };
    expect(await runCli(["pullzones", "get", "99"], { routes, env: KEY })).toMatchSnapshot();
  });

  test("a 401 hints at the key", async () => {
    const routes = {
      "pullzones.list": { status: 401, body: { Message: "Authorization has been denied for this request." } },
    };
    expect(
      await runCli(["pullzones", "list"], { routes, env: KEY, terminal: { stderr: true, stdout: true } }),
    ).toMatchSnapshot();
  });

  test("a validation error lists each field the API refused, as an object or a list", async () => {
    const problem = {
      title: "Validation Error",
      status: 400,
      detail: "One or more validation errors occurred.",
      errors: [
        { field: "name", message: "Missing required field 'name'." },
        { field: "containerTemplates", message: "Application must have at least one container" },
      ],
    };
    const routes = { "pullzones.get": { status: 400, body: problem } };
    const json = await runCli(["pullzones", "get", "1"], { routes, env: KEY });
    expect(JSON.parse(json.stdout).validationErrors).toEqual({
      name: ["Missing required field 'name'."],
      containerTemplates: ["Application must have at least one container"],
    });
    const text = await runCli(["pullzones", "get", "1"], {
      routes,
      env: KEY,
      terminal: { stderr: true, stdout: true },
    });
    expect(text.stderr).toContain(
      "  name: Missing required field 'name'.\n  containerTemplates: Application must have",
    );
  });

  test("a success with a 2xx the spec doesn't list (200 for its 201) is still a success", async () => {
    const routes = { "stream.libraries.create": { status: 200, body: { Id: 42, Name: "talks" } } };
    const result = await runCli(["stream", "libraries", "create", "--name", "talks"], { routes, env: KEY });
    expect(result.exit, result.stdout + result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ Id: 42, Name: "talks" });
  });

  test("no answer: exit 2", async () => {
    expect(await runCli(["pullzones", "list"], { offline: true, env: KEY })).toMatchSnapshot();
  });

  test("a body the spec doesn't describe is drift", async () => {
    const routes = { "pullzones.get": { body: { Id: "not-a-number" } } };
    const result = await runCli(["pullzones", "get", "1"], { routes, env: KEY });
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout).error).toContain("shape the API spec doesn't describe");
  });

  test("an HTML page where JSON was due is garbled", async () => {
    const routes = { "pullzones.get": { body: "<html>Bad gateway</html>" } };
    expect(await runCli(["pullzones", "get", "1"], { routes, env: KEY })).toMatchSnapshot();
  });

  test("a parse error exits 1 and sends nothing", async () => {
    const result = await runCli(["pullzones", "get"], { env: KEY });
    expect(result.exit).toBe(1);
    expect(result.requests).toEqual([]);
  });
});

describe("retries", () => {
  /** Answers `status` (with `headers`) the first `times` calls, then the zone. */
  const flaky = (times: number, status: number, headers?: Record<string, string>) => ({
    "pullzones.get": (_: unknown, call: number) =>
      call < times
        ? { status, body: { Message: "Busy" }, ...(headers ? { headers } : {}) }
        : { body: zone(1, "assets") },
  });

  test("a read answered 503 is sent again after a backoff, and succeeds", async () => {
    const log = machineLog();
    const result = await runCli(["pullzones", "get", "1"], { routes: flaky(2, 503), env: KEY, machine: { log } });
    expect(result.exit).toBe(0);
    expect(result.requests.map((request) => request.command)).toEqual([
      "pullzones.get",
      "pullzones.get",
      "pullzones.get",
    ]);
    // Two waits, on the run's clock: nothing really slept.
    expect(log.sleeps).toHaveLength(2);
  });

  test("429 waits as long as Retry-After says", async () => {
    const log = machineLog();
    const routes = flaky(1, 429, { "Retry-After": "4" });
    const result = await runCli(["pullzones", "get", "1"], { routes, env: KEY, machine: { log } });
    expect(result.exit).toBe(0);
    expect(log.sleeps).toEqual([4000]);
  });

  test("--verbose says what it retried and when", async () => {
    const result = await runCli(["pullzones", "get", "1", "--verbose"], { routes: flaky(1, 503), env: KEY });
    expect(result.stderr).toMatch(/↻ GET https:\/\/api\.bunny\.net\/pullzone\/1: answered 503, retry 1 of 3 in \d+ms/);
  });

  test("still failing after the last retry: the last answer, as any failure", async () => {
    const result = await runCli(["pullzones", "get", "1"], { routes: flaky(99, 503), env: KEY });
    expect(result.exit).toBe(1);
    expect(result.requests).toHaveLength(4);
    expect(JSON.parse(result.stdout).status).toBe(503);
  });

  test("a create is never sent twice", async () => {
    const routes = { "pullzones.create": { status: 503, body: { Message: "Busy" } } };
    const result = await runCli(["pullzones", "create", "--name", "assets", "--origin-url", "https://example.com"], {
      routes,
      env: KEY,
    });
    expect(result.exit).toBe(1);
    expect(result.requests.map((request) => request.command)).toEqual(["pullzones.create"]);
  });

  test("an update the overlay marks idempotent is", async () => {
    const routes = {
      "pullzones.update": (_: unknown, call: number) =>
        call === 0 ? { status: 502, body: "<html>Bad gateway</html>" } : { body: zone(5, "assets") },
    };
    const result = await runCli(["pullzones", "update", "5", "--origin-url", "https://example.com"], {
      routes,
      env: KEY,
    });
    expect(result.exit).toBe(0);
    expect(result.requests.map((request) => request.command)).toEqual(["pullzones.update", "pullzones.update"]);
  });

  // Timing out is covered on a test clock in the catalogue's resilience.test.ts; the harness's clock is instant.
  test("--timeout and BUNNYNET_TIMEOUT take seconds, 0 for none", async () => {
    const routes = flaky(0, 200);
    expect((await runCli(["pullzones", "get", "1", "--timeout", "0"], { routes, env: KEY })).exit).toBe(0);
    expect((await runCli(["pullzones", "get", "1"], { routes, env: { ...KEY, BUNNYNET_TIMEOUT: "0" } })).exit).toBe(0);
    expect((await runCli(["pullzones", "get", "1", "--timeout", "soon"], { routes, env: KEY })).exit).toBe(1);
  });
});

describe("flags", () => {
  const routes = { "pullzones.update": { body: zone(5, "assets") } };

  test("a boolean named for the negative is turned off by its opposite, not --no-", async () => {
    const result = await runCli(
      ["stream", "libraries", "create", "--name", "films", "--allow-none-referrer", "--dry-run"],
      { env: KEY },
    );
    expect(result.exit).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ body: { Name: "films", BlockNoneReferrer: false } });
  });

  test("other booleans take --no-, and acronyms split into words", async () => {
    const result = await runCli(["pullzones", "update", "5", "--no-enable-auto-ssl"], { routes, env: KEY });
    expect(result.requests[0]).toMatchObject({ body: { EnableAutoSSL: false } });
  });

  test("a large body has flags only for its overlay's fields; --body sets the rest", async () => {
    const refused = await runCli(["pullzones", "update", "5", "--enable-tls1-1"], { routes, env: KEY });
    expect(refused.exit).toBe(1);
    expect(refused.requests).toEqual([]);

    const result = await runCli(
      ["pullzones", "update", "5", "--body", '{"EnableTLS1_1":true,"Type":"Premium"}', "--type", "Volume"],
      { routes, env: KEY },
    );
    expect(result.exit).toBe(0);
    // Flags are merged over the body, and enum names are sent as their values at any depth.
    expect(result.requests[0]).toMatchObject({ body: { EnableTLS1_1: true, Type: 1 } });
  });

  test("an integer enum takes its name", async () => {
    const result = await runCli(["pullzones", "update", "5", "--edge-script-execution-phase", "PreCache"], {
      routes,
      env: KEY,
    });
    expect(result.requests[0]).toMatchObject({ body: { EdgeScriptExecutionPhase: 2 } });
  });
});

describe("credentials", () => {
  test("no key anywhere: not logged in, nothing sent", async () => {
    expect(await runCli(["pullzones", "list"])).toMatchSnapshot();
  });

  test("--dry-run needs no key", async () => {
    const result = await runCli(["pullzones", "delete", "5", "--dry-run"]);
    expect(result).toMatchObject({ exit: 0, requests: [] });
    expect(JSON.parse(result.stdout)).toMatchObject({ method: "DELETE" });
  });

  test("--verbose traces requests with secrets withheld", async () => {
    const routes = {
      "storage.zones.get": {
        body: { Id: 3, Name: "assets", Password: "super-secret", ReadOnlyPassword: "also-secret" },
      },
    };
    const result = await runCli(["storage", "zones", "get", "3", "--verbose"], {
      routes,
      env: KEY,
      terminal: { stderr: true },
    });
    expect(result.stderr).toContain("<withheld>");
    expect(result.stderr).not.toContain("super-secret");
    expect(result.stderr).not.toContain("test-key");
    expect(result.stderr).toContain("Using the API key from BUNNYNET_API_KEY");
  });
});

describe("confirmation", () => {
  test("a delete nobody can confirm fails and sends nothing", async () => {
    expect(await runCli(["pullzones", "delete", "5"], { env: KEY })).toMatchSnapshot();
  });

  test("--force deletes", async () => {
    const routes = { "pullzones.delete": { status: 204 } };
    expect(await runCli(["pullzones", "delete", "5", "--force"], { routes, env: KEY })).toMatchSnapshot();
  });

  // The overlay's `destructive`: a POST that invalidates something asks like a delete.
  test("a reset the overlay marks destructive needs --force without a terminal", async () => {
    const routes = { "storage.zones.reset-password": { status: 204 } };
    const refused = await runCli(["storage", "zones", "reset-password", "42"], { routes, env: KEY });
    expect(refused.exit).toBe(1);
    expect(refused.stdout).toContain("Pass --force");
    expect(refused.requests).toEqual([]);

    const forced = await runCli(["storage", "zones", "reset-password", "42", "--force"], { routes, env: KEY });
    expect(forced.exit).toBe(0);
    expect(forced.requests.map((request) => request.command)).toEqual(["storage.zones.reset-password"]);
  });
});

describe("pagination", () => {
  const routes = {
    "dns.zones.list": (request: { query?: Record<string, string> }) => ({
      body: dnsPage(Number(request.query?.page), 3),
    }),
  };

  test("without --all: one page, as the API answers", async () => {
    const result = await runCli(["dns", "zones", "list"], { routes, env: KEY });
    expect(result.requests).toHaveLength(1);
  });

  test("--all reads every page", async () => {
    expect(await runCli(["dns", "zones", "list", "--all"], { routes, env: KEY })).toMatchSnapshot();
  });

  test("a list paged by cursor: --all follows each answer's cursor until there's none", async () => {
    const app = (n: number) => ({
      id: `app${n}`,
      name: `app-${n}`,
      description: "",
      displayEndpoint: null,
      status: "active",
    });
    const apps: Record<string, unknown> = {
      "": { items: [app(1), app(2)], meta: { totalItems: 5 }, cursor: "c2" },
      c2: { items: [app(3), app(4)], meta: { totalItems: 5 }, cursor: "c3" },
      c3: { items: [app(5)], meta: { totalItems: 5 }, cursor: null },
    };
    const cursorRoutes = { "apps.list": (request: SentRequest) => ({ body: apps[request.query?.nextCursor ?? ""] }) };
    const result = await runCli(["apps", "list", "--all"], { routes: cursorRoutes, env: KEY });
    expect(result.exit, result.stdout + result.stderr).toBe(0);
    const answer = JSON.parse(result.stdout);
    expect(answer.items.map((item: { id: string }) => item.id)).toEqual(["app1", "app2", "app3", "app4", "app5"]);
    expect(answer.meta).toEqual({ totalItems: 5 });
    expect(result.requests.map((request) => request.query?.nextCursor ?? "")).toEqual(["", "c2", "c3"]);
  });

  test("--limit stops early", async () => {
    const result = await runCli(["dns", "zones", "list", "--limit", "2"], { routes, env: KEY });
    expect(result.requests.map((request) => request.query?.page)).toEqual(["1", "2"]);
    expect(JSON.parse(result.stdout).Items).toHaveLength(2);
  });
});

describe("spec gaps", () => {
  test("pullzones create reads the body the spec leaves out", async () => {
    const routes = { "pullzones.create": { status: 201, body: zone(7, "fresh") } };
    const result = await runCli(["pullzones", "create", "--name", "fresh", "--origin-url", "https://example.com"], {
      routes,
      env: KEY,
    });
    expect(result.exit).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ Id: 7, Name: "fresh" });
  });
});

describe("settings groups (business objects from the overlay)", () => {
  test("status reads the library and its pull zone (recorded)", async () => {
    const library = recordedId("stream.libraries.get");
    const result = await runCli(["stream", "libraries", "security", "tokens", "status", library], {
      recordings,
      env: KEY,
    });
    expect(result.requests.map(({ command }) => command)).toEqual(["stream.libraries.get", "pullzones.get"]);
    expect(result).toMatchSnapshot();
  });

  test("enable --cdn sends only that switch, then reads the state back", async () => {
    const routes = {
      "stream.libraries.update": { body: {} },
      "stream.libraries.get": { body: { Id: 12, PullZoneId: 77 } },
      "pullzones.get": { body: { Id: 77, ZoneSecurityEnabled: true } },
    };
    const result = await runCli(["stream", "libraries", "security", "tokens", "enable", "12", "--cdn"], {
      routes,
      env: KEY,
    });
    expect(result.requests[0]).toMatchObject({
      command: "stream.libraries.update",
      body: { EnableTokenAuthentication: true },
    });
    expect(JSON.parse(result.stdout)).toEqual({ embed: false, cdn: true, "bind-ip": false });
  });

  test("rotate is destructive: without a terminal it needs --force", async () => {
    const result = await runCli(["stream", "libraries", "security", "tokens", "rotate", "12"], {
      routes: {},
      env: KEY,
    });
    expect(result.exit).toBe(1);
    expect(result.requests).toEqual([]);
  });
});

describe("pull zone settings groups: switches", () => {
  const routes = {
    "pullzones.update": { body: {} },
    "pullzones.get": {
      body: { ...zone(5, "assets"), ZoneSecurityEnabled: true, ZoneSecurityIncludeHashRemoteIP: false },
    },
  };

  test("status reads the zone once and prints each switch", async () => {
    const result = await runCli(["pullzones", "security", "tokens", "status", "5"], { routes, env: KEY });
    expect(result.requests.map(({ command }) => command)).toEqual(["pullzones.get"]);
    expect(JSON.parse(result.stdout)).toEqual({ tokens: true, "bind-ip": false });
  });

  test("bare enable turns on the group's defaults only, then reads the state back", async () => {
    const result = await runCli(["pullzones", "security", "tokens", "enable", "5"], { routes, env: KEY });
    expect(result.exit).toBe(0);
    expect(result.requests.map(({ command }) => command)).toEqual(["pullzones.update", "pullzones.get"]);
    expect(result.requests[0]).toMatchObject({ body: { ZoneSecurityEnabled: true } });
    expect(Object.keys(result.requests[0]?.body as object)).toEqual(["ZoneSecurityEnabled"]);
  });

  test("disable --bind-ip sends only that switch", async () => {
    const result = await runCli(["pullzones", "security", "tokens", "disable", "5", "--bind-ip"], { routes, env: KEY });
    expect(result.requests[0]).toMatchObject({ body: { ZoneSecurityIncludeHashRemoteIP: false } });
    expect(Object.keys(result.requests[0]?.body as object)).toEqual(["ZoneSecurityIncludeHashRemoteIP"]);
  });

  test("a group without defaults needs a switch named, and sends nothing without one", async () => {
    const result = await runCli(["pullzones", "caching", "enable", "5"], { routes, env: KEY });
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout).error).toContain("--smart-cache");
    expect(result.requests).toEqual([]);
  });

  test("--dry-run reads the state and plans the update without sending it", async () => {
    const result = await runCli(["pullzones", "caching", "enable", "5", "--stale-while-offline", "--dry-run"], {
      routes,
      env: KEY,
    });
    expect(result.exit).toBe(0);
    expect(result.requests.map(({ command }) => command)).toEqual(["pullzones.get"]);
    expect(JSON.parse(result.stdout).writes).toEqual([
      {
        step: 1,
        command: "pullzones.update",
        method: "POST",
        url: "https://api.bunny.net/pullzone/5",
        body: { UseStaleWhileOffline: true },
      },
    ]);
  });
});

describe("pull zone settings groups: values", () => {
  const routes = {
    "pullzones.update": { body: {} },
    "pullzones.get": {
      body: {
        ...zone(5, "assets"),
        EnableLogging: true,
        LoggingIPAnonymizationEnabled: true,
        LoggingSaveToStorage: false,
        LogAnonymizationType: 0,
        LogFormat: 1,
        LoggingStorageZoneId: 3,
      },
    },
  };

  test("status prints switches and values, enums by name", async () => {
    const result = await runCli(["pullzones", "logging", "status", "5"], { routes, env: KEY });
    expect(JSON.parse(result.stdout)).toEqual({
      logging: true,
      anonymize: true,
      "save-to-storage": false,
      anonymization: "OneDigit",
      format: "JSON",
      "storage-zone": 3,
    });
  });

  test("set sends only the values given, an enum as its wire value, then reads the state back", async () => {
    const result = await runCli(["pullzones", "logging", "set", "5", "--format", "JSON", "--storage-zone", "3"], {
      routes,
      env: KEY,
    });
    expect(result.exit).toBe(0);
    expect(result.requests.map(({ command }) => command)).toEqual(["pullzones.update", "pullzones.get"]);
    expect(result.requests[0]?.body).toEqual({ LogFormat: 1, LoggingStorageZoneId: 3 });
    expect(JSON.parse(result.stdout)).toMatchObject({ format: "JSON", "storage-zone": 3 });
  });

  test("set needs a value, and refuses one the setting doesn't take", async () => {
    const none = await runCli(["pullzones", "logging", "set", "5"], { routes, env: KEY });
    expect(none.exit).toBe(1);
    expect(JSON.parse(none.stdout).error).toContain("--format");
    const wrong = await runCli(["pullzones", "logging", "set", "5", "--format", "XML"], { routes, env: KEY });
    expect(wrong.exit).toBe(1);
    expect([...none.requests, ...wrong.requests]).toEqual([]);
  });

  test("numbers and lists: --dry-run plans them as typed", async () => {
    const result = await runCli(
      ["pullzones", "limits", "set", "5", "--rate-after", "1.5", "--burst", "20", "--dry-run"],
      {
        routes,
        env: KEY,
      },
    );
    expect(result.exit).toBe(0);
    expect(JSON.parse(result.stdout).writes[0].body).toEqual({ LimitRateAfter: 1.5, BurstSize: 20 });

    const cors = await runCli(["pullzones", "cors", "set", "5", "--extensions", "js, css,woff2", "--dry-run"], {
      routes,
      env: KEY,
    });
    expect(JSON.parse(cors.stdout).writes[0].body).toEqual({
      AccessControlOriginHeaderExtensions: ["js", "css", "woff2"],
    });
    expect([...result.requests, ...cors.requests].filter((request) => request.method !== "GET")).toEqual([]);
  });

  test("a value the API leaves out reads back as null", async () => {
    const result = await runCli(["pullzones", "cors", "status", "5"], { routes, env: KEY });
    expect(JSON.parse(result.stdout)).toEqual({ cors: false, extensions: null });
  });
});

describe("stream (an API without a generated client, with a per-library key)", () => {
  const video = (guid: string, title: string) => ({
    videoLibraryId: 42,
    guid,
    title,
    dateUploaded: "2026-12-01T10:00:00",
    views: 3,
    isPublic: false,
    length: 61,
    status: 4,
    framerate: 25,
    width: 1920,
    height: 1080,
    outputCodecs: "x264",
    thumbnailCount: 1,
    encodeProgress: 100,
    storageSize: 1000,
    hasMP4Fallback: false,
    averageWatchTime: 0,
    totalWatchTime: 0,
  });
  const videoPage = (page: number, of: number) => ({
    totalItems: of,
    currentPage: page,
    itemsPerPage: 1,
    items: [video(`v${page}`, `Video ${page}`)],
  });
  const library = { body: { Id: 42, Name: "talks", ApiKey: "library-key-42" } };
  const seen: Array<{ command: string; host: string; key?: string }> = [];
  const onRequest = ({ command, host, headers }: { command: string; host: string; headers: Record<string, string> }) =>
    seen.push({ command, host, key: headers.accesskey });
  beforeEach(() => {
    seen.length = 0;
  });

  test("the account key reads the library's key, which lists its videos", async () => {
    const routes = { "stream.libraries.get": library, "stream.videos.list": { body: videoPage(1, 1) } };
    const result = await runCli(["stream", "videos", "list", "42"], { routes, env: KEY, onRequest });
    expect(result.exit).toBe(0);
    expect(seen).toEqual([
      { command: "stream.libraries.get", host: "api.bunny.net", key: "test-key" },
      { command: "stream.videos.list", host: "video.bunnycdn.com", key: "library-key-42" },
    ]);
    // The default view, with enum names, from a page whose fields are lower case.
    expect(JSON.parse(result.stdout)).toEqual({
      totalItems: 1,
      currentPage: 1,
      itemsPerPage: 1,
      items: [
        {
          guid: "v1",
          title: "Video 1",
          status: "Finished",
          length: 61,
          views: 3,
          storageSize: 1000,
          dateUploaded: "2026-12-01T10:00:00",
        },
      ],
    });
  });

  test("get: one video, by library and id", async () => {
    const routes = { "stream.libraries.get": library, "stream.videos.get": { body: video("abc", "Launch") } };
    const result = await runCli(["stream", "videos", "get", "42", "abc", "--fields", "guid,title"], {
      routes,
      env: KEY,
    });
    expect(result.requests.map(({ command, path }) => `${command} ${path}`)).toEqual([
      "stream.libraries.get /videolibrary/42",
      "stream.videos.get /library/42/videos/abc",
    ]);
    expect(JSON.parse(result.stdout)).toEqual({ guid: "abc", title: "Launch" });
  });

  test("--all reads every page with one key read", async () => {
    const routes = {
      "stream.libraries.get": library,
      "stream.videos.list": (request: { query?: Record<string, string> }) => ({
        body: videoPage(Number(request.query?.page), 3),
      }),
    };
    const result = await runCli(["stream", "videos", "list", "42", "--all"], { routes, env: KEY });
    expect(result.requests.map(({ command, query }) => `${command} ${query?.page ?? ""}`.trim())).toEqual([
      "stream.libraries.get",
      "stream.videos.list 1",
      "stream.videos.list 2",
      "stream.videos.list 3",
    ]);
    expect(result.requests[1]?.query).toMatchObject({ itemsPerPage: "100" });
    expect(JSON.parse(result.stdout).items).toHaveLength(3);
  });

  test("the library key is never printed, even with --verbose", async () => {
    const routes = { "stream.libraries.get": library, "stream.videos.list": { body: videoPage(1, 1) } };
    const result = await runCli(["stream", "videos", "list", "42", "--verbose"], {
      routes,
      env: KEY,
      terminal: { stderr: true },
    });
    expect(result.exit).toBe(0);
    expect(result.stderr).toContain("<withheld>");
    expect(`${result.stdout}${result.stderr}`).not.toContain("library-key-42");
  });

  test("a library without a key is a clear failure, and nothing reaches Stream", async () => {
    const routes = { "stream.libraries.get": { body: { Id: 42, Name: "talks" } } };
    const result = await runCli(["stream", "videos", "list", "42"], { routes, env: KEY });
    expect(result.exit).toBe(1);
    expect(result.requests.map(({ command }) => command)).toEqual(["stream.libraries.get"]);
    expect(JSON.parse(result.stdout).error).toMatch(/shape the API spec doesn't describe/);
  });

  test("a body the spec doesn't describe is drift, as with a generated client", async () => {
    const routes = { "stream.libraries.get": library, "stream.videos.get": { body: { guid: "abc", views: "many" } } };
    const result = await runCli(["stream", "videos", "get", "42", "abc"], { routes, env: KEY });
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout).error).toContain(
      "videoGetVideo answered 200 in a shape the API spec doesn't describe",
    );
  });

  test("Stream's errors read like the others", async () => {
    const routes = {
      "stream.libraries.get": library,
      "stream.videos.get": { status: 404, body: { success: false, message: "Video not found", statusCode: 404 } },
    };
    const result = await runCli(["stream", "videos", "get", "42", "nope"], { routes, env: KEY });
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: "HTTP 404 from videoGetVideo: Video not found",
      status: 404,
    });
  });

  test("--dry-run shows Stream's URL and which key it would use, and reads none", async () => {
    const result = await runCli(["stream", "videos", "create", "42", "--title", "Launch", "--dry-run"]);
    expect(result).toMatchObject({ exit: 0, requests: [] });
    expect(JSON.parse(result.stdout)).toEqual({
      method: "POST",
      url: "https://video.bunnycdn.com/library/42/videos",
      body: { title: "Launch" },
      credential: "the video library's API key",
    });
  });
});

describe("storage zones (a business object that replaces a generated command)", () => {
  test("create --pull-zone --save-env creates both and writes .env (0600)", async () => {
    const storage = { Id: 42, Name: "assets", Password: "secret-pass", Region: "DE", ZoneTier: 0 };
    const routes = {
      "storage.zones.create": { status: 201, body: storage },
      "storage.zones.get": { body: storage },
      "pullzones.create": { status: 201, body: { ...zone(7, "assets"), StorageZoneId: 42, OriginType: 2 } },
    };
    const result = await runCli(
      ["storage", "zones", "create", "--name", "assets", "--region", "DE", "--pull-zone", "--save-env"],
      { routes, env: KEY },
    );
    expect(result).toMatchSnapshot();
    expect(await readFile(join(cwd, ".env"), "utf8")).toContain("BUNNY_STORAGE_PASSWORD=secret-pass");
    expect((await stat(join(cwd, ".env"))).mode & 0o777).toBe(0o600);
  });

  describe("--save-env into an existing .env", () => {
    const storage = { Id: 42, Name: "assets", Password: "secret-pass", Region: "DE", ZoneTier: 0 };
    const routes = {
      "storage.zones.create": { status: 201, body: storage },
      "storage.zones.get": { body: storage },
    };
    const create = () =>
      runCli(["storage", "zones", "create", "--name", "assets", "--region", "DE", "--save-env"], {
        routes,
        env: KEY,
        terminal: { stderr: true },
      });

    test("a looser mode is tightened to 0600, and the output says so", async () => {
      await writeFile(join(cwd, ".env"), "OTHER=kept\n", { mode: 0o644 });
      await chmod(join(cwd, ".env"), 0o644);
      const result = await create();
      expect(result.exit).toBe(0);
      expect((await stat(join(cwd, ".env"))).mode & 0o777).toBe(0o600);
      expect(await readFile(join(cwd, ".env"), "utf8")).toContain("OTHER=kept");
      expect(result.stderr).toContain("now readable by you only (mode 600, was 644)");
    });

    test("already 0600: nothing to say about the mode", async () => {
      await writeFile(join(cwd, ".env"), "OTHER=kept\n", { mode: 0o600 });
      await chmod(join(cwd, ".env"), 0o600);
      const result = await create();
      expect((await stat(join(cwd, ".env"))).mode & 0o777).toBe(0o600);
      expect(result.stderr).toMatch(/Saved .*BUNNY_STORAGE_PASSWORD/);
      expect(result.stderr).not.toContain("mode 600");
    });
  });

  test("status reads the zone and the pull zones serving it (recorded)", async () => {
    const result = await runCli(["storage", "zones", "status", recordedId("storage.zones.get")], {
      recordings,
      env: KEY,
    });
    expect(result.exit).toBe(0);
    expect(result.requests.map(({ command }) => command)).toEqual(["storage.zones.get"]);
    expect(result).toMatchSnapshot();
  });

  test("the rules are checked before anything is sent", async () => {
    const result = await runCli(["storage", "zones", "create", "--name", "a", "--region", "NY", "--tier", "ssd"], {
      routes: {},
      env: KEY,
    });
    expect(result.exit).toBe(1);
    expect(result.requests).toEqual([]);
    expect(JSON.parse(result.stdout).error).toMatch(/ssd tier only exists in DE/);
  });

  test("a failure part-way says what already exists", async () => {
    const result = await runCli(["storage", "zones", "create", "--name", "a", "--region", "DE", "--pull-zone"], {
      routes: {
        "storage.zones.create": { status: 201, body: { Id: 42, Name: "a", Region: "DE", ZoneTier: 0, Password: "p" } },
        "pullzones.create": { status: 400, body: { Message: "Name is taken" } },
      },
      env: KEY,
    });
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: expect.stringMatching(/Creating the pull zone failed: .*Name is taken/),
      completed: { storageZone: { id: 42, name: "a" } },
    });
  });
});

describe("--dry-run on business-object actions", () => {
  const writes = (result: { readonly requests: ReadonlyArray<{ readonly method: string }> }) =>
    result.requests.filter((request) => request.method !== "GET");

  test("a create of three steps lists every write, sends none, and writes no .env", async () => {
    const result = await runCli(
      [
        "storage",
        "zones",
        "create",
        "--name",
        "assets",
        "--region",
        "DE",
        "--domain",
        "cdn.example.com",
        "--save-env",
        "--dry-run",
      ],
      { routes: {}, env: KEY },
    );
    expect(result.exit).toBe(0);
    expect(result.requests).toEqual([]);
    expect(JSON.parse(result.stdout)).toMatchSnapshot();
    await expect(stat(join(cwd, ".env"))).rejects.toThrow();
  });

  test("in a terminal: the requests as a numbered list", async () => {
    const result = await runCli(["storage", "zones", "create", "--name", "assets", "--region", "DE", "--dry-run"], {
      routes: {},
      env: KEY,
      terminal: { stdout: true, stderr: true },
    });
    expect(result.stdout).toMatchInlineSnapshot(`
      "Dry run: nothing was changed. It would send 1 request:
        1. POST https://api.bunny.net/storagezone
           {"Name":"assets","Region":"DE","ZoneTier":0}
      Then it would offer to save BUNNY_STORAGE_ZONE, BUNNY_STORAGE_PASSWORD, BUNNY_STORAGE_REGION, BUNNY_STORAGE_HOSTNAME, BUNNY_STORAGE_CDN_URL to .env."
    `);
  });

  test("reads still reach the API: a settings change reads its state, and only plans the update", async () => {
    const routes = {
      "stream.libraries.get": { body: { Id: 12, PullZoneId: 77 } },
      "pullzones.get": { body: { Id: 77, ZoneSecurityEnabled: false } },
    };
    const result = await runCli(["stream", "libraries", "security", "tokens", "enable", "12", "--cdn", "--dry-run"], {
      routes,
      env: KEY,
    });
    expect(result.exit).toBe(0);
    expect(writes(result)).toEqual([]);
    expect(result.requests.map(({ command }) => command)).toEqual(["stream.libraries.get", "pullzones.get"]);
    expect(JSON.parse(result.stdout).writes).toEqual([
      {
        step: 1,
        command: "stream.libraries.update",
        method: "POST",
        url: "https://api.bunny.net/videolibrary/12",
        body: { EnableTokenAuthentication: true },
      },
    ]);
  });

  test("a destructive action plans without --force, and changes nothing", async () => {
    const routes = {
      "stream.libraries.get": { body: { Id: 12, PullZoneId: 77 } },
      "pullzones.get": { body: { Id: 77 } },
    };
    const result = await runCli(["stream", "libraries", "security", "tokens", "rotate", "12", "--dry-run"], {
      routes,
      env: KEY,
    });
    expect(result.exit).toBe(0);
    expect(writes(result)).toEqual([]);
    expect(JSON.parse(result.stdout).writes).toMatchObject([{ command: "stream.libraries.update" }]);
  });

  test("actions that only read have no --dry-run", async () => {
    const result = await runCli(["scripts", "status", "12", "--dry-run"], { routes: {}, env: KEY });
    expect(result.exit).toBe(1);
    expect(result.requests).toEqual([]);
  });
});

describe("deploy", () => {
  const config = `{
  // Comments and formatting survive the id being written back.
  "version": "2026-12-15",
  "name": "shop",
  "storage": {
    "assets": { "region": "DE", "tier": "hdd" }
  }
}
`;
  const storage = { Id: 55, Name: "shop-assets", Password: "secret-pass", Region: "DE", ZoneTier: 0 };
  const routes = {
    "storage.zones.create": { status: 201, body: storage },
    "storage.zones.get": { body: storage },
  };

  test("a plan nobody can confirm stops before any change", async () => {
    await writeFile(join(cwd, "bunny.jsonc"), config);
    const result = await runCli(["deploy"], { routes, env: KEY });
    expect(result).toMatchSnapshot();
    expect(await readFile(join(cwd, "bunny.jsonc"), "utf8")).toBe(config);
  });

  test("--force applies and writes the new id back", async () => {
    await writeFile(join(cwd, "bunny.jsonc"), config);
    const result = await runCli(["deploy", "--force"], { routes, env: KEY });
    expect(result).toMatchSnapshot();
    const written = await readFile(join(cwd, "bunny.jsonc"), "utf8");
    expect(written).toContain("// Comments and formatting survive");
    expect(written).toContain('"id": 55');
  });

  test("the API key can come from the project's env file", async () => {
    await writeFile(join(cwd, "bunny.jsonc"), config);
    await writeFile(join(cwd, ".env"), "BUNNYNET_API_KEY=from-env-file\n");
    const result = await runCli(["deploy", "--dry-run", "--verbose"], { routes, terminal: { stderr: true } });
    expect(result.exit).toBe(0);
    expect(result.stderr).toContain("Using the API key from .env");
  });
});

describe("business objects", () => {
  const script = {
    Id: 12,
    Name: "api",
    ScriptType: 1,
    CurrentReleaseId: 300,
    LastModified: "2026-12-01T10:00:00Z",
    DefaultHostname: "api-x1.bunny.run",
    LinkedPullZones: [{ Id: 77, PullZoneName: "api", DefaultHostname: "api-x1.bunny.run" }],
    EdgeScriptVariables: [{ Id: 1, Name: "REGION", Required: true, DefaultValue: "eu" }],
  };
  const routes = {
    "scripts.get": { body: script },
    "pullzones.get": {
      body: {
        Id: 77,
        Hostnames: [
          { Id: 1, Value: "api-x1.b-cdn.net", IsSystemHostname: true, HasCertificate: true, ForceSSL: false },
          { Id: 2, Value: "api.example.com", IsSystemHostname: false, HasCertificate: true, ForceSSL: true },
        ],
      },
    },
    "scripts.secrets.list": { body: { Secrets: [{ Id: 1, Name: "STRIPE_KEY" }] } },
    "scripts.releases.active": { body: { Id: 300, DatePublished: "2026-12-02T09:30:00Z", Note: "Fix CORS" } },
    "scripts.list": { body: { Items: [script], HasMoreItems: false } },
  };

  test("status: one script built from four resources (recorded)", async () => {
    const result = await runCli(["scripts", "status", recordedId("scripts.get")], { recordings, env: KEY });
    expect(result.exit).toBe(0);
    expect(result.requests.map(({ command }) => command)).toEqual([
      "scripts.get",
      "pullzones.get",
      "scripts.secrets.list",
      "scripts.releases.active",
    ]);
    expect(result).toMatchSnapshot();
  });

  test("a recorded answer can be overridden by a route", async () => {
    const result = await runCli(["scripts", "status", recordedId("scripts.get")], {
      recordings,
      routes: { "scripts.secrets.list": { status: 500, body: { Message: "boom" } } },
      env: KEY,
    });
    expect(result.exit).toBe(1);
  });

  test("generated commands win: `scripts list` stays the resource listing", async () => {
    const result = await runCli(["scripts", "list"], { routes, env: KEY });
    expect(result.exit).toBe(0);
    expect(result.requests.map(({ command }) => command)).toEqual(["scripts.list"]);
    expect(JSON.parse(result.stdout)).toHaveProperty("Items");
  });

  test("a missing script is a failure, not a crash", async () => {
    const result = await runCli(["scripts", "status", "12"], {
      routes: { "scripts.get": { status: 404, body: {} } },
      env: KEY,
    });
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout).error).toMatch(/12/);
  });
});

describe("ids by name, and from bunny.jsonc", () => {
  const zones = {
    Items: [
      { Id: 7, Domain: "example.com", DnsSecEnabled: false },
      { Id: 8, Domain: "shop.example.com", DnsSecEnabled: false },
    ],
    CurrentPage: 1,
    TotalItems: 2,
    HasMoreItems: false,
  };
  const records = {
    Items: [{ Id: 1, Type: 0, Name: "www", Value: "1.2.3.4", Ttl: 300 }],
    CurrentPage: 1,
    TotalItems: 1,
    HasMoreItems: false,
  };
  const routes = {
    "dns.zones.list": { body: zones },
    "dns.records.list": { body: records },
    "pullzones.list": { body: [zone(1, "assets"), zone(2, "my-zone")] },
    "pullzones.get": (request: { readonly path: string }) => ({
      body: zone(Number(request.path.split("/").at(-1)), "my-zone"),
    }),
  };

  test("dns records list example.com: the zone is found by its domain, then its records are read", async () => {
    const result = await runCli(["dns", "records", "list", "example.com"], { routes, env: KEY });
    expect(result.exit, result.stdout).toBe(0);
    expect(result.requests).toMatchObject([
      { command: "dns.zones.list", query: { search: "example.com", page: "1", perPage: "100" } },
      { command: "dns.records.list", path: "/dnszone/7/records" },
    ]);
  });

  test("pullzones get my-zone; an id is sent as it is, with no lookup", async () => {
    const byName = await runCli(["pullzones", "get", "my-zone"], { routes, env: KEY });
    expect(byName.exit, byName.stdout).toBe(0);
    expect(byName.requests.map(({ command, path }) => `${command} ${path}`)).toEqual([
      "pullzones.list /pullzone",
      "pullzones.get /pullzone/2",
    ]);
    const byId = await runCli(["pullzones", "get", "2"], { routes, env: KEY });
    expect(byId.requests.map(({ command }) => command)).toEqual(["pullzones.get"]);
  });

  test("a name nothing has: exit 1, a hint at the list, and nothing else sent", async () => {
    const result = await runCli(["pullzones", "get", "nope"], { routes, env: KEY });
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout)).toEqual({
      error: 'No pull zone named "nope"',
      hint: "Run `bunny pullzones list` to see them, or pass the pull zone's id.",
    });
    expect(result.requests.map(({ command }) => command)).toEqual(["pullzones.list"]);
  });

  test("--dry-run still looks the name up (a read), and prints the request with the id", async () => {
    const result = await runCli(
      ["dns", "records", "add", "example.com", "--type", "A", "--name", "www", "--value", "1.2.3.4", "--dry-run"],
      { routes, env: KEY },
    );
    expect(result.exit, result.stdout).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      method: "PUT",
      url: "https://api.bunny.net/dnszone/7/records",
    });
    expect(result.requests.map(({ command }) => command)).toEqual(["dns.zones.list"]);
  });

  test("a business object's id takes a name too", async () => {
    const result = await runCli(["pullzones", "status", "my-zone"], { routes, env: KEY });
    expect(result.exit, result.stdout).toBe(0);
    expect(result.requests.map(({ command, path }) => `${command} ${path}`)).toEqual([
      "pullzones.list /pullzone",
      "pullzones.get /pullzone/2",
    ]);
  });

  test("left out, a generated command's id is the one bunny.jsonc links", async () => {
    await writeFile(
      join(cwd, "bunny.jsonc"),
      JSON.stringify({ version: "2026-12-15", name: "shop", pullzones: { cdn: { id: 2 } } }),
    );
    const result = await runCli(["pullzones", "get"], { routes, env: KEY });
    expect(result.exit, result.stdout).toBe(0);
    expect(result.requests.map(({ command, path }) => `${command} ${path}`)).toEqual(["pullzones.get /pullzone/2"]);
  });

  test("left out with nothing linked and no terminal, it says how to give one", async () => {
    const result = await runCli(["pullzones", "get"], { routes, env: KEY });
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout)).toEqual({
      error: "Which pull zone? Pass its id or name as <id>",
      hint: "Or link one in bunny.jsonc (pullzones).",
    });
    expect(result.requests).toEqual([]);
  });

  test("a settings group's id takes a name, and left out is the pull zone bunny.jsonc links", async () => {
    const byName = await runCli(["pullzones", "caching", "status", "my-zone"], { routes, env: KEY });
    expect(byName.exit, byName.stdout).toBe(0);
    expect(byName.requests.map(({ command, path }) => `${command} ${path}`)).toEqual([
      "pullzones.list /pullzone",
      "pullzones.get /pullzone/2",
    ]);
    await writeFile(
      join(cwd, "bunny.jsonc"),
      JSON.stringify({ version: "2026-12-15", name: "shop", pullzones: { cdn: { id: 2 } } }),
    );
    const linked = await runCli(["pullzones", "caching", "status"], { routes, env: KEY });
    expect(linked.exit, linked.stdout).toBe(0);
    expect(linked.requests.map(({ command, path }) => `${command} ${path}`)).toEqual(["pullzones.get /pullzone/2"]);
  });

  test("help says an id takes a name", async () => {
    const result = await runCli(["dns", "records", "list", "--help"], { offline: true });
    expect(result.stdout).toContain("The DNS zone's id, or its Domain");
  });
});
