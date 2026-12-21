/**
 * The live vault, over a scripted `Process` and a temporary config
 * directory: the keychain commands it would run (the secret only ever on
 * standard input), the file it falls back to (0600), and what it lists. No
 * keychain is touched and no program is spawned.
 */
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ConnectionValues,
  ProcessFailed,
  type ProcessRequest,
  type ProcessResult,
  processInMemory,
  Vault,
  type VaultService,
} from "@bunny.net/domain";
import { NodeServices } from "@effect/platform-node";
import { ConfigProvider, Effect, Exit, Layer, Redacted } from "effect";
import { describe, expect, test } from "vitest";
import { KEYCHAIN_SERVICE, vaultOver } from "./vault.ts";

const SECRET = "vimeo-secret-token";
const values: ConnectionValues = { vimeoToken: SECRET };
const work = { source: "vimeo", name: "work" };

/** A fake keychain behind its commands: what `save` stored, by account, answered back to `read`. */
const scripted = (platform: "darwin" | "linux") => {
  const stored = new Map<string, string>();
  const calls: Array<ProcessRequest> = [];
  const answer = (request: ProcessRequest): Partial<ProcessResult> | ProcessFailed => {
    const account = request.args[request.args.indexOf(platform === "darwin" ? "-a" : "account") + 1] ?? "";
    if (platform === "darwin") {
      if (request.args[0] === "-i") {
        // `add-generic-password -U -s <service> -a <account> -X <hex>`
        const words = Redacted.value(request.input ?? Redacted.make(""))
          .trim()
          .split(" ");
        const hex = words[words.indexOf("-X") + 1] ?? "";
        stored.set(words[words.indexOf("-a") + 1] ?? "", Buffer.from(hex, "hex").toString("utf8"));
        return {};
      }
      if (request.args[0] === "find-generic-password") {
        const found = stored.get(account);
        if (found === undefined) return { exitCode: 44 };
        return { stdout: request.args.includes("-w") ? `${found}\n` : `keychain: "login"\n` };
      }
      stored.delete(account);
      return {};
    }
    if (request.args[0] === "store") stored.set(account, Redacted.value(request.input ?? Redacted.make("")));
    if (request.args[0] === "lookup") return stored.has(account) ? { stdout: stored.get(account) } : { exitCode: 1 };
    if (request.args[0] === "clear") stored.delete(account);
    return {};
  };
  return { stored, calls, layer: processInMemory(answer, calls) };
};

const setup = async (
  platform: string,
  process: Layer.Layer<import("@bunny.net/domain").Process>,
  env: Record<string, string> = {},
) => {
  const home = await mkdtemp(join(tmpdir(), "bunny-vault-"));
  const layer = vaultOver(platform).pipe(Layer.provide(process), Layer.provide(NodeServices.layer));
  const run = <A, E>(use: (vault: VaultService) => Effect.Effect<A, E>) =>
    Effect.runPromiseExit(
      Effect.flatMap(Vault, use).pipe(
        Effect.provide(layer),
        Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env: { HOME: home, ...env } })),
      ),
    );
  return { file: join(home, ".config", "bunny", "connections.json"), run };
};

const read = (exit: Exit.Exit<Redacted.Redacted<ConnectionValues> | undefined, unknown>) =>
  Exit.isSuccess(exit) && exit.value ? Redacted.value(exit.value) : undefined;

describe("macOS: the login keychain through `security`", () => {
  test("the secret goes on standard input, in hex, never as an argument; the index holds no value", async () => {
    const keychain = scripted("darwin");
    const { file, run } = await setup("darwin", keychain.layer);
    const saved = await run((vault) => vault.save(work, Redacted.make(values)));
    expect(saved).toEqual(
      Exit.succeed({ source: "vimeo", name: "work", savedAt: expect.any(String), store: "macOS Keychain" }),
    );
    expect(keychain.calls.map((call) => [call.command, ...call.args])).toEqual([
      ["security", "-i"],
      ["security", "find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", "vimeo:work"],
    ]);
    for (const call of keychain.calls) expect(call.args.join(" ")).not.toContain(SECRET);
    const sent = Redacted.value(keychain.calls[0]?.input ?? Redacted.make(""));
    expect(sent).toMatch(new RegExp(`^add-generic-password -U -s ${KEYCHAIN_SERVICE} -a vimeo:work -X [0-9a-f]+\\n$`));
    expect(sent).not.toContain(SECRET);

    const index = await readFile(file, "utf8");
    expect(index).not.toContain(SECRET);
    expect(JSON.parse(index)).toEqual({
      connections: [{ source: "vimeo", name: "work", savedAt: expect.any(String), store: "keychain" }],
    });
    expect((await stat(file)).mode & 0o777).toBe(0o600);

    expect(read(await run((vault) => vault.read(work)))).toEqual(values);
    expect(keychain.calls.at(-1)?.args).toEqual([
      "find-generic-password",
      "-s",
      KEYCHAIN_SERVICE,
      "-a",
      "vimeo:work",
      "-w",
    ]);
    expect(await run((vault) => vault.list())).toEqual(
      Exit.succeed([{ source: "vimeo", name: "work", savedAt: expect.any(String), store: "macOS Keychain" }]),
    );
    expect(await run((vault) => vault.remove(work))).toEqual(Exit.succeed(true));
    expect(keychain.calls.at(-1)?.args).toEqual([
      "delete-generic-password",
      "-s",
      KEYCHAIN_SERVICE,
      "-a",
      "vimeo:work",
    ]);
    expect(keychain.stored.size).toBe(0);
    expect(await run((vault) => vault.list())).toEqual(Exit.succeed([]));
    expect(await run((vault) => vault.read(work))).toEqual(Exit.succeed(undefined));
  });

  test("a keychain that can't give a value back fails naming the connection, not the value", async () => {
    const keychain = scripted("darwin");
    const { run } = await setup("darwin", keychain.layer);
    await run((vault) => vault.save(work, Redacted.make(values)));
    keychain.stored.clear();
    const exit = await run((vault) => vault.read(work));
    expect(Exit.isFailure(exit)).toBe(true);
    expect(JSON.stringify(exit)).toContain("Couldn't read the connection vimeo:work from macOS Keychain");
    expect(JSON.stringify(exit)).not.toContain(SECRET);
  });
});

describe("Linux: the Secret Service through `secret-tool`", () => {
  test("stored with the secret on standard input, looked up and cleared by service and account", async () => {
    const keychain = scripted("linux");
    const { run } = await setup("linux", keychain.layer);
    expect(await run((vault) => vault.save(work, Redacted.make(values)))).toEqual(
      Exit.succeed({ source: "vimeo", name: "work", savedAt: expect.any(String), store: "Secret Service" }),
    );
    expect(keychain.calls[0]?.args).toEqual([
      "store",
      "--label",
      "bunny.net CLI connection vimeo:work",
      "service",
      KEYCHAIN_SERVICE,
      "account",
      "vimeo:work",
    ]);
    expect(keychain.calls[0]?.input).toBeDefined();
    expect(read(await run((vault) => vault.read(work)))).toEqual(values);
    await run((vault) => vault.remove(work));
    expect(keychain.calls.at(-1)?.args).toEqual(["clear", "service", KEYCHAIN_SERVICE, "account", "vimeo:work"]);
  });

  test("without secret-tool, the values go to the file, readable by you only, and list says so", async () => {
    const calls: Array<ProcessRequest> = [];
    const missing = processInMemory(
      (request) => new ProcessFailed({ command: request.command, reason: "not found", missing: true }),
      calls,
    );
    const { file, run } = await setup("linux", missing);
    expect(await run((vault) => vault.save(work, Redacted.make(values)))).toEqual(
      Exit.succeed({ source: "vimeo", name: "work", savedAt: expect.any(String), store: `file ${file}` }),
    );
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(file, "utf8")).connections[0]).toMatchObject({ store: "file", values });
    expect(read(await run((vault) => vault.read(work)))).toEqual(values);
    expect(await run((vault) => vault.list())).toEqual(
      Exit.succeed([{ source: "vimeo", name: "work", savedAt: expect.any(String), store: `file ${file}` }]),
    );
  });
});

describe("the file store", () => {
  test("Windows has no keychain the CLI can hand a secret on standard input: the file, and no program runs", async () => {
    const calls: Array<ProcessRequest> = [];
    const { file, run } = await setup(
      "win32",
      processInMemory(() => ({}), calls),
    );
    expect(await run((vault) => vault.save(work, Redacted.make(values)))).toMatchObject(
      Exit.succeed({ store: `file ${file}` }),
    );
    expect(calls).toEqual([]);
  });

  test("BUNNYNET_CONNECTION_STORE=file keeps the keychain out of it", async () => {
    const keychain = scripted("darwin");
    const { file, run } = await setup("darwin", keychain.layer, { BUNNYNET_CONNECTION_STORE: "file" });
    expect(await run((vault) => vault.save(work, Redacted.make(values)))).toMatchObject(
      Exit.succeed({ store: `file ${file}` }),
    );
    expect(keychain.calls).toEqual([]);
  });

  test("XDG_CONFIG_HOME is where the index goes when it's set", async () => {
    const xdg = await mkdtemp(join(tmpdir(), "bunny-xdg-"));
    const { run } = await setup(
      "win32",
      processInMemory(() => ({})),
      { XDG_CONFIG_HOME: xdg },
    );
    await run((vault) => vault.save(work, Redacted.make(values)));
    expect((await stat(join(xdg, "bunny", "connections.json"))).mode & 0o777).toBe(0o600);
  });
});
