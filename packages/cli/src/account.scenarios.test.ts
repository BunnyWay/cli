/**
 * `bunny login`, `logout`, `whoami` and `config`, end to end against the fake
 * API, with HOME pointing at a temporary folder: the real config file is
 * never read or written, and nothing reaches bunny.net. The browser flow runs
 * its real loopback server; only the browser is fake, following the login
 * URL the way the dashboard would redirect.
 */
import { lstat, mkdtemp, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { beforeEach, describe, expect, test } from "vitest";
import { type FakeBrowser, runCli } from "./testing/harness.ts";

const KEY = "11111111-aaaa-bbbb-cccc-222222222222-login-key";
const OTHER = "33333333-dddd-eeee-ffff-444444444444-other-key";
const ENV_KEY = "55555555-0000-0000-0000-666666666666-env-key";

let home: string;
let file: string;
const env = () => ({ HOME: home });

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "bunny-account-"));
  file = join(home, ".config", "bunnynet.json");
});

const writeConfig = async (document: unknown, mode = 0o600) => {
  const { mkdir } = await import("node:fs/promises");
  await mkdir(join(home, ".config"), { recursive: true });
  await writeFile(file, JSON.stringify(document, null, 2), { mode });
};

const readConfig = async () => JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;

/** `api-keys list` with the login key among the account's keys. */
const keys = {
  "api-keys.list": {
    body: {
      Items: [
        { Id: 7, Key: OTHER, Roles: ["User"] },
        { Id: 9, Key: KEY, Roles: ["Admin"] },
      ],
      CurrentPage: 1,
      TotalItems: 2,
      HasMoreItems: false,
    },
  },
};

const sentKeys: string[] = [];
const onRequest = ({ headers }: { readonly headers: Readonly<Record<string, string>> }) => {
  sentKeys.push(headers.accesskey ?? "");
};
beforeEach(() => {
  sentKeys.length = 0;
});

/** A browser that does what the dashboard does: redirect to the callback with the state and a key. */
const dashboard = (apiKey: string | undefined, visits: Array<{ status: number; url: string }>): FakeBrowser => ({
  unavailable: Effect.succeed(undefined),
  open: (url) =>
    Effect.promise(async () => {
      const login = new URL(url);
      const callback = new URL(login.searchParams.get("callbackUrl") as string);
      const visit = async (target: URL, init?: RequestInit) => {
        const response = await fetch(target, init);
        await response.text();
        visits.push({ status: response.status, url: target.pathname });
        return response;
      };
      // Another page guessing at the port gets nowhere.
      const forged = new URL(callback);
      forged.searchParams.set("state", "guessed");
      forged.searchParams.set("apiKey", "attacker-key-000000000000");
      await visit(forged);
      await visit(new URL("/elsewhere", callback));
      await visit(callback, { method: "POST" });
      if (apiKey !== undefined) callback.searchParams.set("apiKey", apiKey);
      const done = await visit(callback);
      expect(done.headers.get("cache-control")).toBe("no-store");
    }),
});

describe("bunny login", () => {
  test("through the browser: the key comes back to the loopback server, is checked, and saved 0600", async () => {
    const visits: Array<{ status: number; url: string }> = [];
    const result = await runCli(["login"], {
      env: env(),
      routes: keys,
      onRequest,
      browser: dashboard(KEY, visits),
    });

    expect(result.exit).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ profile: "default", file, verified: true, keyId: 9, roles: ["Admin"] });
    expect(result.stderr).toContain("https://dash.bunny.net/auth/login?source=cli&domain=localhost&callbackUrl=");
    expect(visits.map((visit) => visit.status)).toEqual([400, 404, 405, 200]);
    // The new key is the one checked, never the forged one.
    expect(sentKeys).toEqual([KEY]);
    expect(await readConfig()).toEqual({ profiles: { default: { api_key: KEY } } });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(`${result.stdout}${result.stderr}`).not.toContain(KEY);
  });

  test("the dashboard sending no key fails the login and saves nothing", async () => {
    const result = await runCli(["login"], { env: env(), browser: dashboard(undefined, []) });

    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout).error).toBe("Login failed: the dashboard sent no API key");
    await expect(stat(file)).rejects.toThrow();
  });

  test("no browser and no terminal: fails, pointing at --api-key", async () => {
    const result = await runCli(["login"], { env: env() });

    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: expect.stringContaining("There's no browser in tests."),
      hint: expect.stringContaining("--api-key"),
    });
  });

  test("--api-key saves that key, as a named profile, keeping the rest of the file", async () => {
    await writeConfig({
      log_level: "debug",
      profiles: { default: { api_key: OTHER } },
      sandboxes: { a: { app_id: "x" } },
    });
    const result = await runCli(["login", "--api-key", KEY, "--profile", "staging"], {
      env: env(),
      routes: keys,
      onRequest,
    });

    expect(result.exit).toBe(0);
    expect(sentKeys).toEqual([KEY]);
    expect(await readConfig()).toEqual({
      log_level: "debug",
      profiles: { default: { api_key: OTHER }, staging: { api_key: KEY } },
      sandboxes: { a: { app_id: "x" } },
    });
  });

  test("a key bunny.net refuses is never saved", async () => {
    const routes = { "api-keys.list": { status: 401, body: { Message: "Unauthorized" } } };
    const result = await runCli(["login", "--api-key", KEY], { env: env(), routes });

    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: "bunny.net rejected that API key",
      hint: expect.stringContaining("Account Settings"),
    });
    await expect(stat(file)).rejects.toThrow();
  });

  test("a key that may not list keys (403) still works, so it's saved", async () => {
    const routes = { "api-keys.list": { status: 403, body: { Message: "Forbidden" } } };
    const result = await runCli(["login", "--api-key", KEY], { env: env(), routes });

    expect(result.exit).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ profile: "default", file, verified: true });
    expect(await readConfig()).toEqual({ profiles: { default: { api_key: KEY } } });
  });

  test("an API that can't be reached doesn't stop the login: the key is saved unverified", async () => {
    const result = await runCli(["login", "--api-key", KEY], { env: env(), offline: true });

    expect(result.exit).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ verified: false });
    expect(await readConfig()).toEqual({ profiles: { default: { api_key: KEY } } });
  });

  test("replacing a profile asks, or takes --force, and keeps its api_url", async () => {
    await writeConfig({ profiles: { default: { api_key: OTHER, api_url: "https://api.example.test" } } }, 0o644);

    const asked = await runCli(["login", "--api-key", KEY], { env: env(), routes: keys });
    expect(asked.exit).toBe(1);
    expect(JSON.parse(asked.stdout).hint).toBe("Pass --force to go ahead without asking.");
    expect((await readConfig()).profiles).toEqual({ default: { api_key: OTHER, api_url: "https://api.example.test" } });

    const forced = await runCli(["login", "--api-key", KEY, "--force"], { env: env(), routes: keys });
    expect(forced.exit).toBe(0);
    expect((await readConfig()).profiles).toEqual({ default: { api_key: KEY, api_url: "https://api.example.test" } });
    // A file that held a key loosely is tightened when it's written.
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  test("a config file that isn't JSON is left alone", async () => {
    await writeConfig({});
    await writeFile(file, "{ not json");
    const result = await runCli(["login", "--api-key", KEY], { env: env(), routes: keys });

    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout).error).toBe(`${file} isn't a config file this CLI can read`);
    expect(await readFile(file, "utf8")).toBe("{ not json");
  });

  test("never writes through a symbolic link leading out of the config folder", async () => {
    const outside = join(await mkdtemp(join(tmpdir(), "bunny-elsewhere-")), "bunnynet.json");
    await writeFile(outside, JSON.stringify({ profiles: {} }));
    const { mkdir } = await import("node:fs/promises");
    await mkdir(join(home, ".config"), { recursive: true });
    await symlink(outside, file);

    const result = await runCli(["login", "--api-key", KEY], { env: env(), routes: keys });

    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout).error).toContain("symbolic link");
    expect(JSON.parse(await readFile(outside, "utf8"))).toEqual({ profiles: {} });
    expect((await lstat(file)).isSymbolicLink()).toBe(true);
  });

  test("a profile name that isn't safe is refused", async () => {
    const result = await runCli(["login", "--api-key", KEY, "--profile", "../evil"], { env: env() });

    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout).error).toBe(`"../evil" can't be a profile name`);
  });
});

describe("bunny logout and profiles", () => {
  beforeEach(async () => {
    await writeConfig({ profiles: { default: { api_key: KEY }, staging: { api_key: OTHER } } });
  });

  test("logging out of one of several profiles doesn't ask", async () => {
    const result = await runCli(["logout", "--profile", "staging"], { env: env() });

    expect(result.exit).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ profile: "staging", removed: true });
    expect((await readConfig()).profiles).toEqual({ default: { api_key: KEY } });
  });

  test("logging out of the last profile asks, or takes --force", async () => {
    await runCli(["logout", "--profile", "staging"], { env: env() });

    const asked = await runCli(["logout"], { env: env() });
    expect(asked.exit).toBe(1);
    expect((await readConfig()).profiles).toEqual({ default: { api_key: KEY } });

    const forced = await runCli(["logout", "--force"], { env: env() });
    expect(forced.exit).toBe(0);
    expect((await readConfig()).profiles).toEqual({});
  });

  test("logging out of a profile that doesn't exist names the ones that do", async () => {
    const result = await runCli(["logout", "--profile", "prod"], { env: env() });

    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: `Profile "prod" not found in ${file}`,
      hint: expect.stringContaining("default, staging"),
    });
  });

  test("profile list masks keys and marks the selected profile", async () => {
    const result = await runCli(["config", "profile", "list"], { env: { ...env(), BUNNYNET_PROFILE: "staging" } });

    expect(JSON.parse(result.stdout)).toEqual([
      { name: "default", key: "1111…-key", selected: false },
      { name: "staging", key: "3333…-key", selected: true },
    ]);
  });

  test("profile remove always asks, or takes --force", async () => {
    const asked = await runCli(["config", "profile", "remove", "staging"], { env: env() });
    expect(asked.exit).toBe(1);

    const forced = await runCli(["config", "profile", "rm", "staging", "--force"], { env: env() });
    expect(forced.exit).toBe(0);
    expect((await readConfig()).profiles).toEqual({ default: { api_key: KEY } });
  });

  test("config set api-url points the selected profile at another host, and unset clears it", async () => {
    const set = await runCli(["config", "set", "api-url", "https://api.example.test/", "--profile", "staging"], {
      env: env(),
    });
    expect(JSON.parse(set.stdout)).toEqual({ profile: "staging", apiUrl: "https://api.example.test" });
    expect((await readConfig()).profiles).toMatchObject({
      staging: { api_key: OTHER, api_url: "https://api.example.test" },
    });

    const hosts: string[] = [];
    await runCli(["pullzones", "list", "--profile", "staging"], {
      env: env(),
      onRequest: ({ host }) => hosts.push(host),
      routes: { "pullzones.list": { body: [] } },
    });
    expect(hosts).toEqual(["api.example.test"]);

    await runCli(["config", "unset", "api-url", "--profile", "staging"], { env: env() });
    expect((await readConfig()).profiles).toMatchObject({ staging: { api_key: OTHER } });

    const bad = await runCli(["config", "set", "api-url", "ftp://nope"], { env: env() });
    expect(bad.exit).toBe(1);
  });
});

describe("which key a run uses", () => {
  beforeEach(async () => {
    await writeConfig({ profiles: { default: { api_key: KEY }, staging: { api_key: OTHER } } });
  });

  const keyFor = async (args: ReadonlyArray<string>, extra: Record<string, string> = {}) => {
    sentKeys.length = 0;
    const result = await runCli(["pullzones", "list", ...args], {
      env: { ...env(), ...extra },
      routes: { "pullzones.list": { body: [] } },
      onRequest,
    });
    expect(result.exit).toBe(0);

    return sentKeys[0];
  };

  test("--api-key, then BUNNYNET_API_KEY, then --profile or BUNNYNET_PROFILE, then default", async () => {
    expect(await keyFor([])).toBe(KEY);
    expect(await keyFor(["--profile", "staging"])).toBe(OTHER);
    expect(await keyFor([], { BUNNYNET_PROFILE: "staging" })).toBe(OTHER);
    expect(await keyFor(["--profile", "staging"], { BUNNYNET_API_KEY: ENV_KEY })).toBe(ENV_KEY);
    expect(await keyFor(["--api-key", "flag-key-0000000000"], { BUNNYNET_API_KEY: ENV_KEY })).toBe(
      "flag-key-0000000000",
    );
  });

  test("no profile and no key: the hint is this CLI's own login", async () => {
    const result = await runCli(["pullzones", "list"], { env: { HOME: join(home, "nobody") } });

    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout)).toEqual({
      error: "No bunny.net API key found",
      hint: "Run `bunny login`, set BUNNYNET_API_KEY, or pass --api-key.",
    });
  });

  test("whoami says which key and profile, masked, checked against the account's keys", async () => {
    const result = await runCli(["whoami", "--profile", "default"], { env: env(), routes: keys });

    expect(result.exit).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      profile: "default",
      source: `profile default (${file})`,
      key: "1111…-key",
      keyId: 9,
      roles: ["Admin"],
    });
  });

  test("whoami with a refused key fails", async () => {
    const routes = { "api-keys.list": { status: 401, body: { Message: "Unauthorized" } } };
    const result = await runCli(["whoami"], { env: env(), routes });

    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout).error).toBe("bunny.net rejected that API key");
  });

  test("no key reaches stdout or stderr, --verbose included", async () => {
    const outputs = await Promise.all([
      runCli(["whoami", "--verbose"], { env: env(), routes: keys, terminal: { stderr: true } }),
      runCli(["whoami", "--verbose", "--output", "text"], { env: env(), routes: keys, terminal: { stderr: true } }),
      runCli(["login", "--api-key", KEY, "--force", "--verbose"], {
        env: env(),
        routes: keys,
        terminal: { stderr: true },
      }),
      runCli(["config", "show", "--verbose"], { env: env() }),
      runCli(["config", "profile", "list", "--output", "text"], { env: env() }),
    ]);
    // `api-keys list` prints the keys when asked to, but its trace doesn't.
    const listed = await runCli(["api-keys", "list", "--verbose"], {
      env: env(),
      routes: keys,
      terminal: { stderr: true },
    });
    const printed = [...outputs.map((result) => `${result.stdout}\n${result.stderr}`), listed.stderr].join("\n");

    expect(outputs[0]?.stderr).toContain("→ GET");
    expect(outputs[0]?.stderr).toContain("<withheld>");
    expect(printed).not.toContain(KEY);
    expect(printed).not.toContain(OTHER);
  });
});

describe("bunny config init and profile create: a key without the browser", () => {
  test("init saves --api-key as the selected profile, checked first", async () => {
    const result = await runCli(["config", "init", "--api-key", KEY, "--profile", "work"], {
      env: env(),
      routes: keys,
    });
    expect(result.exit).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ profile: "work", verified: true, keyId: 9 });
    expect(await readConfig()).toEqual({ profiles: { work: { api_key: KEY } } });
  });

  test("profile create <name> saves under that name, and asks before replacing one", async () => {
    await writeConfig({ profiles: { staging: { api_key: OTHER } } });
    const asked = await runCli(["config", "profile", "create", "staging", "--api-key", KEY], {
      env: env(),
      routes: keys,
    });
    expect(asked.exit).toBe(1);
    expect(JSON.parse(asked.stdout).hint).toBe("Pass --force to go ahead without asking.");

    const made = await runCli(["config", "profile", "create", "ci", "--api-key", KEY], { env: env(), routes: keys });
    expect(made.exit).toBe(0);
    expect((await readConfig()).profiles).toEqual({ staging: { api_key: OTHER }, ci: { api_key: KEY } });
  });

  test("without --api-key or a terminal to paste one at, it says how, and saves nothing", async () => {
    const result = await runCli(["config", "init"], { env: env() });
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout).hint).toContain("--api-key");
    await expect(stat(file)).rejects.toThrow();
  });
});

describe("the agent skill after a login", () => {
  const skill = () => join(home, ".agents", "skills", "bunny-cli", "SKILL.md");

  test("without a terminal it's never offered, so nothing is installed or remembered", async () => {
    const result = await runCli(["login", "--api-key", KEY], { env: env(), routes: keys });
    expect(result.exit).toBe(0);
    await expect(stat(skill())).rejects.toThrow();
    await expect(stat(join(home, ".cache", "bunnynet", "skills-offered"))).rejects.toThrow();
  });

  test("--install-skill installs it for every project, and remembers the offer was made", async () => {
    const result = await runCli(["login", "--api-key", KEY, "--install-skill"], { env: env(), routes: keys });
    expect(result.exit).toBe(0);
    expect((await stat(skill())).isFile()).toBe(true);
    expect((await stat(join(home, ".claude", "skills", "bunny-cli", "SKILL.md"))).isFile()).toBe(true);
    expect((await stat(join(home, ".cache", "bunnynet", "skills-offered"))).isFile()).toBe(true);
  });
});
