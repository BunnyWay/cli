/**
 * The local ports' adapters that need no machine: planning (what a dry run
 * runs, records and opens), the test adapters every other test builds on,
 * git read through `Process`, the probe over a fake `HttpClient`, and what
 * an interface that doesn't offer them gets. Nothing is spawned or fetched.
 */
import { createHash } from "node:crypto";
import { Cause, Effect, Exit, Layer, Option } from "effect";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import { describe, expect, test } from "vitest";
import {
  Browser,
  browserInMemory,
  browserPlanning,
  commandLine,
  Git,
  type GitLog,
  gitInMemory,
  gitOverProcess,
  gitPlanning,
  hex,
  insideWorkspace,
  joinPath,
  localUnavailable,
  makeLocalPlan,
  Probe,
  ProbeFailed,
  ProcessFailed,
  type ProcessRequest,
  probeHttp,
  probeInMemory,
  processInMemory,
  processPlanning,
  runProcess,
  sendWeb,
  sha256,
  type WebCall,
  WebFailed,
  Workspace,
  webHttp,
  webInMemory,
  webJson,
  webPlanning,
  webText,
  workspaceInMemory,
  workspacePlanning,
} from "./index.ts";

const SHA = "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d";

describe("Process", () => {
  test("the test adapter answers by request and records each one; a missing program fails", async () => {
    const calls: Array<ProcessRequest> = [];
    const layer = processInMemory(
      (request) =>
        request.command === "npm"
          ? { stdout: "built\n" }
          : new ProcessFailed({ command: request.command, reason: "ENOENT", missing: true }),
      calls,
    );
    const built = await Effect.runPromise(
      runProcess({ command: "npm", args: ["run", "build"] }).pipe(Effect.provide(layer)),
    );
    expect(built).toEqual({ exitCode: 0, stdout: "built\n", stderr: "" });
    const exit = await Effect.runPromiseExit(runProcess({ command: "pnpm", args: [] }).pipe(Effect.provide(layer)));
    const failure = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
    expect(failure).toMatchObject({ _tag: "ProcessFailed", missing: true });
    expect((failure as ProcessFailed).message).toBe("pnpm isn't installed, or isn't on your PATH");
    expect(calls.map((call) => call.command)).toEqual(["npm", "pnpm"]);
  });

  test("a dry run runs what only reads, and records the rest without running it", async () => {
    const plan = makeLocalPlan();
    const calls: Array<ProcessRequest> = [];
    const layer = processPlanning(plan).pipe(Layer.provide(processInMemory(() => ({ stdout: "real" }), calls)));
    const results = await Effect.runPromise(
      Effect.all([
        runProcess({ command: "git", args: ["rev-parse", "HEAD"], readOnly: true }),
        runProcess({ command: "npm", args: ["run", "build"], cwd: "site" }),
        runProcess({ command: "sh", args: ["-c", "echo it's"] }),
      ]).pipe(Effect.provide(layer)),
    );
    expect(results.map((result) => result.stdout)).toEqual(["real", "", ""]);
    expect(calls.map((call) => call.command)).toEqual(["git"]);
    expect(plan.steps).toEqual(["would run `npm run build` in site", "would run `sh -c 'echo it'\\''s'`"]);
  });

  test("a command line reads as typed", () => {
    expect(commandLine({ command: "git", args: ["commit", "-m", "two words"] })).toBe("git commit -m 'two words'");
  });
});

describe("Git", () => {
  /** `git`, answering rev-parse and status as a repository in `state` would. */
  const fakeGit = (
    state: "clean" | "dirty" | "no-repo" | "no-git" | "status-fails",
    calls: Array<ProcessRequest> = [],
  ) =>
    gitOverProcess.pipe(
      Layer.provide(
        processInMemory((request) => {
          if (state === "no-git") return new ProcessFailed({ command: "git", reason: "ENOENT", missing: true });
          if (request.args[0] === "rev-parse") {
            return state === "no-repo"
              ? { exitCode: 128, stderr: "fatal: not a git repository" }
              : { stdout: `/work/site\n${SHA}\n` };
          }
          if (state === "status-fails") return { exitCode: 1 };
          return { stdout: state === "dirty" ? " M index.html\n?? new.txt\n" : "" };
        }, calls),
      ),
    );
  const repository = (layer: Layer.Layer<Git>) =>
    Effect.runPromise(Git.use((git) => git.repository("/work/site/dist")).pipe(Effect.provide(layer)));

  test("over Process: the root, the full sha, and whether it's clean, asked read-only in the directory", async () => {
    const calls: Array<ProcessRequest> = [];
    expect(await repository(fakeGit("clean", calls))).toEqual(
      Option.some({ root: "/work/site", sha: SHA, dirty: false }),
    );
    expect(calls).toEqual([
      {
        command: "git",
        args: ["rev-parse", "--show-toplevel", "HEAD"],
        cwd: "/work/site/dist",
        io: "capture",
        readOnly: true,
      },
      { command: "git", args: ["status", "--porcelain"], cwd: "/work/site/dist", io: "capture", readOnly: true },
    ]);
    expect(await repository(fakeGit("dirty"))).toEqual(Option.some({ root: "/work/site", sha: SHA, dirty: true }));
  });

  test("not a repository, or no git at all: none; a status it can't give counts as dirty", async () => {
    expect(await repository(fakeGit("no-repo"))).toEqual(Option.none());
    expect(await repository(fakeGit("no-git"))).toEqual(Option.none());
    expect(await repository(fakeGit("status-fails"))).toEqual(
      Option.some({ root: "/work/site", sha: SHA, dirty: true }),
    );
  });

  test("the test adapter answers one repository and records what it was asked about", async () => {
    const asked: Array<string> = [];
    expect(await repository(gitInMemory({ root: "/r", sha: SHA, dirty: false }, asked))).toEqual(
      Option.some({ root: "/r", sha: SHA, dirty: false }),
    );
    expect(await repository(gitInMemory(undefined))).toEqual(Option.none());
    expect(asked).toEqual(["/work/site/dist"]);
  });
});

describe("Git's changes", () => {
  test("over Process: a shallow clone (the URL after --), and init in the directory; a refusal is GitFailed", async () => {
    const calls: Array<ProcessRequest> = [];
    const layer = gitOverProcess.pipe(
      Layer.provide(
        processInMemory(
          (request) =>
            request.args.includes("https://example.com/missing")
              ? { exitCode: 128, stderr: "Cloning into 'x'...\nfatal: repository not found\n" }
              : {},
          calls,
        ),
      ),
    );
    await Effect.runPromise(
      Git.use((git) =>
        Effect.andThen(git.clone("https://github.com/BunnyWay/es-empty-script", "my-script"), git.init("my-script")),
      ).pipe(Effect.provide(layer)),
    );
    expect(calls).toEqual([
      {
        command: "git",
        args: ["clone", "--depth", "1", "--", "https://github.com/BunnyWay/es-empty-script", "my-script"],
        io: "capture",
      },
      { command: "git", args: ["init"], cwd: "my-script" },
    ]);
    const exit = await Effect.runPromiseExit(
      Git.use((git) => git.clone("https://example.com/missing", "x")).pipe(Effect.provide(layer)),
    );
    const failure = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
    expect(failure).toMatchObject({ _tag: "GitFailed", reason: "fatal: repository not found" });
  });

  test("a dry run reads the repository and records a clone or init without running either", async () => {
    const plan = makeLocalPlan();
    const log: GitLog = { cloned: [], initialised: [] };
    const layer = gitPlanning(plan).pipe(
      Layer.provide(gitInMemory({ root: "/r", sha: SHA, dirty: false }, [], { log })),
    );
    const found = await Effect.runPromise(
      Git.use((git) =>
        Effect.gen(function* () {
          yield* git.clone("https://github.com/BunnyWay/es-empty-script", "my script");
          yield* git.init("my script");
          return yield* git.repository("my script");
        }),
      ).pipe(Effect.provide(layer)),
    );
    expect(Option.isSome(found)).toBe(true);
    expect(log).toEqual({ cloned: [], initialised: [] });
    expect(plan.steps).toEqual([
      "would run `git clone --depth 1 -- https://github.com/BunnyWay/es-empty-script 'my script'`",
      "would run `git init` in my script",
    ]);
  });
});

describe("Workspace", () => {
  test("paths stay inside the working directory", async () => {
    const clean = (path: string) => Effect.runPromiseExit(insideWorkspace(path));
    expect(await clean("./a//b/")).toEqual(Exit.succeed("a/b"));
    for (const path of ["/etc/passwd", "../up", "a/../../b", "", ".", "C:\\x"]) {
      expect(Exit.isFailure(await clean(path)), path).toBe(true);
    }
    expect(joinPath("my-script", "./.github", "")).toBe("my-script/.github");
  });

  test("the test adapter: files by path, directories by prefix, writes and removes", async () => {
    const files = new Map([
      ["app/package.json", "{}"],
      ["app/.github/workflows/ci.yml", "on: push"],
    ]);
    const privateFiles = new Set<string>();
    const result = await Effect.runPromise(
      Workspace.use((workspace) =>
        Effect.gen(function* () {
          const before = yield* workspace.list("app");
          yield* workspace.remove("app/.github");
          yield* workspace.write("app/.env", "A=1\n", { private: true });
          return {
            before,
            after: yield* workspace.list("app"),
            there: yield* workspace.exists("app"),
            missing: yield* workspace.read("app/nope"),
            env: yield* workspace.read("app/.env"),
          };
        }),
      ).pipe(Effect.provide(workspaceInMemory(files, { privateFiles }))),
    );
    expect(result).toEqual({
      before: [".github", "package.json"],
      after: [".env", "package.json"],
      there: true,
      missing: undefined,
      env: "A=1\n",
    });
    expect([...privateFiles]).toEqual(["app/.env"]);
  });

  test("a dry run reads through and records changes, only of what's there to remove", async () => {
    const plan = makeLocalPlan();
    const files = new Map([["app/.git/HEAD", "x"]]);
    const layer = workspacePlanning(plan).pipe(Layer.provide(workspaceInMemory(files)));
    await Effect.runPromise(
      Workspace.use((workspace) =>
        Effect.gen(function* () {
          yield* workspace.remove("app/.git");
          yield* workspace.remove("app/.changeset");
          yield* workspace.write(".env", "A=1\n", { private: true });
        }),
      ).pipe(Effect.provide(layer)),
    );
    expect(plan.steps).toEqual(["would remove app/.git", "would write .env (readable by you only)"]);
    expect([...files.keys()]).toEqual(["app/.git/HEAD"]);
  });
});

describe("Browser", () => {
  const open = (layer: Layer.Layer<Browser>, url: string) =>
    Effect.runPromiseExit(Browser.use((browser) => browser.open(url)).pipe(Effect.provide(layer)));

  test("only http and https URLs are opened, by every adapter", async () => {
    const opened: Array<string> = [];
    const plan = makeLocalPlan();
    for (const layer of [browserInMemory(opened), browserPlanning(plan)]) {
      expect(Exit.isSuccess(await open(layer, "https://dash.bunny.net/sites/42"))).toBe(true);
      for (const url of ["file:///etc/passwd", "javascript:alert(1)", "not a url"]) {
        const exit = await open(layer, url);
        expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({ _tag: "BrowserFailed", url });
      }
    }
    expect(opened).toEqual(["https://dash.bunny.net/sites/42"]);
    expect(plan.steps).toEqual(["would open https://dash.bunny.net/sites/42"]);
  });
});

describe("Probe", () => {
  /** An HttpClient that answers every request with `headers`, recording what it was sent. */
  const fakeHttp = (answer: "ok" | "down", sent: Array<{ url: string; headers: Record<string, string> }>) =>
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.suspend(() => {
          sent.push({ url: request.url, headers: { ...request.headers } });
          return answer === "down"
            ? Effect.fail(
                new HttpClientError.HttpClientError({
                  reason: new HttpClientError.TransportError({ request, description: "ENOTFOUND" }),
                }),
              )
            : Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  new Response("<h1>404</h1>", { status: 404, headers: { "X-Bunny-Deploy": "1a2b3c4d" } }),
                ),
              );
        }),
      ),
    );
  const get = (layer: Layer.Layer<Probe>, url: string) =>
    Effect.runPromiseExit(Probe.use((probe) => probe.get(url)).pipe(Effect.provide(layer)));

  test("over HTTP: the status and headers (names in lower case), and nothing it wasn't told to send", async () => {
    const sent: Array<{ url: string; headers: Record<string, string> }> = [];
    const exit = await get(
      probeHttp.pipe(Layer.provide(fakeHttp("ok", sent))),
      "https://site.b-cdn.net/__bunny_promote/x-0",
    );
    expect(exit).toEqual(
      Exit.succeed({ status: 404, headers: expect.objectContaining({ "x-bunny-deploy": "1a2b3c4d" }) }),
    );
    expect(sent).toEqual([
      { url: "https://site.b-cdn.net/__bunny_promote/x-0", headers: { "cache-control": "no-cache" } },
    ]);
  });

  test("no answer is ProbeFailed, saying why", async () => {
    const exit = await get(probeHttp.pipe(Layer.provide(fakeHttp("down", []))), "https://nowhere.example");
    const failure = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
    expect(failure).toBeInstanceOf(ProbeFailed);
    expect((failure as ProbeFailed).message).toMatch(/^No answer from https:\/\/nowhere\.example: /);
  });

  test("the test adapter answers by URL and try, and records each", async () => {
    const probed: Array<string> = [];
    const layer = probeInMemory((url, call) => (call === 0 ? undefined : { status: 200, headers: { url } }), probed);
    expect(Exit.isFailure(await get(layer, "https://a"))).toBe(true);
    expect(await get(layer, "https://b")).toEqual(Exit.succeed({ status: 200, headers: { url: "https://b" } }));
    expect(probed).toEqual(["https://a", "https://b"]);
  });
});

describe("Web", () => {
  const sent: Array<{ method: string; url: string; headers: Record<string, string>; body: string }> = [];
  const fakeHttp = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.suspend(() => {
        const body = request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
        sent.push({ method: request.method, url: request.url, headers: { ...request.headers }, body });
        return request.url.includes("down")
          ? Effect.fail(
              new HttpClientError.HttpClientError({
                reason: new HttpClientError.TransportError({ request, description: "ECONNREFUSED" }),
              }),
            )
          : Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response('{"ok":true}', { status: 201, headers: { Location: "https://up.example/files/1" } }),
              ),
            );
      }),
    ),
  );

  test("over HTTP: the request as given (headers, body), the answer's status, headers and body", async () => {
    sent.length = 0;
    const answer = await Effect.runPromise(
      sendWeb({
        method: "POST",
        url: "https://up.example/files",
        headers: { Authorization: "Bearer token", "Content-Type": "application/json" },
        body: '{"a":1}',
      }).pipe(Effect.provide(webHttp.pipe(Layer.provide(fakeHttp)))),
    );
    expect(answer.status).toBe(201);
    expect(answer.headers.location).toBe("https://up.example/files/1");
    expect(webJson(answer)).toEqual({ ok: true });
    expect(webText(answer)).toBe('{"ok":true}');
    expect(sent).toEqual([
      {
        method: "POST",
        url: "https://up.example/files",
        headers: expect.objectContaining({ authorization: "Bearer token" }),
        body: '{"a":1}',
      },
    ]);
  });

  test("no answer is WebFailed, naming the host only (a URL's query can hold a signature)", async () => {
    const exit = await Effect.runPromiseExit(
      sendWeb({ method: "GET", url: "https://down.example/x?X-Amz-Signature=secret" }).pipe(
        Effect.provide(webHttp.pipe(Layer.provide(fakeHttp))),
      ),
    );
    const failure = Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined;
    expect(failure).toBeInstanceOf(WebFailed);
    expect((failure as WebFailed).message).toMatch(/^No answer from down\.example: /);
    expect((failure as WebFailed).message).not.toContain("secret");
  });

  test("a dry run sends what changes nothing and plans the rest, without the query", async () => {
    const calls: Array<WebCall> = [];
    const plan = makeLocalPlan();
    const layer = webPlanning(plan).pipe(Layer.provide(webInMemory(() => ({ json: { data: [] } }), calls)));
    const run = (request: Parameters<typeof sendWeb>[0]) =>
      Effect.runPromise(sendWeb(request).pipe(Effect.provide(layer)));

    expect((await run({ method: "GET", url: "https://api.example/videos" })).status).toBe(200);
    expect((await run({ method: "POST", url: "https://oauth.example/token", readOnly: true })).status).toBe(200);
    expect((await run({ method: "POST", url: "https://up.example/files?sig=secret" })).status).toBe(204);
    expect(
      (await run({ method: "PATCH", url: "https://up.example/files/1", purpose: "upload 10 B of video v" })).status,
    ).toBe(204);
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "GET https://api.example/videos",
      "POST https://oauth.example/token",
    ]);
    expect(plan.steps).toEqual(["would POST https://up.example/files", "would upload 10 B of video v"]);
  });

  test("the test adapter answers by request, records each without a binary body, and can be unreachable", async () => {
    const calls: Array<WebCall> = [];
    const layer = webInMemory(
      (request, call) =>
        call === 0
          ? { status: 200, headers: { "Upload-Offset": "3" } }
          : new WebFailed({ url: request.url, reason: "down" }),
      calls,
    );
    const first = await Effect.runPromise(
      sendWeb({ method: "PATCH", url: "https://a", body: new Uint8Array(3) }).pipe(Effect.provide(layer)),
    );
    expect(first.headers).toEqual({ "upload-offset": "3" });
    const second = await Effect.runPromiseExit(
      sendWeb({ method: "GET", url: "https://b" }).pipe(Effect.provide(layer)),
    );
    expect(Exit.isFailure(second)).toBe(true);
    expect(calls).toEqual([
      { method: "PATCH", url: "https://a", headers: {}, body: 3 },
      { method: "GET", url: "https://b", headers: {} },
    ]);
  });
});

describe("hashing", () => {
  test("hex is lower case, two digits a byte", () => {
    expect(hex(new Uint8Array([0, 15, 255]))).toBe("000fff");
    expect(hex(new Uint8Array([171, 205]).buffer)).toBe("abcd");
  });

  test("sha256 hashes text as UTF-8 and bytes as they are, the same as Node's", async () => {
    const expected = createHash("sha256").update("héllo").digest("hex");
    expect(await Effect.runPromise(sha256("héllo"))).toBe(expected);
    expect(await Effect.runPromise(sha256(new TextEncoder().encode("héllo")))).toBe(expected);
  });
});

describe("an interface that doesn't offer them", () => {
  test("process, git, browser and workspace die saying where: no action reaches them there", async () => {
    const layer = localUnavailable("the MCP server");
    const exit = await Effect.runPromiseExit(runProcess({ command: "ls", args: [] }).pipe(Effect.provide(layer)));
    expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true);
    expect(String(Cause.squash((exit as Exit.Failure<never, never>).cause))).toContain(
      "process isn't available in the MCP server",
    );
  });
});
