/**
 * The CLI's live adapters for this machine. `processLive` runs a real child
 * (this Node, nothing else, no network) to prove what it inherits; the
 * browser runs over the in-memory `Process`, so nothing is opened; the
 * workspace works in a temporary directory.
 */
import { lstat, mkdtemp, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Browser, type ProcessRequest, processInMemory, runProcess, Workspace } from "@bunny.net/domain";
import { NodeServices } from "@effect/platform-node";
import { Cause, Console, Effect, Exit, Layer, Redacted } from "effect";
import { describe, expect, test } from "vitest";
import { browserLive, childEnv, opener, processLive, progressLive, RunCredential, workspaceLive } from "./local.ts";
import { Terminals } from "./output.ts";

const live = processLive.pipe(Layer.provide(NodeServices.layer));
const node = (code: string, request: Partial<ProcessRequest> = {}) =>
  Effect.runPromise(
    runProcess({ command: process.execPath, args: ["-e", code], ...request }).pipe(Effect.provide(live)),
  );

describe("a child's environment", () => {
  test("never the CLI's key unless asked; what the request sets always", () => {
    const parent = { PATH: "/bin", BUNNYNET_API_KEY: "secret", BUNNY_API_KEY: "secret", HOME: "/home/me" };
    expect(childEnv(parent, {})).toEqual({ PATH: "/bin", HOME: "/home/me" });
    expect(childEnv(parent, { credentials: true })).toEqual(parent);
    expect(childEnv(parent, { env: { NODE_ENV: "production", BUNNYNET_API_KEY: "given" } })).toEqual({
      PATH: "/bin",
      HOME: "/home/me",
      NODE_ENV: "production",
      BUNNYNET_API_KEY: "given",
    });
  });

  test("a real child: output, exit code, and the key withheld", async () => {
    process.env.BUNNYNET_API_KEY = "test-key-not-real";
    try {
      const withheld = await node("console.log(process.env.BUNNYNET_API_KEY ?? 'none'); process.exit(3)");
      expect(withheld).toEqual({ exitCode: 3, stdout: "none\n", stderr: "" });
      const asked = await node("console.log(process.env.BUNNYNET_API_KEY)", { credentials: true });
      expect(asked.stdout).toBe("test-key-not-real\n");
    } finally {
      delete process.env.BUNNYNET_API_KEY;
    }
  });

  test("credentials on stdin: the run's key reaches the child's input, never its environment or arguments", async () => {
    const reads =
      "let k='';process.stdin.on('data',c=>k+=c).on('end',()=>console.log(k, process.env.BUNNYNET_API_KEY ?? 'none'))";
    const withKey = processLive.pipe(
      Layer.provide(NodeServices.layer),
      Layer.provide(Layer.succeed(RunCredential, Redacted.make("run-key-not-real"))),
    );
    const request = { command: process.execPath, args: ["-e", reads], credentials: "stdin" as const };
    const given = await Effect.runPromise(runProcess(request).pipe(Effect.provide(withKey)));
    expect(given.stdout).toBe("run-key-not-real none\n");

    // A run without a key (no account behind it) can't start such a child.
    const exit = await Effect.runPromiseExit(runProcess(request).pipe(Effect.provide(live)));
    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({ _tag: "ProcessFailed" });
  });

  test("a request's input reaches the child on standard input, and nowhere else", async () => {
    const reads = "let t='';process.stdin.on('data',d=>t+=d).on('end',()=>console.log(t, process.argv.length))";
    const given = await node(reads, { input: Redacted.make("keychain-secret-not-real") });
    expect(given.stdout).toBe("keychain-secret-not-real 1\n");
  });

  test("a program that isn't there is ProcessFailed, missing", async () => {
    const exit = await Effect.runPromiseExit(
      runProcess({ command: "bunny-no-such-program", args: [] }).pipe(Effect.provide(live)),
    );
    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({ _tag: "ProcessFailed", missing: true });
  });
});

describe("the browser", () => {
  test("each platform's opener, the URL one argument", () => {
    expect(opener("darwin", "https://a.b/?x=1&y=2")).toEqual({ command: "open", args: ["https://a.b/?x=1&y=2"] });
    expect(opener("linux", "https://a.b/")).toEqual({ command: "xdg-open", args: ["https://a.b/"] });
    expect(opener("win32", "https://a.b/?x=1&y=2")).toEqual({
      command: "cmd",
      args: ["/c", "start", '""', "https://a.b/?x=1^&y=2"],
    });
  });

  test("runs the opener through Process; never for a URL that isn't http(s)", async () => {
    const ran: Array<ProcessRequest> = [];
    const layer = browserLive.pipe(Layer.provide(processInMemory(() => ({}), ran)));
    const open = (url: string) =>
      Effect.runPromiseExit(Browser.use((browser) => browser.open(url)).pipe(Effect.provide(layer)));
    expect(Exit.isSuccess(await open("https://dash.bunny.net/"))).toBe(true);
    expect(Exit.isFailure(await open("file:///etc/passwd"))).toBe(true);
    expect(ran.map((request) => request.args.at(-1))).toEqual(["https://dash.bunny.net/"]);
  });
});

describe("progress", () => {
  const shown = async (stderr: boolean) => {
    const lines: Array<string> = [];
    const console = {
      ...globalThis.console,
      error: (line: string) => void lines.push(line),
    } as unknown as Console.Console;
    await Effect.runPromise(
      Effect.forEach(
        [
          { _tag: "Started", what: "it" },
          { _tag: "Polled", what: "it", attempt: 1, elapsed: 1000 },
          { _tag: "Finished", what: "it", outcome: "ready", attempts: 2, elapsed: 2500 },
          { _tag: "Finished", what: "it", outcome: "timed-out", attempts: 9, elapsed: 20_000 },
          { _tag: "Finished", what: "it", outcome: "planned", attempts: 0, elapsed: 0 },
        ] as const,
        (event) => progressLive.report(event),
      ).pipe(
        Effect.provideService(Console.Console, console),
        Effect.provideService(Terminals, { stdout: false, stderr }),
      ),
    );
    return lines;
  };

  test("a line when it starts and when it ends, on stderr, only when someone's watching", async () => {
    expect(await shown(true)).toEqual([
      "Waiting for it...",
      "Done waiting for it (2s 500ms)",
      "Gave up waiting for it after 20s",
    ]);
    expect(await shown(false)).toEqual([]);
  });
});

describe("the workspace", () => {
  test("reads, writes privately, lists and removes inside the working directory, never outside it", async () => {
    const previous = process.cwd();
    const dir = await mkdtemp(join(tmpdir(), "bunny-workspace-"));
    const outside = await mkdtemp(join(tmpdir(), "bunny-outside-"));
    process.chdir(dir);
    try {
      await writeFile(join(outside, "secret"), "x");
      await symlink(join(outside, "secret"), join(dir, "link"));
      const layer = workspaceLive.pipe(Layer.provide(NodeServices.layer));
      const run = <A, E>(use: (workspace: Workspace["Service"]) => Effect.Effect<A, E>) =>
        Effect.runPromiseExit(Workspace.use(use).pipe(Effect.provide(layer)));
      expect(await run((workspace) => workspace.write("app/.env", "A=1\n", { private: true }))).toEqual(Exit.void);
      expect((await stat(join(dir, "app/.env"))).mode & 0o777).toBe(0o600);
      expect(await run((workspace) => workspace.list("app"))).toEqual(Exit.succeed([".env"]));
      expect(await run((workspace) => workspace.read("app/.env"))).toEqual(Exit.succeed("A=1\n"));
      expect(await run((workspace) => workspace.read("app/none"))).toEqual(Exit.succeed(undefined));
      // A directory's files, listed with sizes, under it; never version control or installed packages.
      await run((workspace) => workspace.write("app/dist/assets/a.js", "x"));
      await run((workspace) => workspace.write("app/dist/node_modules/m.js", "y"));
      const built = await run((workspace) => workspace.files("app/dist"));
      expect(Exit.map(built, ({ files }) => files.map((file) => [file.path, file.size]))).toEqual(
        Exit.succeed([["assets/a.js", 1]]),
      );
      await symlink(join(outside, "secret"), join(dir, "app/dist/linked"));
      const linked = await run((workspace) => workspace.files("app/dist"));
      expect(Exit.map(linked, ({ links }) => links)).toEqual(Exit.succeed(["linked"]));
      await symlink(outside, join(dir, "elsewhere"));
      expect(Exit.isFailure(await run((workspace) => workspace.files("elsewhere")))).toBe(true);
      expect(await run((workspace) => workspace.files("app/none"))).toEqual(Exit.succeed({ files: [] }));
      expect(Exit.isFailure(await run((workspace) => workspace.files("..")))).toBe(true);
      expect(await run((workspace) => workspace.remove("app"))).toEqual(Exit.void);
      expect(await run((workspace) => workspace.exists("app"))).toEqual(Exit.succeed(false));
      // Out of the directory, by path or through a symbolic link: refused, and nothing outside changes.
      expect(Exit.isFailure(await run((workspace) => workspace.write("../escape", "x")))).toBe(true);
      expect(Exit.isFailure(await run((workspace) => workspace.write("link", "y")))).toBe(true);
      expect(await readFile(join(outside, "secret"), "utf8")).toBe("x");
      expect((await lstat(join(dir, "link"))).isSymbolicLink()).toBe(true);
    } finally {
      process.chdir(previous);
    }
  });
});
