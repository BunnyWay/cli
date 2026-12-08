import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import {
  CANARY,
  IDS,
  type LoggedRequest,
  type StorageLoggedRequest,
  seedStorage,
  ZONE_PASSWORD_FORM,
  zonePasswordOf,
} from "@bunny.net/scripting/testing";
import { configFlagScenarios } from "../scenarios/config-flag.ts";
import {
  INIT_DEFAULTS_CONFIG,
  LINK_BY_ID_CONFIG,
} from "../scenarios/helpers.ts";
import { SCENARIOS } from "../scenarios/index.ts";
import { installGuard, NetworkRefused } from "./guard.ts";
import { runInProcess, runSpawned } from "./run.ts";
import { TEST_KEYS } from "./sandbox.ts";
import type { Scenario } from "./scenario.ts";
import {
  featureSnapshot,
  presentationSnapshot,
  type RunResult,
  SNAPSHOTS_DIR,
  snapshotPaths,
} from "./snapshot.ts";
import { MARKER, type StorageRun, storageSection } from "./storage-section.ts";

// These tests start processes; the default of 5 s is not enough on a loaded machine.
setDefaultTimeout(120_000);

function snapshotFiles(dir = SNAPSHOTS_DIR): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? snapshotFiles(path) : [path];
  });
}

const count = (text: string, needle: string): number =>
  text.split(needle).length - 1;

describe("network guard", () => {
  test("refuses and logs anything but the loopback address, by address and not by name", async () => {
    const lines: string[] = [];
    const remove = installGuard((line) => lines.push(line));
    try {
      await expect(fetch("https://api.github.com/")).rejects.toBeInstanceOf(
        NetworkRefused,
      );
      await expect(fetch("http://localhost:9/")).rejects.toBeInstanceOf(
        NetworkRefused,
      );
      const net = await import("node:net");
      expect(() => net.connect(443, "example.com")).toThrow(NetworkRefused);
      const tls = await import("node:tls");
      expect(() => tls.connect(443, "example.com")).toThrow(NetworkRefused);
      const dgram = await import("node:dgram");
      const socket = dgram.createSocket("udp4");
      expect(() => socket.send("x", 53, "192.0.2.1")).toThrow(NetworkRefused);
      socket.close();
      const dns = await import("node:dns/promises");
      expect(() => new dns.Resolver().resolve4("example.com")).toThrow(
        NetworkRefused,
      );
    } finally {
      remove();
    }
    expect(lines).toEqual([
      "refuse fetch api.github.com:443",
      "refuse fetch localhost:9",
      "refuse net example.com:443",
      // `tls.connect` reaches the socket's connect, where it is refused.
      "refuse net example.com:443",
      "refuse udp 192.0.2.1:53",
      "refuse dns example.com",
    ]);
  });

  test("allows loopback, and refuses a redirect even from loopback", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) =>
        new URL(request.url).pathname === "/away"
          ? Response.redirect("https://example.com/", 302)
          : new Response("ok"),
    });
    const port = server.port;
    const lines: string[] = [];
    const remove = installGuard((line) => lines.push(line));
    try {
      const ok = await fetch(`http://127.0.0.1:${server.port}/`);
      expect(await ok.text()).toBe("ok");
      await expect(
        fetch(`http://127.0.0.1:${server.port}/away`),
      ).rejects.toBeInstanceOf(NetworkRefused);
    } finally {
      remove();
      server.stop(true);
    }
    expect(lines).toEqual([
      `allow fetch 127.0.0.1:${port}`,
      `allow fetch 127.0.0.1:${port}`,
      `refuse redirect 127.0.0.1:${port}`,
    ]);
  });

  test("refuses the ways out the CLI does not use today", async () => {
    const lines: string[] = [];
    const remove = installGuard((line) => lines.push(line));
    try {
      const http = await import("node:http");
      expect(() => http.default.request("http://example.com/")).toThrow(
        NetworkRefused,
      );
      expect(() => new WebSocket("wss://example.com/socket")).toThrow(
        NetworkRefused,
      );
    } finally {
      remove();
    }
    expect(lines).toEqual([
      "refuse http example.com:80",
      "refuse websocket example.com:443",
    ]);
  });

  test("is removed completely", async () => {
    const before = globalThis.fetch;
    installGuard(() => {})();
    expect(globalThis.fetch).toBe(before);
  });

  test("a spawned run without a guard log does not start", () => {
    const result = Bun.spawnSync(
      [
        process.execPath,
        "--preload",
        join(import.meta.dir, "guard-preload.ts"),
        "-e",
        "console.log('ran')",
      ],
      { env: { PATH: "" }, stdout: "pipe", stderr: "pipe" },
    );
    expect(result.exitCode).toBe(97);
    expect(result.stdout.toString()).toBe("");
  });

  test("positive control: `--version` asks GitHub for the latest release, and the guard refuses and records it", async () => {
    const run = await runSpawned({
      id: "guard/version",
      harness: "spawned",
      args: ["--version"],
      pins: "control",
      auth: "none",
    });
    expect(run.result.exitCode).toBe(0);
    expect(run.result.guardLog).toBe("refuse fetch api.github.com:443\n");
    expect(run.feature).toContain("refuse fetch api.github.com:443");
  });

  test("an ordinary run attempts nothing outside the fake API: the update check is answered from a seeded cache", async () => {
    const run = await runSpawned({
      id: "guard/quiet",
      harness: "spawned",
      args: ["scripts", "list"],
      pins: "control",
    });
    const lines = run.result.guardLog.trim().split("\n");
    expect(lines.length).toBeGreaterThan(0);
    expect(
      lines.every((line) => line.startsWith("allow fetch 127.0.0.1:")),
    ).toBe(true);
  });
});

describe("in-process harness", () => {
  const picker: Scenario = {
    id: "harness/picker",
    harness: "in-process",
    args: ["scripts", "show"],
    terminal: true,
    answers: [{ Id: IDS.alpha, Name: "alpha-standalone" }, true],
    pins: "control",
  };

  test("a scenario run twice leaves the same snapshots: no state leaks between runs", async () => {
    const first = await runInProcess(picker);
    const second = await runInProcess(picker);
    expect(second.feature).toBe(first.feature);
    expect(second.presentation).toBe(first.presentation);
    expect(first.result.exitCode).toBe(0);
  });

  test("an injected answer nobody consumed fails the scenario", async () => {
    await expect(
      runInProcess({
        ...picker,
        answers: [...(picker.answers ?? []), "extra"],
      }),
    ).rejects.toThrow(/left 1 answer/);
    // And the leftover does not reach the next scenario.
    const next = await runInProcess(picker);
    expect(next.result.exitCode).toBe(0);
  });

  test("a prompt with no answer fails the scenario; it does not resolve as a default", async () => {
    await expect(
      runInProcess({
        id: "harness/starved",
        harness: "in-process",
        args: ["scripts", "delete", String(IDS.gamma)],
        terminal: true,
        answers: [],
        pins: "control",
      }),
    ).rejects.toThrow(/opened a prompt it has no answer for/);
  });

  test("an answer that is not among the choices offered fails the scenario", async () => {
    await expect(
      runInProcess({ ...picker, answers: [{ Id: 424242 }, true] }),
    ).rejects.toThrow(/not offered/);
  });

  // A command on the Effect bridge offers the domain's script (`id`, `name`), one on the old stack the API's (`Id`, `Name`).
  const effectPicker: Scenario = {
    ...picker,
    id: "harness/effect-picker",
    args: ["scripts", "env", "list"],
    answers: [{ Id: IDS.alpha, Name: "alpha-standalone" }, false],
  };

  test("a scenario's answer names a choice in either spelling of its keys, so it does not change when its command moves to Effect", async () => {
    const run = await runInProcess(effectPicker);
    expect(run.result.exitCode).toBe(0);
    expect(run.feature).toContain(`GET /compute/script/${IDS.alpha}/secrets`);
  });

  test("an answer whose value differs from every choice is refused in that spelling too", async () => {
    await expect(
      runInProcess({ ...effectPicker, answers: [{ Id: 424242 }, false] }),
    ).rejects.toThrow(/not offered/);
    await expect(
      runInProcess({
        ...effectPicker,
        answers: [{ Id: IDS.alpha, Name: "beta-middleware" }, false],
      }),
    ).rejects.toThrow(/not offered/);
  });

  test("the prompts a command opens are in the snapshots: which ones in the feature snapshot, their choices and defaults in the presentation", async () => {
    const run = await runInProcess(picker);
    expect(run.feature).toContain(
      'prompts opened, in order:\n  select: Select a script:\n  confirm: Create bunny.jsonc with scripts.id 1001 ("alpha-standalone")?',
    );
    expect(run.presentation).toContain("  - alpha-standalone (1001)");
    expect(run.presentation).toContain("(initial: false)");
  });

  test("the CLI looks for its profile in the sandbox, never in the developer's home", async () => {
    const { homedir } = await import("node:os");
    const { getConfigCandidates } = await import("@/config/paths.ts");
    const before = process.env.HOME;
    try {
      process.env.HOME = "/nowhere/snapshot-home";
      expect(homedir()).toBe("/nowhere/snapshot-home");
      expect(
        getConfigCandidates().filter((path) => path.startsWith("/nowhere/"))
          .length,
      ).toBe(2);
    } finally {
      process.env.HOME = before;
    }
    // And a logged-out run in-process sends nothing, whatever profile the machine has.
    const run = await runInProcess({
      id: "harness/logged-out",
      harness: "in-process",
      args: ["scripts", "list"],
      terminal: false,
      auth: "none",
      pins: "control",
    });
    expect(run.result.requests).toEqual([]);
    expect(run.result.exitCode).toBe(1);
  });

  test("a sandbox refuses to exist below a bunny.jsonc, which would decide every scenario; the control is the same directory without one", async () => {
    const { createSandbox, configAbove } = await import("./sandbox.ts");
    const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import(
      "node:fs"
    );
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const above = mkdtempSync(join(tmpdir(), "bunny-harness-above-"));
    const base = join(above, "deep", "tmp");
    mkdirSync(base, { recursive: true });
    try {
      // Control: nothing above, the sandbox is made.
      expect(configAbove(base)).toBeUndefined();
      createSandbox({}, "http://127.0.0.1:1", base).cleanup();

      // A file two directories up, as a developer's home might hold one.
      writeFileSync(join(above, "bunny.jsonc"), '{ "scripts": {} }');
      expect(() => createSandbox({}, "http://127.0.0.1:1", base)).toThrow(
        /bunny\.jsonc is above the sandboxes/,
      );
      // A directory of that name counts too: the command would fail on it.
      rmSync(join(above, "bunny.jsonc"));
      mkdirSync(join(above, "deep", "bunny.jsonc"));
      expect(() => createSandbox({}, "http://127.0.0.1:1", base)).toThrow(
        /bunny\.jsonc is above the sandboxes/,
      );
    } finally {
      rmSync(above, { recursive: true, force: true });
    }
  });

  test("a child gets the environment the CLI gives it, so a stripped key is seen as stripped", async () => {
    const { createSandbox } = await import("./sandbox.ts");
    const { sandboxedSpawn } = await import("./run.ts");
    const sandbox = createSandbox({}, "http://127.0.0.1:1");
    try {
      const children: Array<Promise<unknown>> = [];
      const spawn = sandboxedSpawn(sandbox, Bun.spawn, children);
      const { BUNNYNET_API_KEY: _stripped, ...withoutKey } = sandbox.env;
      await spawn(["bun", "--version"], { env: withoutKey }).exited;
      await spawn(["bun", "--version"]).exited;
      await Promise.all(children);
      const lines = readFileSync(sandbox.processLog, "utf-8")
        .trim()
        .split("\n");
      expect(
        lines.map((line) => /BUNNYNET_API_KEY=(\w+)/.exec(line)?.[1]),
      ).toEqual(["absent", "present"]);
      expect(() => spawn(["ls"])).toThrow(/not a sandbox stub/);
    } finally {
      sandbox.cleanup();
    }
  });

  test("an `init` scenario stops before cloning when git would not rewrite the template URL", async () => {
    const { createSandbox, assertTemplatesMapped } = await import(
      "./sandbox.ts"
    );
    const sandbox = createSandbox({}, "http://127.0.0.1:1");
    try {
      assertTemplatesMapped(sandbox);
      writeFileSync(sandbox.env.GIT_CONFIG_GLOBAL ?? "", "");
      expect(() => assertTemplatesMapped(sandbox)).toThrow(
        /insteadOf mapping is missing/,
      );
    } finally {
      sandbox.cleanup();
    }
  });

  test("the process is left as it was found", async () => {
    const before = {
      cwd: process.cwd(),
      home: process.env.HOME,
      key: process.env.BUNNYNET_API_KEY,
      fetch: globalThis.fetch,
      spawn: Bun.spawn,
      exit: process.exit,
      stdoutWrite: process.stdout.write,
      tty: process.stdout.isTTY,
    };
    await runInProcess(picker);
    expect({
      cwd: process.cwd(),
      home: process.env.HOME,
      key: process.env.BUNNYNET_API_KEY,
      fetch: globalThis.fetch,
      spawn: Bun.spawn,
      exit: process.exit,
      stdoutWrite: process.stdout.write,
      tty: process.stdout.isTTY,
    }).toEqual(before);
  });

  test("a child process is a sandbox stub or does not start: nothing reaches the machine's git, package manager or browser", async () => {
    const run = await runInProcess({
      id: "harness/browser",
      harness: "in-process",
      args: ["scripts", "create", "my-script", "--type", "standalone"],
      terminal: true,
      answers: ["", true],
      pins: "control",
    });
    expect(run.result.processLog).toContain(
      "<browser opener> https://my-script-zone.bunny-run.test",
    );
  });

  test("the time zone is the pinned one, not the runner's UTC", async () => {
    const run = await runInProcess({
      id: "harness/zone",
      harness: "in-process",
      args: ["scripts", "deployments", "list", String(IDS.alpha)],
      terminal: false,
      pins: "control",
    });
    const spawnedRun = await runSpawned({
      id: "harness/zone",
      harness: "spawned",
      args: ["scripts", "deployments", "list", String(IDS.alpha)],
      pins: "control",
    });
    expect(run.result.stdout).toBe(spawnedRun.result.stdout);
    // 2026-03-01T08:00:00Z is midnight in Los Angeles; under UTC it would print 08:00.
    expect(run.result.stdout).toContain("Mar 01, 2026 00:00");
  });
});

const STORAGE_VARIABLE = "BUNNYNET_STORAGE_URL";

/** A request as the fake storage host logs it, made by hand. The zone's own password unless another credential is given. */
function sent(
  method: string,
  raw: string,
  given: { accessKey?: string | null; status?: number; bytes?: number } = {},
): StorageLoggedRequest {
  return {
    method,
    raw,
    path: decodeURIComponent(raw),
    accessKey:
      given.accessKey === undefined ? CANARY.zonePassword : given.accessKey,
    checksum: null,
    contentType: null,
    accept: null,
    bytes: given.bytes ?? 0,
    status: given.status ?? 200,
    handled: true,
  };
}

const MARKER_RAW = `/assets/${MARKER}`;

/** A log as a sync leaves it: the marker read and written, a listing, uploads, a listing, removals. */
const orderedLog = (): StorageLoggedRequest[] => [
  sent("GET", MARKER_RAW, { status: 404 }),
  sent("GET", "/assets/"),
  sent("PUT", MARKER_RAW, { status: 201, bytes: 30 }),
  sent("PUT", "/assets/b.txt", { status: 201, bytes: 2 }),
  sent("PUT", "/assets/a.txt", { status: 201, bytes: 1 }),
  sent("GET", "/assets/"),
  sent("DELETE", "/assets/old-2.txt"),
  sent("DELETE", "/assets/old-1.txt"),
];

const sectionOf = (
  requests: StorageLoggedRequest[],
  api: LoggedRequest[] = [],
  zones: StorageRun["zones"] = seedStorage().zones,
  expects: { strayCredentials?: boolean } = {},
): string =>
  storageSection("harness/synthetic", { requests, zones }, api, expects);

/** A request as the fake API logs it, made by hand, with this credential. */
const sentToApi = (accessKey: string | null): LoggedRequest => ({
  method: "GET",
  path: "/storagezone",
  query: [],
  body: undefined,
  accessKey,
  userAgent: null,
  status: 200,
  handled: true,
});

describe("storage in a scenario", () => {
  const base: Scenario = {
    id: "harness/storage",
    harness: "in-process",
    args: ["scripts", "list"],
    terminal: false,
    pins: "control",
  };

  /**
   * A scenario that does something while its command runs: at the fake
   * API's first request, inside the run, where `process.env` is the
   * sandbox's and the guard is on. No command reaches storage yet, so this
   * is how these tests send the storage listener a request.
   */
  const during = (
    scenario: Scenario,
    act: (environment: NodeJS.ProcessEnv) => Promise<void> | void,
  ): Scenario => ({
    ...scenario,
    api: (fake) => {
      const handle = fake.handle;
      let acted = false;
      fake.handle = async (request) => {
        if (!acted) {
          acted = true;
          await act(process.env);
        }
        return handle(request);
      };
    },
  });

  /** Run with the variable already set on the machine, and say what it is afterwards. */
  async function withVariableSet<T>(
    run: () => Promise<T>,
  ): Promise<{ outcome: T | Error; after: string | undefined }> {
    const before = process.env[STORAGE_VARIABLE];
    // Loopback, and a port nothing listens on: no test reads it, and a command that did would reach nothing.
    process.env[STORAGE_VARIABLE] = "http://127.0.0.1:1";
    try {
      let outcome: T | Error;
      try {
        outcome = await run();
      } catch (error) {
        outcome = error instanceof Error ? error : new Error(String(error));
      }
      return { outcome, after: process.env[STORAGE_VARIABLE] };
    } finally {
      if (before === undefined) delete process.env[STORAGE_VARIABLE];
      else process.env[STORAGE_VARIABLE] = before;
    }
  }

  test("not asked: no listener, the variable unset during the run though the machine has it, no section; the variable is given back afterwards", async () => {
    const seen: Array<string | undefined> = [];
    const { outcome, after } = await withVariableSet(() =>
      runInProcess(
        during(base, (environment) => {
          seen.push(environment[STORAGE_VARIABLE]);
        }),
      ),
    );
    if (outcome instanceof Error) throw outcome;
    expect(seen).toEqual([undefined]);
    expect(after).toBe("http://127.0.0.1:1");
    expect(outcome.storage).toBeUndefined();
    expect(outcome.result.storage).toBeUndefined();
    expect(outcome.feature).not.toContain("\nstorage:");
    expect(outcome.result.exitCode).toBe(0);

    // The spawned CLI is given the sandbox's environment and nothing else.
    const { createSandbox } = await import("./sandbox.ts");
    const without = createSandbox({}, "http://127.0.0.1:1");
    const withStorage = createSandbox(
      {},
      "http://127.0.0.1:1",
      undefined,
      "http://127.0.0.1:2",
    );
    try {
      expect(STORAGE_VARIABLE in without.env).toBe(false);
      // Control: the same sandbox, asked.
      expect(withStorage.env[STORAGE_VARIABLE]).toBe("http://127.0.0.1:2");
    } finally {
      without.cleanup();
      withStorage.cleanup();
    }
    const spawned = await runSpawned({ ...base, harness: "spawned" });
    expect(spawned.storage).toBeUndefined();
    expect(spawned.feature).not.toContain("\nstorage:");
  });

  test("asked: a listener on a loopback address of its own, named by the variable during the run; its address is a stable word in every stream and in the snapshots; the variable is given back afterwards", async () => {
    const seen: Array<{ storage?: string; api?: string }> = [];
    const statuses: number[] = [];
    const { outcome, after } = await withVariableSet(() =>
      runInProcess(
        during({ ...base, storage: true }, async (environment) => {
          const address = environment[STORAGE_VARIABLE];
          seen.push({ storage: address, api: environment.BUNNYNET_API_URL });
          const listing = await fetch(`${address}/assets/`, {
            headers: { AccessKey: CANARY.zonePassword },
          });
          statuses.push(listing.status);
          // Captured as the run's own streams.
          console.log(`on stdout: ${address}/assets/`);
          console.error(`on stderr: ${address}`);
        }),
      ),
    );
    if (outcome instanceof Error) throw outcome;
    const [addresses] = seen;
    expect(addresses?.storage).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(addresses?.storage).not.toBe(addresses?.api);
    expect(statuses).toEqual([200]);
    expect(after).toBe("http://127.0.0.1:1");

    // Control: the raw streams hold the address.
    const address = addresses?.storage ?? "";
    expect(outcome.result.stdout).toContain(`on stdout: ${address}/assets/`);
    expect(outcome.result.stderr).toContain(`on stderr: ${address}`);
    expect(outcome.presentation).toContain("on stdout: <STORAGE>/assets/");
    expect(outcome.presentation).toContain("on stderr: <STORAGE>");
    expect(count(outcome.presentation, address)).toBe(0);
    expect(count(outcome.feature, address)).toBe(0);

    expect(outcome.feature).toContain(
      [
        "storage:",
        "  marker, its reads and writes in order: (none)",
        "  reads, as a set:",
        "    GET /assets/ -> 200",
        "  uploads, as a sorted set: (none)",
        "  removals, as a sorted set: (none)",
        "  credentials seen by the storage host:",
        "    requests with the password of the zone they name: 1",
        "    requests with anything else: 0",
        "  requests to the API with a storage zone's password: 0",
        "  stored after the run:",
        '    zone "assets":',
        '      ".bunny/assets.json" (3 bytes)',
        '        bytes: "{}\\n"',
        '      "empty/" (empty directory)',
        '      "img/logo.png" (6 bytes)',
        '      "index.html" (16 bytes)',
        '      "legacy.txt" (12 bytes)',
        "network refused",
      ].join("\n"),
    );
    // The listener is gone with the run.
    await expect(fetch(`${address}/assets/`)).rejects.toThrow();
  });

  test("one address is not mistaken for the start of the other: each is replaced by its own word", async () => {
    const { createSandbox } = await import("./sandbox.ts");
    for (const [api, storage] of [
      ["http://127.0.0.1:5432", "http://127.0.0.1:54321"],
      ["http://127.0.0.1:54321", "http://127.0.0.1:5432"],
    ] as const) {
      const sandbox = createSandbox({}, api, undefined, storage);
      try {
        const result: RunResult = {
          prompts: [],
          exitCode: 0,
          stdout: `api ${api}/user, storage ${storage}/assets/\n`,
          stderr: `Storage requests go to ${storage} (${STORAGE_VARIABLE}).\n`,
          requests: [],
          guardLog: "",
          processLog: "",
          files: [`note 644`, `    | ${storage} and ${api}`],
          outside: [],
        };
        const header = {
          id: "harness/addresses",
          harness: "spawned" as const,
          argv: ["scripts", "deploy"],
          declared: [],
        };
        const presentation = presentationSnapshot(
          header,
          result,
          sandbox.normalise,
        );
        expect(presentation).toContain(
          "api <API>/user, storage <STORAGE>/assets/",
        );
        expect(presentation).toContain(
          `Storage requests go to <STORAGE> (${STORAGE_VARIABLE}).`,
        );
        const feature = featureSnapshot(header, result, sandbox.normalise);
        expect(feature).toContain("    | <STORAGE> and <API>");
        expect(count(presentation + feature, "127.0.0.1")).toBe(0);
      } finally {
        sandbox.cleanup();
      }
    }
  });

  test("the variable is given back when the run fails, asked or not", async () => {
    for (const storage of [undefined, true] as const) {
      const { outcome, after } = await withVariableSet(() =>
        runInProcess({
          ...base,
          ...(storage ? { storage } : {}),
          // An answer nobody consumes fails the scenario.
          answers: ["extra"],
        }),
      );
      expect(outcome instanceof Error ? outcome.message : "").toMatch(
        /left 1 answer/,
      );
      expect(after).toBe("http://127.0.0.1:1");
    }
  });

  test("a request to a route the fake storage host does not serve fails the scenario; the control is the listing above", async () => {
    await expect(
      runInProcess(
        during({ ...base, storage: true }, async (environment) => {
          await fetch(`${environment[STORAGE_VARIABLE]}/assets/index.html`, {
            method: "POST",
            headers: { AccessKey: CANARY.zonePassword },
          });
        }),
      ),
    ).rejects.toThrow(
      /reached routes the fake storage host does not serve: POST \/assets\/index\.html/,
    );
  });

  test("a scenario whose run sends the storage host the account's key fails, and the same scenario with the declaration gives a section that counts the request", async () => {
    const stray = (scenario: Scenario) =>
      runInProcess(
        during(scenario, async (environment) => {
          await fetch(`${environment[STORAGE_VARIABLE]}/assets/`, {
            headers: { AccessKey: environment.BUNNYNET_API_KEY ?? "" },
          });
        }),
      );
    await expect(stray({ ...base, storage: true })).rejects.toThrow(
      /Scenario harness\/storage: 1 of its requests to the storage host carried something else than the password of the zone they name/,
    );
    const declared = await stray({
      ...base,
      storage: true,
      strayCredentials: true,
    });
    expect(declared.feature).toContain(
      "    requests with the password of the zone they name: 0\n    requests with anything else: 1",
    );
    // The other half, through a run too: the fake API is sent the seeded zone's password, and what the API logged reaches the section.
    const leaked = (scenario: Scenario) =>
      runInProcess(
        during(scenario, async (environment) => {
          await fetch(`${environment.BUNNYNET_API_URL}/storagezone`, {
            headers: { AccessKey: CANARY.zonePassword },
          });
        }),
      );
    await expect(leaked({ ...base, storage: true })).rejects.toThrow(
      /Scenario harness\/storage: 1 of its requests to the API carried a storage zone's password/,
    );
    const shown = await leaked({
      ...base,
      storage: true,
      strayCredentials: true,
    });
    expect(shown.feature).toContain(
      "  requests to the API with a storage zone's password: 1",
    );
    // No committed scenario declares it: every committed storage section reads 0 on both counts.
    expect(
      SCENARIOS.filter((scenario) => scenario.strayCredentials === true),
    ).toEqual([]);
  });

  test("both fakes are one account: a zone created through the fake API is served by the storage listener, under the password the API answered", async () => {
    const run = await runInProcess(
      during({ ...base, storage: true }, async (environment) => {
        const created = await fetch(
          `${environment.BUNNYNET_API_URL}/storagezone`,
          {
            method: "POST",
            headers: {
              AccessKey: environment.BUNNYNET_API_KEY ?? "",
              "content-type": "application/json",
            },
            body: JSON.stringify({ Name: "made-here", Region: "DE" }),
          },
        );
        // The cast hides that the answer is not decoded here: a missing password would send `undefined`, and the upload below would be refused.
        const zone = (await created.json()) as { Password: string };
        await fetch(`${environment[STORAGE_VARIABLE]}/made-here/a.txt`, {
          method: "PUT",
          headers: { AccessKey: zone.Password },
          body: "a",
        });
      }),
    );
    expect(run.feature).toContain(
      "  uploads, as a sorted set:\n    PUT /made-here/a.txt (1 bytes) -> 201",
    );
    expect(run.feature).toContain(
      "    requests with the password of the zone they name: 1\n    requests with anything else: 0",
    );
    expect(run.feature).toContain(
      '    zone "made-here":\n      "a.txt" (1 bytes)',
    );
    // The password the API answered is in no snapshot of the run.
    expect(ZONE_PASSWORD_FORM.test(run.feature + run.presentation)).toBe(false);
  });

  test("a scenario declares faults on the storage host: an upload and a removal answered 500, a listing refused", async () => {
    const statuses: number[] = [];
    const run = await runInProcess(
      during(
        {
          ...base,
          storage: (storage) => {
            storage.faults.push(
              { method: "GET", path: "/assets/", status: 401 },
              { method: "PUT", path: "/assets/new.txt", status: 500 },
              { method: "DELETE", path: /^\/assets\/index/, status: 500 },
            );
          },
        },
        async (environment) => {
          const address = environment[STORAGE_VARIABLE];
          const headers = { AccessKey: CANARY.zonePassword };
          for (const [method, path] of [
            ["GET", "/assets/"],
            ["PUT", "/assets/new.txt"],
            ["DELETE", "/assets/index.html"],
            // Control: a request no fault names is answered by the store.
            ["DELETE", "/assets/legacy.txt"],
          ] as const) {
            const response = await fetch(`${address}${path}`, {
              method,
              headers,
              ...(method === "PUT" ? { body: "new" } : {}),
            });
            statuses.push(response.status);
          }
        },
      ),
    );
    expect(statuses).toEqual([401, 500, 500, 200]);
    expect(run.feature).toContain(
      [
        "  reads, as a set:",
        "    GET /assets/ -> 401",
        "  uploads, as a sorted set:",
        "    PUT /assets/new.txt (3 bytes) -> 500",
        "  removals, as a sorted set:",
        "    DELETE /assets/index.html -> 500",
        "    DELETE /assets/legacy.txt -> 200",
      ].join("\n"),
    );
    // What the faults refused did not happen in the store.
    expect(run.feature).toContain('"index.html" (16 bytes)');
    expect(run.feature).not.toContain('"new.txt"');
    expect(run.feature).not.toContain('"legacy.txt"');
  });

  test("the section is added for a spawned scenario too, and an empty log reads as nothing sent", async () => {
    const run = await runSpawned({
      ...base,
      harness: "spawned",
      storage: true,
    });
    expect(run.result.storage?.requests).toEqual([]);
    expect(run.feature).toContain(
      [
        "storage:",
        "  marker, its reads and writes in order: (none)",
        "  reads, as a set: (none)",
        "  uploads, as a sorted set: (none)",
        "  removals, as a sorted set: (none)",
        "  credentials seen by the storage host:",
        "    requests with the password of the zone they name: 0",
        "    requests with anything else: 0",
      ].join("\n"),
    );
  });
});

describe("the storage section, over logs made by hand", () => {
  test("control: a log in a sync's order gives a section, with the marker's requests in order and the rest as sets", () => {
    expect(sectionOf(orderedLog())).toStartWith(
      [
        "storage:",
        "  marker, its reads and writes in order:",
        "    GET /assets/.bunny/assets.json -> 404",
        "    PUT /assets/.bunny/assets.json -> 201",
        "  reads, as a set:",
        "    GET /assets/ -> 200 (2 times)",
        "  uploads, as a sorted set:",
        "    PUT /assets/a.txt (1 bytes) -> 201",
        "    PUT /assets/b.txt (2 bytes) -> 201",
        "  removals, as a sorted set:",
        "    DELETE /assets/old-1.txt -> 200",
        "    DELETE /assets/old-2.txt -> 200",
        "  credentials seen by the storage host:",
        "    requests with the password of the zone they name: 8",
        "    requests with anything else: 0",
        "  requests to the API with a storage zone's password: 0",
        "  stored after the run:",
      ].join("\n"),
    );
  });

  test("the marker's requests are in the order they were sent, not sorted: a write, then a read, then a write", () => {
    // In a sync's own log every read of the marker comes before its write, and `GET` sorts before `PUT`: only a log in another order tells the log's order from a sorted one.
    const section = sectionOf([
      sent("PUT", MARKER_RAW, { status: 201, bytes: 30 }),
      sent("GET", MARKER_RAW),
      sent("PUT", MARKER_RAW, { status: 500 }),
      sent("GET", MARKER_RAW, { status: 404 }),
    ]);
    expect(section).toStartWith(
      [
        "storage:",
        "  marker, its reads and writes in order:",
        "    PUT /assets/.bunny/assets.json -> 201",
        "    GET /assets/.bunny/assets.json -> 200",
        "    PUT /assets/.bunny/assets.json -> 500",
        "    GET /assets/.bunny/assets.json -> 404",
        "  reads, as a set: (none)",
      ].join("\n"),
    );
  });

  test("a request to the storage host with anything else than the password of the zone it names fails the scenario, unless the scenario declares it", () => {
    const stray = [
      sent("GET", "/assets/", { accessKey: TEST_KEYS.env, status: 401 }),
      sent("GET", "/assets/", { accessKey: null, status: 401 }),
      sent("GET", "/assets/", {
        accessKey: zonePasswordOf(9001),
        status: 401,
      }),
      // The zone's own password, of a zone the store does not have.
      sent("GET", "/nowhere/", { status: 401 }),
    ];
    for (const request of stray) {
      expect(() => sectionOf([...orderedLog(), request])).toThrow(
        /Scenario harness\/synthetic: 1 of its requests to the storage host carried something else than the password of the zone they name\. .*strayCredentials: true/,
      );
      // Declared, the same log gives a section, with the request counted.
      expect(
        sectionOf([...orderedLog(), request], [], undefined, {
          strayCredentials: true,
        }),
      ).toContain(
        "    requests with the password of the zone they name: 8\n    requests with anything else: 1",
      );
    }
    // The control: the same log without the request gives a section, undeclared.
    expect(sectionOf(orderedLog())).toContain(
      "    requests with anything else: 0",
    );
    // No password and no key is in the message.
    let message = "";
    try {
      sectionOf([...orderedLog(), ...stray]);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toStartWith(
      "Scenario harness/synthetic: 4 of its requests",
    );
    expect(ZONE_PASSWORD_FORM.test(message)).toBe(false);
    expect(count(message, TEST_KEYS.env)).toBe(0);
  });

  test("a request to the API with a storage zone's password fails the scenario, unless the scenario declares it", () => {
    const leaks = [
      // The seeded zone's password, a created zone's, and one of the fake's form that no zone holds.
      CANARY.zonePassword,
      zonePasswordOf(9001),
      zonePasswordOf(4),
    ];
    for (const accessKey of leaks) {
      const api = [sentToApi(TEST_KEYS.env), sentToApi(accessKey)];
      expect(() => sectionOf(orderedLog(), api)).toThrow(
        /Scenario harness\/synthetic: 1 of its requests to the API carried a storage zone's password\. .*strayCredentials: true/,
      );
      expect(
        sectionOf(orderedLog(), api, undefined, { strayCredentials: true }),
      ).toContain("  requests to the API with a storage zone's password: 1");
    }
    // The control: the account's key and no credential are no zone's password.
    expect(
      sectionOf(orderedLog(), [sentToApi(TEST_KEYS.env), sentToApi(null)]),
    ).toContain("  requests to the API with a storage zone's password: 0");
  });

  test("an interleaved log fails the scenario, each way", () => {
    const log = orderedLog();
    const moved = (from: number, to: number): StorageLoggedRequest[] => {
      const copy = [...log];
      const [taken] = copy.splice(from, 1);
      if (taken) copy.splice(to, 0, taken);
      return copy;
    };
    // The marker's write after the first upload.
    expect(() => sectionOf(moved(2, 3))).toThrow(
      /interleaved: an upload came before the marker's write/,
    );
    // A removal before the last upload.
    expect(() => sectionOf(moved(6, 4))).toThrow(
      /interleaved: a removal came before the last upload/,
    );
    // The listing that verifies the uploads, between the two removals.
    expect(() => sectionOf(moved(5, 6))).toThrow(
      /interleaved: a listing came between two removals/,
    );
    // The marker's write after a removal, with no upload at all.
    expect(() =>
      sectionOf([sent("DELETE", "/assets/old.txt"), sent("PUT", MARKER_RAW)]),
    ).toThrow(/interleaved: a removal came before the marker's write/);
    // The message names the scenario and the request.
    expect(() => sectionOf(moved(6, 4))).toThrow(
      /Scenario harness\/synthetic: .*\(at PUT \/assets\/a\.txt\)/,
    );
  });

  test("what the rule does not refuse: no marker written, a listing after the last removal, and two zones each in its own order", () => {
    // A zone already marked: uploads with no marker's write.
    sectionOf(orderedLog().filter((request) => request.raw !== MARKER_RAW));
    sectionOf([...orderedLog(), sent("GET", "/assets/")]);
    // The rule is a zone's: another zone's upload after this one's removal is no interleaving.
    const zones = seedStorage().zones;
    const [seeded] = [...zones.values()];
    if (!seeded) throw new Error("the seeded storage has no zone");
    zones.set("other", { ...seeded, password: zonePasswordOf(9001) });
    sectionOf(
      [
        ...orderedLog(),
        sent("PUT", "/other/a.txt", { accessKey: zonePasswordOf(9001) }),
      ],
      [],
      zones,
    );
  });

  test("a method the storage client does not send fails the scenario, even answered", () => {
    expect(() =>
      sectionOf([sent("PATCH", "/assets/a.txt", { status: 401 })]),
    ).toThrow(/no read, upload or removal: PATCH \/assets\/a\.txt/);
  });

  test("uploads and removals read the same whatever order they arrived in", () => {
    const names = Array.from({ length: 9 }, (_, index) => `file-${index}.txt`);
    const log = (order: ReadonlyArray<string>): StorageLoggedRequest[] => [
      sent("PUT", MARKER_RAW, { status: 201 }),
      ...order.map((name) => sent("PUT", `/assets/${name}`, { status: 201 })),
      sent("GET", "/assets/"),
      ...order.map((name) => sent("DELETE", `/assets/old-${name}`)),
    ];
    const reversed = [...names].reverse();
    const shuffled = [4, 0, 8, 2, 6, 1, 7, 3, 5].map(
      (index) => names[index] ?? "",
    );
    const first = sectionOf(log(names));
    expect(sectionOf(log(reversed))).toBe(first);
    expect(sectionOf(log(shuffled))).toBe(first);
    // Control: the set itself is in the section, so another set is another section.
    expect(sectionOf(log(names.slice(1)))).not.toBe(first);
    expect(first).toContain("    PUT /assets/file-0.txt (0 bytes) -> 201");
  });

  test("requests are counted by credential on both listeners, reads included, and no password is written", () => {
    const zones = seedStorage().zones;
    const [seeded] = [...zones.values()];
    if (!seeded) throw new Error("the seeded storage has no zone");
    zones.set("second", { ...seeded, password: zonePasswordOf(9001) });
    const api = sentToApi;
    const section = sectionOf(
      [
        // The zone's own password: a read and a write.
        sent("GET", "/assets/"),
        sent("PUT", "/assets/a.txt", { status: 201 }),
        // Anything else: the account's key, no credential, another zone's password, a zone that is not there.
        sent("GET", "/assets/", { accessKey: TEST_KEYS.env, status: 401 }),
        sent("GET", "/assets/", { accessKey: null, status: 401 }),
        sent("GET", "/assets/", {
          accessKey: zonePasswordOf(9001),
          status: 401,
        }),
        sent("GET", "/nowhere/", { status: 401 }),
      ],
      [
        api(TEST_KEYS.env),
        api(null),
        // The seeded zone's password, a created zone's, and one of the fake's form that no zone holds.
        api(CANARY.zonePassword),
        api(zonePasswordOf(9001)),
        api(zonePasswordOf(4)),
      ],
      zones,
      // Declared: this log is made of credentials sent where they do not belong.
      { strayCredentials: true },
    );
    expect(section).toContain(
      [
        "    requests with the password of the zone they name: 2",
        "    requests with anything else: 4",
        "  requests to the API with a storage zone's password: 3",
      ].join("\n"),
    );
    expect(ZONE_PASSWORD_FORM.test(section)).toBe(false);
    expect(count(section, TEST_KEYS.env)).toBe(0);
  });

  test("the stored tree shows paths and lengths in order, a marker's bytes, and nothing of a file's content", () => {
    const zones = seedStorage().zones;
    const seeded = zones.get("assets");
    if (!seeded) throw new Error("the seeded storage has no zone `assets`");
    const bytes = (content: string) => new TextEncoder().encode(content);
    seeded.directories.clear();
    seeded.files = new Map([
      ["z.txt", { bytes: bytes("content-not-shown"), checksum: null }],
      [
        MARKER,
        { bytes: bytes('{"version":1,"script":1001}\n'), checksum: null },
      ],
      ["a/b.txt", { bytes: bytes("xy"), checksum: null }],
    ]);
    const section = sectionOf([], [], zones);
    expect(section).toEndWith(
      [
        "  stored after the run:",
        '    zone "assets":',
        '      ".bunny/assets.json" (28 bytes)',
        '        bytes: "{\\"version\\":1,\\"script\\":1001}\\n"',
        '      "a/b.txt" (2 bytes)',
        '      "z.txt" (17 bytes)',
      ].join("\n"),
    );
    expect(section).not.toContain("content-not-shown");
  });
});

describe("red runs: a snapshot fails when the behaviour changes", () => {
  const onDisk = (id: string) => ({
    feature: readFileSync(snapshotPaths(id).feature, "utf-8"),
    presentation: readFileSync(snapshotPaths(id).presentation, "utf-8"),
  });
  const scenario = (id: string): Scenario => {
    const found = SCENARIOS.find((candidate) => candidate.id === id);
    if (!found) throw new Error(`no scenario ${id}`);
    return found;
  };

  test("spawned: a changed API answer changes the feature snapshot", async () => {
    const base = scenario("list/json");
    const control = await runSpawned(base);
    expect(control.feature).toBe(onDisk("list/json").feature);
    const mutated = await runSpawned({
      ...base,
      api: (fake) => {
        const entry = fake.state.scripts.get(IDS.alpha);
        if (entry) entry.script.Name = "renamed";
      },
    });
    expect(mutated.feature).not.toBe(onDisk("list/json").feature);
  });

  test("spawned: a sync of more files than are sent at one time gives the same two snapshots run after run, whatever order its uploads arrived in", async () => {
    const base = scenario("deploy/assets-first-forced");
    // More than a sync has under way at once, so their arrival is not the command's order.
    expect(
      Object.keys(base.files ?? {}).filter((path) => path.startsWith("public/"))
        .length,
    ).toBeGreaterThanOrEqual(9);
    const first = await runSpawned(base);
    const second = await runSpawned(base);
    expect(second.feature).toBe(first.feature);
    expect(second.presentation).toBe(first.presentation);
    expect(first.feature).toBe(onDisk("deploy/assets-first-forced").feature);
    expect(first.feature).toContain("uploads, as a sorted set:");
  });

  test("spawned: a write that is no longer sent changes the writes of the feature snapshot, not only its header", async () => {
    const base = scenario("delete/force");
    const writes = (snapshot: string) =>
      snapshot.slice(
        snapshot.indexOf("writes, in order"),
        snapshot.indexOf("reads, as a set"),
      );
    const control = await runSpawned(base);
    expect(writes(control.feature)).toContain("DELETE /compute/script/1003");
    const mutated = await runSpawned({
      ...base,
      api: (fake) => {
        fake.faults.push({
          method: "GET",
          path: "/compute/script/1003",
          status: 404,
        });
      },
    });
    expect(writes(mutated.feature)).toBe("writes, in order: (none)\n");
    expect(writes(mutated.feature)).not.toBe(
      writes(onDisk("delete/force").feature),
    );
  });

  test("in-process: a different answer changes the feature snapshot", async () => {
    const base = scenario("delete/confirmed");
    const control = await runInProcess(base);
    expect(control.feature).toBe(onDisk("delete/confirmed").feature);
    const mutated = await runInProcess({ ...base, answers: [false] });
    expect(mutated.result.requests.some((r) => r.method === "DELETE")).toBe(
      false,
    );
    expect(control.result.requests.some((r) => r.method === "DELETE")).toBe(
      true,
    );
  });

  test("`never happens` has a positive control: a custom repository installs nothing without an answer, and installs with one", async () => {
    const refused = scenario("init/custom-repo-declined");
    const accepted = scenario("init/custom-repo-accepted");
    expect((await runInProcess(refused)).result.processLog).toBe("");
    expect((await runInProcess(accepted)).result.processLog).toContain(
      " install |",
    );
  });
});

describe("the snapshots", () => {
  const files = snapshotFiles();
  const byId = new Map(SCENARIOS.map((scenario) => [scenario.id, scenario]));
  const idOf = (path: string) =>
    relative(SNAPSHOTS_DIR, path).replace(
      /\.(feature|presentation)\.snap$/,
      "",
    );

  test("every snapshot belongs to a scenario, and every scenario has both snapshots", () => {
    const orphans = files.filter((path) => !byId.has(idOf(path)));
    expect(orphans).toEqual([]);
    for (const id of byId.keys()) {
      expect(files).toContain(snapshotPaths(id).feature);
      expect(files).toContain(snapshotPaths(id).presentation);
    }
  });

  test("no snapshot holds a test key", () => {
    const counts = Object.fromEntries(
      Object.entries(TEST_KEYS).map(([label, key]) => [
        label,
        files.reduce(
          (sum, path) => sum + count(readFileSync(path, "utf-8"), key),
          0,
        ),
      ]),
    );
    expect(counts).toEqual({ env: 0, flag: 0, profile: 0 });
  });

  test("no snapshot holds a storage zone's password, in the one form the fake gives one; the control is the same search over planted text", () => {
    const holding = (texts: ReadonlyArray<string>): number =>
      texts.filter((text) => ZONE_PASSWORD_FORM.test(text)).length;
    // Control: the seeded zone's password and a created zone's are both found, and text beside them is not.
    expect(
      holding([
        `AccessKey: ${CANARY.zonePassword}`,
        `"Password": "${zonePasswordOf(9001)}"`,
        "requests with the password of the zone they name: 3",
      ]),
    ).toBe(2);
    expect(files.length).toBeGreaterThan(0);
    expect(holding(files.map((path) => readFileSync(path, "utf-8")))).toBe(0);
  });

  test("certificate keys, the deployment key and release code are never printed", () => {
    const leaks: string[] = [];
    for (const path of files) {
      const text = readFileSync(path, "utf-8");
      if (count(text, CANARY.certificateKey) > 0)
        leaks.push(`${path}: certificate key`);
      if (count(text, CANARY.zonePassword) > 0)
        leaks.push(`${path}: zone password`);
      for (const canary of [CANARY.deploymentKey, CANARY.releaseCode]) {
        // No scenario is exempt any more: the commands that printed these in their documents have moved (D1).
        if (count(text, canary) > 0) {
          leaks.push(`${path}: ${canary}`);
        }
      }
    }
    expect(leaks).toEqual([]);
  });

  test("no snapshot of the `domains` commands holds a certificate, and the scenarios that send one in a write's answer exist", () => {
    const leaks = files
      .filter((path) => idOf(path).startsWith("domains-"))
      .filter(
        (path) => count(readFileSync(path, "utf-8"), CANARY.certificate) > 0,
      );
    expect(leaks).toEqual([]);
    // Without these three the test above would hold of commands that were never shown one in a write's answer. Each prints two bodies that carry a certificate: the write's answer and the zone's read.
    for (const id of [
      "domains-add/ssl-refused-echo-verbose-json",
      "domains-add/ssl-refused-echo-verbose",
      "domains-add/add-echo-verbose",
    ]) {
      const presentation = readFileSync(
        snapshotPaths(id).presentation,
        "utf-8",
      );
      expect([
        id,
        count(presentation, '"Certificate": "[redacted]"'),
        count(presentation, '"CertificateKey": "[redacted]"'),
      ]).toEqual([id, 2, 2]);
    }
  });

  test("a secret's value is never in what a command prints", () => {
    const values = [
      "fake-secret-value-for-tests",
      "fake-db-password-value",
      "seeded-secret-value",
    ];
    const leaks = files
      .filter((path) => path.endsWith(".presentation.snap"))
      .filter((path) => {
        const text = readFileSync(path, "utf-8");
        return values.some((value) => count(text, value) > 0);
      });
    expect(leaks).toEqual([]);
  });

  test("a snapshot that differs from the run fails, and a missing snapshot fails", () => {
    const dir = mkdtempSync(join(tmpdir(), "snapshot-snapshot-"));
    try {
      const path = join(dir, "x.feature.snap");
      const { expectSnapshot, UPDATING } = require("./snapshot.ts");
      if (UPDATING) return;
      expect(() => expectSnapshot(path, "a\n")).toThrow(/No snapshot/);
      writeFileSync(path, "a\n");
      expectSnapshot(path, "a\n");
      expect(() => expectSnapshot(path, "b\n")).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("seeded scenarios", () => {
  test("the bunny.jsonc seeded as a project init made is the one init/defaults records: the seed cannot go stale", () => {
    const lines = readFileSync(
      join(SNAPSHOTS_DIR, "init", "defaults.feature.snap"),
      "utf-8",
    ).split("\n");
    const at = lines.indexOf("  my-script/bunny.jsonc 644");
    expect(at).toBeGreaterThan(-1);
    const content: string[] = [];
    for (const line of lines.slice(at + 1)) {
      if (!line.startsWith("      |")) break;
      content.push(line.slice("      | ".length));
    }
    expect(content.join("\n")).toBe(INIT_DEFAULTS_CONFIG);
  });

  test("the bunny.jsonc seeded as one link wrote is the one link/by-id records: the seed cannot go stale", () => {
    const lines = readFileSync(
      join(SNAPSHOTS_DIR, "link", "by-id.feature.snap"),
      "utf-8",
    ).split("\n");
    const at = lines.indexOf("  bunny.jsonc 644");
    expect(at).toBeGreaterThan(-1);
    const content: string[] = [];
    for (const line of lines.slice(at + 1)) {
      if (!line.startsWith("      |")) break;
      content.push(line.slice("      | ".length));
    }
    expect(content.join("\n")).toBe(LINK_BY_ID_CONFIG);
  });
});

/**
 * A command a run given `--config` tells the person to run, naming one of
 * the seventeen commands that take the flag, carries it. Read over every
 * line of the snapshots of `scenarios/config-flag.ts`. The parser's usage
 * refusal (`Run \`bunny scripts <command> --help\` for usage.`) is built
 * outside the family and is exempt, and so are the two scenarios that are
 * not runs given a file. What it does not see: a remedy that no scenario
 * of that file prints; a row per known site holds those.
 */
const TAKES_CONFIG =
  /\bbunny scripts (?:create|delete|deploy|link|show|stats|deployments (?:list|publish)|domains (?:add|list|remove|ssl)|env (?:list|pull|push|remove|set))\b/;
const USAGE_REFUSAL = /^Run `bunny scripts [a-z ]+ --help` for usage\.$/;
const NOT_BOUND = new Set([
  "show/config-flag-no-config-json",
  "list/config-flag-refused",
]);
/** Each command a line names, from `bunny scripts` to the closing backtick or the end of the line. */
const commandsIn = (line: string): ReadonlyArray<string> =>
  [...line.matchAll(new RegExp(TAKES_CONFIG.source, "g"))].map((match) => {
    const start = match.index ?? 0;
    const end = line.indexOf("`", start);
    return line.slice(start, end === -1 ? undefined : end);
  });

const remediesWithoutConfig = (text: string): ReadonlyArray<string> =>
  text
    .split("\n")
    .flatMap((line) => {
      // An error document holds its hint as a value: each sentence is looked at on its own.
      const parsed = /^\{"error"/.test(line)
        ? Object.values(JSON.parse(line))
        : [line];
      return parsed.filter(
        (value): value is string => typeof value === "string",
      );
    })
    .filter(
      (line) =>
        !USAGE_REFUSAL.test(line.trim()) &&
        // Every command of the seventeen the line names carries the flag, not just one of them.
        commandsIn(line).some((command) => !command.includes("--config")),
    );

describe("the snapshots of runs given --config", () => {
  test("every command they tell the person to run carries --config, the parser's usage refusal and the runs not given a file apart", () => {
    const found = configFlagScenarios
      .filter((scenario) => !NOT_BOUND.has(scenario.id))
      .flatMap((scenario) => {
        const paths = snapshotPaths(scenario.id);
        return [paths.feature, paths.presentation].flatMap((path) =>
          remediesWithoutConfig(readFileSync(path, "utf8")).map(
            (line) => `${scenario.id}: ${line}`,
          ),
        );
      });
    expect(found).toEqual([]);
    expect(configFlagScenarios.length).toBeGreaterThan(40);
  });

  test("planted: a remedy without --config is found, in a line and in an error document; the usage refusal and a remedy with it are not", () => {
    expect(
      remediesWithoutConfig(
        "  Deploy:  bunny scripts deploy <file>\nRun `bunny scripts show --help` for usage.\n  Deploy:  bunny scripts deploy <file> --config x.jsonc",
      ),
    ).toEqual(["  Deploy:  bunny scripts deploy <file>"]);
    expect(
      remediesWithoutConfig(
        '{"error":"x.jsonc names no script.","hint":"Run `bunny scripts link`, or pass an id."}',
      ),
    ).toEqual(["Run `bunny scripts link`, or pass an id."]);
    // Two commands in one line: each is asked for the flag.
    expect(
      remediesWithoutConfig(
        "Drop the name, or run `bunny scripts env push .env --config x.jsonc`; then `bunny scripts env remove A`.",
      ),
    ).toEqual([
      "Drop the name, or run `bunny scripts env push .env --config x.jsonc`; then `bunny scripts env remove A`.",
    ]);
    // `list` takes no flag: naming it is no remedy to hold.
    expect(
      remediesWithoutConfig("`bunny scripts list` shows the ids."),
    ).toEqual([]);
  });
});
