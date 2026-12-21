/**
 * `bunny sandbox`, end to end against the fake API and a fake sandbox behind
 * SSH: the app it is (Magic Containers' generated commands), and its shell
 * and files through the live `Remote` adapter over a scripted connection.
 * The agent token is root's SSH password: it reaches the connection, never
 * the output.
 */
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { verifyHostKey } from "./remote.ts";
import { machineLog, runCli } from "./testing/harness.ts";

const KEY = { BUNNYNET_API_KEY: "test-key" };
const TOKEN = "Zm9vYmFyYmF6cXV4LXNlY3JldC1hZ2VudC10b2tlbg";

const sandboxApp = {
  id: "app_9",
  name: "sandbox-dev",
  status: "active",
  runtimeType: "shared",
  rollingUpdateFailurePolicy: "rollback",
  regionSettings: { allowedRegionIds: ["AMS"], requiredRegionIds: ["AMS"] },
  autoScaling: { min: 1, max: 1 },
  containerTemplates: [
    {
      id: "c_agent",
      name: "agent",
      packageId: "pkg",
      image: "bunnyway/sandbox-agent:latest",
      imageName: "sandbox-agent",
      imageNamespace: "bunnyway",
      imageTag: "latest",
      imageRegistryId: "1156",
      imageDigest: "",
      imagePullPolicy: "always",
      entryPoint: {},
      probes: {},
      environmentVariables: [
        { name: "AGENT_TOKEN", value: TOKEN },
        { name: "NODE_ENV", value: "dev" },
      ],
      endpoints: [
        {
          id: "e_ssh",
          displayName: "ssh",
          type: "anycast",
          publicHost: "203.0.113.7",
          isSslEnabled: false,
          pullZoneId: "",
          containerName: "agent",
          containerId: "c_agent",
          portMappings: [{ containerPort: 8023, exposedPort: 8023, protocols: ["tcp"] }],
        },
      ],
      volumeMounts: [{ name: "workplace", mountPath: "/workplace" }],
    },
  ],
  containerInstances: [],
  volumes: [],
};

const routes = {
  "apps.list": {
    body: {
      items: [
        { id: "app_1", name: "shop", status: "active", description: "" },
        { id: "app_9", name: "sandbox-dev", status: "active", description: "" },
      ],
      cursor: null,
    },
  },
  "apps.get": { body: sandboxApp },
};
const offSpec = { "GET api.bunny.net/mc/apps/app_9": { body: sandboxApp } };

describe("bunny sandbox", () => {
  test("list: the account's sandboxes by name, other apps left out", async () => {
    const result = await runCli(["sandbox", "list", "--output", "json"], { env: KEY, routes });
    expect(result.exit, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual([{ name: "dev", id: "app_9", status: "active" }]);
  });

  test("exec: over SSH as root with the token, its output streamed and its exit code passed through", async () => {
    const log = machineLog();
    const result = await runCli(["sandbox", "exec", "dev", "--", "sh", "-c", "echo hi; exit 7"], {
      env: KEY,
      routes,
      offSpec,
      sandbox: { answer: () => ({ stdout: "hi\n", exitCode: 7 }) },
      terminal: { stdout: true },
      machine: { log },
    });
    expect(result.exit).toBe(7);
    expect(result.stdout).toBe("hi\n");
    expect(log.ssh).toEqual([
      { host: "203.0.113.7", port: 8023, password: TOKEN, lines: ["cd '/workplace' && 'sh' '-c' 'echo hi; exit 7'"] },
    ]);
    expect(`${result.stdout}${result.stderr}`).not.toContain(TOKEN);
  });

  test("exec with JSON output: the output and code are the document; the token never is", async () => {
    const result = await runCli(["sandbox", "exec", "dev", "--output", "json", "--", "true"], {
      env: KEY,
      routes,
      offSpec,
      sandbox: { answer: () => ({ stdout: "ok" }) },
    });
    expect(result.exit, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      sandbox: "dev",
      command: ["true"],
      cwd: "/workplace",
      exitCode: 0,
      stdout: "ok",
      stderr: "",
    });
    expect(result.stdout).not.toContain(TOKEN);
  });

  test("--verbose never shows the token, though the app it's read from holds it", async () => {
    const result = await runCli(["sandbox", "exec", "dev", "--verbose", "--", "true"], {
      env: KEY,
      routes,
      offSpec,
      sandbox: {},
    });
    expect(result.exit, result.stderr).toBe(0);
    expect(`${result.stdout}${result.stderr}`).not.toContain(TOKEN);
  });

  test("--dry-run: no connection, the command planned", async () => {
    const log = machineLog();
    const result = await runCli(["sandbox", "exec", "dev", "--dry-run", "--", "rm", "-rf", "/"], {
      env: KEY,
      routes,
      offSpec,
      sandbox: {},
      machine: { log },
    });
    expect(result.exit, result.stderr).toBe(0);
    expect(`${result.stdout}${result.stderr}`).toContain("would run `rm -rf /` in sandbox dev");
    expect(log.ssh).toEqual([]);
  });

  test("files cp both ways, through SFTP", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bunny-sandbox-"));
    await writeFile(join(dir, "app.js"), "console.log(1)\n");
    const files = new Map([["/workplace/out/result.txt", new TextEncoder().encode("done\n")]]);
    const up = await runCli(["sandbox", "files", "cp", join(dir, "app.js"), "dev:src/", "--output", "json"], {
      env: KEY,
      routes,
      offSpec,
      sandbox: { files },
    });
    expect(up.exit, up.stderr).toBe(0);
    expect(JSON.parse(up.stdout)).toMatchObject({ direction: "up", to: "dev:/workplace/src/app.js", bytes: 15 });
    expect(new TextDecoder().decode(files.get("/workplace/src/app.js"))).toBe("console.log(1)\n");

    const down = await runCli(["sandbox", "files", "cp", "dev:out/result.txt", `${dir}/`, "--output", "json"], {
      env: KEY,
      routes,
      offSpec,
      sandbox: { files },
    });
    expect(down.exit, down.stderr).toBe(0);
    expect(await readFile(join(dir, "result.txt"), "utf8")).toBe("done\n");
  });

  test("env list hides the agent token", async () => {
    const result = await runCli(["sandbox", "env", "list", "dev", "--output", "json"], { env: KEY, routes });
    expect(result.exit, result.stdout).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ sandbox: "dev", variables: { NODE_ENV: "dev" } });
  });

  test("delete without a terminal needs --force", async () => {
    const result = await runCli(["sandbox", "delete", "dev"], { env: KEY, routes });
    expect(result.exit).toBe(1);
    expect(JSON.parse(result.stdout).hint).toContain("--force");
    expect(result.requests.some((request) => request.method === "DELETE")).toBe(false);
  });
});

describe("a sandbox's host key", () => {
  test("pinned the first time, per app: the same key passes, another is refused, a new app at the address replaces it", async () => {
    const path = join(await mkdtemp(join(tmpdir(), "bunny-known-")), "bunny", "sandbox_known_hosts");
    const address = { app: "app_9", host: "203.0.113.7", port: 8023, password: TOKEN };
    expect(verifyHostKey(address, "ssh-ed25519", "AAAAkey1", path)).toBe(true);
    expect(await readFile(path, "utf8")).toBe("[203.0.113.7]:8023 ssh-ed25519 AAAAkey1 app_9\n");
    expect(verifyHostKey(address, "ssh-ed25519", "AAAAkey1", path)).toBe(true);
    expect(verifyHostKey(address, "ssh-ed25519", "AAAAkey2", path)).toBe(false);
    expect(verifyHostKey({ ...address, app: "app_10" }, "ssh-ed25519", "AAAAkey3", path)).toBe(true);
    expect(await readFile(path, "utf8")).toBe("[203.0.113.7]:8023 ssh-ed25519 AAAAkey3 app_10\n");
    expect(await readFile(path, "utf8")).not.toContain(TOKEN);
  });
});
