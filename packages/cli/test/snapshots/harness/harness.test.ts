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
import { CANARY, IDS } from "@bunny.net/scripting/testing";
import { SCENARIOS } from "../scenarios/index.ts";
import { installGuard, NetworkRefused } from "./guard.ts";
import { runInProcess, runSpawned } from "./run.ts";
import { TEST_KEYS } from "./sandbox.ts";
import type { Scenario } from "./scenario.ts";
import { SNAPSHOTS_DIR, snapshotPaths } from "./snapshot.ts";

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
      "prompts opened, in order:\n  select: Select a script:\n  confirm: Link this directory to alpha-standalone?",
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
