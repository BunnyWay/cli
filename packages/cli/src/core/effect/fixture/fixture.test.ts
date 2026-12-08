import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NotLoggedIn } from "@bunny.net/effect-kit/api";
import {
  type ExampleFake,
  exampleFake,
  fakeApi,
  fixedAccount,
} from "@bunny.net/effect-kit/testing";
import { Data, Effect, Layer, Redacted } from "effect";
import { Account } from "@/core/effect/account.ts";
import { sharedErrors } from "@/core/effect/api-failures.ts";
import { Browser } from "@/core/effect/browser.ts";
import { apiCredentialLayer } from "@/core/effect/credential.ts";
import { effectCommands } from "@/core/effect/define-effect-command.ts";
import { traceLine } from "@/core/effect/http.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { type EdgeServices, hostLayer } from "@/core/effect/layer.ts";
import { liveInteractivity, liveOutput } from "@/core/effect/live.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { runInProcess } from "@/core/effect/testing/run-in-process.ts";
import {
  CANCEL,
  type ScriptedAnswer,
  scriptedPrompt,
} from "@/core/effect/testing/scripted-prompt.ts";
import { logger } from "@/core/logger.ts";
import type { GlobalArgs } from "@/core/types.ts";
import { fixtureCli } from "./main.ts";
import { widgetsNamespace } from "./widgets.ts";

/**
 * The reuse fixture: a family that is not scripting, run through the same
 * bridge, credential, transport, prompt and output as a real one.
 *
 * In-process runs take a scripted prompt, which a spawned process cannot
 * have. Spawned runs show what only a real process shows: the exit status,
 * the signal, and every byte that reaches stdout and stderr.
 */

const API_KEY = "canary-api-key-91ab";
const ZONE_PASSWORD = "canary-zone-password-3e7a";
const DEPLOYMENT_KEY = "canary-deployment-key-5f1c";
const SECRET = "canary-secret-value-77d0";
const CERTIFICATE_KEY = "canary-certificate-key-c4d2";

// ---------------------------------------------------------------------------
// In process
// ---------------------------------------------------------------------------

interface InProcessOptions {
  readonly answers?: ReadonlyArray<ScriptedAnswer>;
  readonly fake?: ExampleFake;
}

const inProcess = async (
  argv: ReadonlyArray<string>,
  options: InProcessOptions = {},
) => {
  const fake = options.fake ?? exampleFake({ deploymentKey: DEPLOYMENT_KEY });
  const scripted = scriptedPrompt(options.answers ?? []);
  const opened: string[] = [];
  let layers = 0;
  const edge = (args: GlobalArgs): Layer.Layer<EdgeServices> =>
    Layer.mergeAll(
      Layer.succeed(Prompt, scripted.prompt),
      Layer.succeed(Output, liveOutput),
      Layer.succeed(Interactivity, liveInteractivity),
      Layer.succeed(Browser, {
        open: (url) => Effect.sync(() => void opened.push(url)),
      }),
      hostLayer,
      apiCredentialLayer(args),
      // No command of the fixture asks for the account: a fixed one, so that nothing here can send `GET /user`.
      Layer.succeed(Account, fixedAccount("fixture-account")),
      Layer.unwrapEffect(
        Effect.map(
          fakeApi(fake.handler, {
            userAgent: "bunny-cli/test",
            ...(args.verbose
              ? { trace: (event) => logger.debug(traceLine(event), true) }
              : {}),
          }).inMemory,
          (mount) => mount.http,
        ),
      ),
    );
  const run = await runInProcess(() =>
    fixtureCli(
      ["widgets", ...argv, "--api-key", API_KEY],
      [
        widgetsNamespace({
          edge,
          zoneAccess: Effect.succeed({
            credential: Redacted.make(ZONE_PASSWORD),
            baseUrl: "http://zone.test",
          }),
          onLayerBuilt: () => {
            layers += 1;
          },
        }),
      ],
      false,
    ).parseAsync(),
  );
  return {
    ...run,
    seen: fake.seen(),
    widgets: fake.widgets(),
    asked: scripted.asked(),
    unused: scripted.unused(),
    layers,
  };
};

const sent = (run: { seen: ReturnType<ExampleFake["seen"]> }) =>
  run.seen.map((request) => `${request.method} ${request.url}`);

describe("a staged command", () => {
  test("prints its text, exits 0, builds one layer and sends the account key to the account's host", async () => {
    const run = await inProcess(["show", "7"]);
    expect(run).toMatchObject({
      exitCode: 0,
      stdout: "7  seven\n",
      stderr: "",
    });
    expect(run.layers).toBe(1);
    expect(run.seen).toEqual([
      {
        method: "GET",
        url: "https://api.bunny.net/widget/7",
        accessKey: API_KEY,
        // What the old stack sends, and nothing the platform's client would add (`traceparent`, `b3`).
        headers: ["accesskey", "user-agent"],
        body: undefined,
      },
    ]);
  });

  test("prints its JSON document, compact when the command says so, and nothing the document does not define", async () => {
    const run = await inProcess(["show", "7", "--output", "json"]);
    expect(run.stdout).toBe(
      '{"id":7,"name":"seven","createdAt":"2026-01-02T03:04:05.000Z"}\n',
    );
    expect(run.exitCode).toBe(0);
  });

  test("prints pretty JSON by default", async () => {
    const run = await inProcess(["add", "eight", "--output", "json"]);
    expect(run.stdout).toBe(
      `${JSON.stringify({ id: 100, name: "eight", createdAt: "2026-02-03T04:05:06.000Z" }, null, 2)}\n`,
    );
    expect(run.seen.map((request) => request.body)).toEqual([
      { Name: "eight", Secret: "" },
    ]);
  });

  test("sends a second client's requests to its own host with its own credential", async () => {
    const run = await inProcess(["both"]);
    expect(run.stdout).toBe("seven, seven\n");
    expect(run.seen.map((request) => [request.url, request.accessKey])).toEqual(
      [
        ["https://api.bunny.net/widget/7", API_KEY],
        ["http://zone.test/widget/7", ZONE_PASSWORD],
      ],
    );
  });

  test("a domain error with a status in its table entry is an API error: exit 1, and the status in the JSON error document", async () => {
    const text = await inProcess(["show", "999"]);
    expect(text).toMatchObject({
      exitCode: 1,
      stdout: "",
      stderr: "✖ Widget 999 not found.\n",
    });
    const json = await inProcess(["show", "999", "--output", "json"]);
    expect(json).toMatchObject({
      exitCode: 1,
      stdout: '{"error":"Widget 999 not found.","status":404}\n',
      stderr: "",
    });
  });

  test("a rejection carries the API's message, its field and its validation errors to the user", async () => {
    const fake = exampleFake();
    fake.answerNext(() =>
      Response.json(
        {
          title: "Validation failed",
          detail: "The widget is not valid.",
          errors: [{ field: "name", message: "is too long" }],
        },
        { status: 422 },
      ),
    );
    const text = await inProcess(["add", "eight"], { fake });
    expect(text).toMatchObject({
      exitCode: 1,
      stdout: "",
      stderr: "✖ The widget is not valid.\n  name: is too long\n",
    });

    const taken = await inProcess(["add", "seven", "--output", "json"]);
    expect(taken).toMatchObject({
      exitCode: 1,
      stdout:
        '{"error":"A widget with this name already exists.","status":400,"field":"Name"}\n',
    });
  });

  test("a 401 is reworded with where the key came from, as for every command of the CLI", async () => {
    const fake = exampleFake();
    fake.answerNext(() => new Response(null, { status: 401 }));
    const run = await inProcess(["show", "7"], { fake });
    expect(run).toMatchObject({
      exitCode: 1,
      stderr:
        "✖ Unauthorized. Your API key was rejected.\nThe key came from --api-key. Fix it, or drop the flag and run `bunny login`.\n",
    });
  });

  test("exits 1 after printing its output in full when exitCode says so, with no error document", async () => {
    const text = await inProcess(["check", "7", "999"]);
    expect(text).toMatchObject({
      exitCode: 1,
      stdout: "7  found\n999  missing\n",
      stderr: "",
    });
    const json = await inProcess(["check", "7", "999", "--output", "json"]);
    expect(json.exitCode).toBe(1);
    expect(JSON.parse(json.stdout)).toEqual({
      widgets: [
        { id: 7, found: true },
        { id: 999, found: false },
      ],
    });
    const fine = await inProcess(["check", "7"]);
    expect(fine).toMatchObject({ exitCode: 0, stdout: "7  found\n" });
  });
});

describe("a confirmation", () => {
  test("declined: prints Cancelled., exits 0 and sends no write", async () => {
    const run = await inProcess(["remove", "7"], { answers: [false] });
    expect(run).toMatchObject({
      exitCode: 0,
      stdout: "Cancelled.\n",
      stderr: "",
    });
    expect(sent(run)).toEqual([]);
    expect(run.asked).toEqual([
      { operation: "gate", message: "Remove widget 7?" },
    ]);
    expect(run.unused).toEqual([]);
  });

  test("accepted: the control, the write is sent, and the after stage runs once the output is printed", async () => {
    const run = await inProcess(["remove", "7"], { answers: [true, true] });
    expect(run).toMatchObject({
      exitCode: 0,
      stdout: "",
      stderr: "✓ Removed widget 7.\nℹ Backups of widget 7 would be removed.\n",
    });
    expect(sent(run)).toEqual(["DELETE https://api.bunny.net/widget/7"]);
    expect(run.widgets).toEqual([]);
    expect(run.asked.map((prompt) => prompt.operation)).toEqual([
      "gate",
      "offer",
    ]);
    expect(run.unused).toEqual([]);
  });

  test("an offer left unanswered is a no, and the command still succeeds", async () => {
    const run = await inProcess(["remove", "7"], { answers: [true, CANCEL] });
    expect(run).toMatchObject({ exitCode: 0, stderr: "✓ Removed widget 7.\n" });
  });

  test("under JSON the after stage does not run, so nothing follows the document and no prompt opens for it", async () => {
    const run = await inProcess(["remove", "7", "--force", "--output", "json"]);
    expect(run).toMatchObject({
      exitCode: 0,
      stdout: '{\n  "removed": 7\n}\n',
      stderr: "",
    });
    expect(run.asked).toEqual([]);
  });

  test("one command words a cancelled pick and an unanswerable gate differently, and both exit 1 with no write", async () => {
    const pick = await inProcess(["remove"], { answers: [CANCEL] });
    expect(pick).toMatchObject({ exitCode: 1, stderr: "✖ Cancelled.\n" });
    expect(pick.asked).toEqual([
      { operation: "select", message: "Which widget?", choices: ["Widget 7"] },
    ]);

    const gate = await inProcess(["remove"], { answers: [7, CANCEL] });
    expect(gate).toMatchObject({
      exitCode: 1,
      stderr:
        "✖ Confirmation required, but stdin is not an interactive terminal.\nRe-run with --force to skip the confirmation.\n",
    });
    expect(sent(pick)).toEqual([]);
    expect(sent(gate)).toEqual([]);
  });
});

describe("a flow", () => {
  test("interleaves prompts and output, then prints nothing more in text", async () => {
    const run = await inProcess(["wizard"], { answers: ["nine", true] });
    expect(run).toMatchObject({
      exitCode: 0,
      stdout: "100  nine\n",
      stderr: "ℹ Adding nine...\n",
    });
    expect(run.asked).toEqual([
      { operation: "text", message: "Widget name?" },
      { operation: "offer", message: "Show it?" },
    ]);
  });

  test("prints its document under JSON", async () => {
    const run = await inProcess(["wizard", "--output", "json"], {
      answers: ["nine", false],
    });
    expect(JSON.parse(run.stdout)).toEqual({
      id: 100,
      name: "nine",
      createdAt: "2026-02-03T04:05:06.000Z",
    });
  });

  test("a run that answers Declined, in text and under JSON: the flow's own line and nothing else, no document, exit 0 with `exitCode` never asked (the flow's throws on anything but a widget), and nothing sent", async () => {
    for (const format of [[], ["--output", "json"]]) {
      const run = await inProcess(["wizard", "--decline", ...format]);
      expect(run).toMatchObject({
        exitCode: 0,
        stdout: "Cancelled.\n",
        stderr: "",
      });
      expect(run.asked).toEqual([]);
      expect(sent(run)).toEqual([]);
    }
  });

  test("a UserError from the old stack is presented as the old stack presents it", async () => {
    const text = await inProcess(["wizard", "--legacy", "user-error"]);
    expect(text).toMatchObject({
      exitCode: 1,
      stderr: "✖ The old code refused.\nTry the new code.\n",
    });
    const json = await inProcess([
      "wizard",
      "--legacy",
      "user-error",
      "--output",
      "json",
    ]);
    expect(json).toMatchObject({
      exitCode: 1,
      stdout: '{"error":"The old code refused.","hint":"Try the new code."}\n',
    });
    expect(sent(text)).toEqual([]);
  });

  test("an ApiError from the old stack keeps its status and field", async () => {
    const run = await inProcess([
      "wizard",
      "--legacy",
      "api-error",
      "--output",
      "json",
    ]);
    expect(run).toMatchObject({
      exitCode: 1,
      stdout:
        '{"error":"The old client was refused.","status":409,"field":"Name"}\n',
    });
  });

  test("anything else the old stack throws is a defect: exit 2", async () => {
    const run = await inProcess(["wizard", "--legacy", "throws"]);
    expect(run).toMatchObject({
      exitCode: 2,
      stdout: "",
      stderr: "✖ An unexpected error occurred.\n",
    });
  });

  test("a defect exits 2, and the JSON error document names its kind and nothing it carries", async () => {
    const text = await inProcess(["wizard", "--die", "bug"]);
    expect(text).toMatchObject({
      exitCode: 2,
      stderr: "✖ An unexpected error occurred.\n",
    });
    const json = await inProcess([
      "wizard",
      "--die",
      "bug",
      "--output",
      "json",
    ]);
    expect(json).toMatchObject({
      exitCode: 2,
      stdout: '{"error":"An unexpected error occurred (TypeError)."}\n',
      stderr: "",
    });
    // Under --verbose the message goes to stderr as a debug line; the document does not change.
    const verbose = await inProcess([
      "wizard",
      "--die",
      "bug",
      "--output",
      "json",
      "--verbose",
    ]);
    expect(verbose.stdout).toBe(json.stdout);
    expect(verbose.stderr).toContain("[debug] TypeError: a bug in the flow\n");
  });

  test("a defect the kit knows the structure of is described in the document by field, never by value", async () => {
    const fake = exampleFake({ deploymentKey: DEPLOYMENT_KEY });
    fake.answerNext(() =>
      Response.json({
        Id: 7,
        Name: "seven",
        DeploymentKey: [DEPLOYMENT_KEY],
        DateCreated: "2026-01-02T03:04:05Z",
      }),
    );
    const run = await inProcess(
      ["wizard", "--die", "drift", "--output", "json"],
      { fake },
    );
    expect(run).toMatchObject({
      exitCode: 2,
      stdout: `${JSON.stringify({
        error:
          "getWidget: the HTTP 200 answer does not match the spec: DeploymentKey is not string",
      })}\n`,
    });
  });
});

describe("the bridge", () => {
  class LayerUnavailable extends Data.TaggedError("LayerUnavailable")<{
    readonly why: string;
  }> {}

  test("a layer that fails to build is a failure like any other, through the table", async () => {
    const family = effectCommands({
      layer: () =>
        Layer.merge(
          Layer.succeed(Output, liveOutput),
          Layer.fail(new LayerUnavailable({ why: "no service" })),
        ),
      errors: {
        LayerUnavailable: (failure: LayerUnavailable) => ({
          message: `Could not start: ${failure.why}.`,
        }),
      },
    });
    const command = family.staged()({
      command: "x",
      describe: "x",
      prepare: () => Effect.succeed("input"),
      program: () => Effect.succeed("result"),
      render: () => Effect.void,
      json: () => null,
      errors: {},
    });
    const run = await runInProcess(() =>
      fixtureCli(["x"], [command], false).parseAsync(),
    );
    expect(run).toEqual({
      exitCode: 1,
      stdout: "",
      stderr: "✖ Could not start: no service.\n",
    });
  });

  test("leaves no SIGINT listener behind, on success and on failure", async () => {
    const before = process.listenerCount("SIGINT");
    await inProcess(["show", "7"]);
    await inProcess(["show", "999"]);
    await inProcess(["wizard", "--die", "bug"]);
    expect(process.listenerCount("SIGINT")).toBe(before);
  });

  test("a garbled answer and a refused input each read as their table entry says", async () => {
    const fake = exampleFake();
    fake.answerNext(
      () =>
        new Response("<html>Blocked</html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    );
    const garbled = await inProcess(["show", "7", "--output", "json"], {
      fake,
    });
    expect(garbled).toMatchObject({
      exitCode: 1,
      stdout: `${JSON.stringify({
        error:
          "API returned a non-JSON 200 response (content-type: text/html). This usually means an intermediate proxy or CDN is intercepting the request. Body starts with: <html>Blocked</html>",
        status: 200,
      })}\n`,
    });
    const refused = await inProcess(["add", "a-name-far-longer-than-twenty"]);
    expect(refused).toMatchObject({
      exitCode: 1,
      stderr:
        "✖ The request for addWidget is not valid: body.Name does not fit what the API accepts.\n",
    });
    expect(sent(refused)).toEqual([]);
  });
});

describe("the credential", () => {
  test("is resolved once per run, however many clients ask: one --verbose line", async () => {
    const run = await inProcess(["both", "--verbose"]);
    expect(run.exitCode).toBe(0);
    expect(
      run.stderr.match(/API key loaded from --api-key flag/g),
    ).toHaveLength(1);
  });
});

describe("--verbose", () => {
  test("prints the four kinds of line for an exchange, with the response's secret redacted", async () => {
    const run = await inProcess([
      "add",
      "eight",
      "--secret",
      SECRET,
      "--verbose",
    ]);
    expect(run.stderr).toBe(
      [
        "[debug] API key loaded from --api-key flag",
        "[debug] → POST https://api.bunny.net/widget",
        `[debug] → Body: ${JSON.stringify({ Name: "eight", Secret: "[redacted]" }, null, 2)}`,
        "[debug] ← 201 ",
        `[debug] ← Body: ${JSON.stringify(
          {
            Id: 100,
            Name: "eight",
            DeploymentKey: "[redacted]",
            DateCreated: "2026-02-03T04:05:06Z",
          },
          null,
          2,
        )}`,
        "✓ Added eight (100).",
        "",
      ].join("\n"),
    );
  });
});

// ---------------------------------------------------------------------------
// The error table is total, checked by the compiler
// ---------------------------------------------------------------------------

class Uncovered extends Data.TaggedError("Uncovered") {}
class Beside extends Data.TaggedError("Beside") {}

describe("the error table", () => {
  test("a failure with no entry, an untagged failure and a wrongly typed entry do not compile", () => {
    const family = effectCommands({
      layer: () => Layer.succeed(Output, liveOutput),
      errors: sharedErrors,
    });
    const shape = {
      command: "x",
      describe: "x",
      prepare: () => Effect.succeed("input"),
      render: () => Effect.void,
      json: () => null,
    } as const;

    family.staged()({
      ...shape,
      program: () => Effect.fail(new Uncovered()),
      // @ts-expect-error no entry for Uncovered
      errors: {},
    });

    family.staged()({
      ...shape,
      program: () => Effect.fail(new Uncovered()),
      errors: { Uncovered: { message: "Covered." } },
    });

    family.staged()({
      ...shape,
      // @ts-expect-error a failure that is not a tagged error cannot be mapped
      program: () => Effect.fail(new Error("untagged")),
      errors: {},
    });

    family.staged()({
      ...shape,
      prepare: () => Effect.fail(new Uncovered()),
      program: () => Effect.succeed("result"),
      // @ts-expect-error a failure in prepare needs an entry as much as one in the program
      errors: {},
    });

    family.staged()({
      ...shape,
      program: () => Effect.succeed("result"),
      after: () => Effect.fail(new Uncovered()),
      // @ts-expect-error a failure in after needs an entry too
      errors: {},
    });

    family.flow()({
      command: "x",
      describe: "x",
      run: () => Effect.fail(new Uncovered()),
      json: () => null,
      // @ts-expect-error a flow's failures need entries as well
      errors: {},
    });

    const mistyped = effectCommands({
      layer: () => Layer.succeed(Output, liveOutput),
      errors: {
        Uncovered: (failure: NotLoggedIn) => ({ message: failure._tag }),
      },
    });
    // @ts-expect-error the family's entry for Uncovered takes another failure
    mistyped.staged()({
      ...shape,
      program: () => Effect.fail(new Uncovered()),
      errors: {},
    });

    // @ts-expect-error the same when the command has a second failure beside it, as most commands do
    mistyped.staged()({
      ...shape,
      prepare: () => Effect.fail(new Beside()),
      program: () => Effect.fail(new Uncovered()),
      errors: { Beside: { message: "beside" } },
    });

    // @ts-expect-error and in a flow that can fail two ways
    mistyped.flow()({
      command: "x",
      describe: "x",
      run: () =>
        Effect.zipRight(
          Effect.fail(new Beside()),
          Effect.fail(new Uncovered()),
        ),
      json: () => null,
      errors: { Beside: { message: "beside" } },
    });

    // @ts-expect-error a failure whose tag is any string cannot be mapped: build it with Data.TaggedError
    family.staged()({
      ...shape,
      program: () => Effect.fail({ _tag: "NotFound" }),
      errors: {},
    });

    family.staged()({
      ...shape,
      program: () => Effect.succeed("result"),
      // @ts-expect-error an entry for a tag the command cannot fail with, here a misspelt one
      errors: { Uncoverd: { message: "Never used." } },
    });

    family.staged()({
      ...shape,
      program: () => Effect.succeed("result"),
      // @ts-expect-error an entry the family already holds would shadow it unchecked
      errors: { NotLoggedIn: { message: "Shadowed." } },
    });

    const loose: Record<string, { message: string }> = {};
    effectCommands({
      layer: () => Layer.succeed(Output, liveOutput),
      // @ts-expect-error a family table that does not name its tags would claim them all
      errors: loose,
    });

    const terminal = effectCommands({
      layer: () =>
        Layer.mergeAll(
          Layer.succeed(Output, liveOutput),
          Layer.succeed(Prompt, scriptedPrompt([]).prompt),
        ),
      errors: sharedErrors,
    });
    terminal.staged()({
      ...shape,
      // The same effect is accepted where a stage may prompt.
      prepare: () =>
        Effect.flatMap(Prompt, (prompt) => prompt.offer({ message: "?" })),
      program: () => Effect.succeed("result"),
      errors: {},
    });
    terminal.staged()({
      ...shape,
      program: () =>
        // @ts-expect-error a use case cannot prompt
        Effect.flatMap(Prompt, (prompt) => prompt.offer({ message: "?" })),
      errors: {},
    });
    terminal.staged()({
      ...shape,
      // @ts-expect-error a use case cannot print
      program: () => Effect.flatMap(Output, (output) => output.log("x")),
      errors: {},
    });

    expect(new NotLoggedIn()._tag).toBe("NotLoggedIn");
  });
});

// ---------------------------------------------------------------------------
// Spawned
// ---------------------------------------------------------------------------

const MAIN = join(import.meta.dir, "main.ts");
// The snapshots' guard: a spawned run that tries anything but loopback is refused and logged, so a wrong base URL cannot reach the real API.
const GUARD_PRELOAD = join(
  import.meta.dir,
  "../../../../test/snapshots/harness/guard-preload.ts",
);

let home: string;
let fake: ExampleFake;
let server: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "bunny-fixture-")));
  fake = exampleFake({ deploymentKey: DEPLOYMENT_KEY });
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => fake.handler(request),
  });
});

afterAll(async () => {
  const guardLog = join(home, "guard.log");
  const refused = existsSync(guardLog) ? readFileSync(guardLog, "utf8") : "";
  await server.stop(true);
  rmSync(home, { recursive: true, force: true });
  // Every spawned run stayed on loopback: the guard logged connections it allowed, and none it refused.
  expect(refused).toContain("allow fetch 127.0.0.1:");
  expect(
    refused
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("allow ")),
  ).toEqual([]);
});

const environment = (extra: Record<string, string> = {}) => ({
  HOME: home,
  PATH: "",
  LC_ALL: "en_US.UTF-8",
  SNAPSHOT_GUARD_LOG: join(home, "guard.log"),
  BUNNYNET_API_KEY: API_KEY,
  BUNNYNET_API_URL: `http://127.0.0.1:${server.port}`,
  FIXTURE_ZONE_PASSWORD: ZONE_PASSWORD,
  FIXTURE_ZONE_URL: `http://127.0.0.1:${server.port}`,
  ...extra,
});

const spawnFixture = (
  argv: ReadonlyArray<string>,
  env: Record<string, string> = environment(),
) =>
  Bun.spawn(
    [process.execPath, "--preload", GUARD_PRELOAD, MAIN, "widgets", ...argv],
    {
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    },
  );

const spawned = async (
  argv: ReadonlyArray<string>,
  env?: Record<string, string>,
) => {
  const child = spawnFixture(argv, env);
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { exitCode, stdout, stderr };
};

describe("as a process", () => {
  test("a command that succeeds exits 0, and one whose exitCode is 1 exits 1 with its output whole", async () => {
    expect(await spawned(["show", "7"])).toEqual({
      exitCode: 0,
      stdout: "7  seven\n",
      stderr: "",
    });
    expect(await spawned(["check", "7", "999"])).toEqual({
      exitCode: 1,
      stdout: "7  found\n999  missing\n",
      stderr: "",
    });
  });

  test("without a key the command fails before any request, and with one it sends it: the control", async () => {
    const before = fake.seen().length;
    const { BUNNYNET_API_KEY: _key, ...loggedOut } = environment();
    expect(await spawned(["show", "7"], loggedOut)).toEqual({
      exitCode: 1,
      stdout: "",
      stderr: '✖ Not logged in.\nRun "bunny login" to authenticate.\n',
    });
    expect(fake.seen().length).toBe(before);
    await spawned(["show", "7"]);
    expect(fake.seen().length).toBe(before + 1);
  });

  test("a prompt with no terminal is refused: the gate fails with its own wording, exit 1", async () => {
    const run = await spawned(["remove", "7"]);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain(
      "✖ Confirmation required, but stdin is not an interactive terminal.\nRe-run with --force to skip the confirmation.\n",
    );
    expect(fake.widgets()).toContain(7);
  });

  test("a host that does not answer is an unexpected error, exit 2, as on the old stack", async () => {
    const closed = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(),
    });
    const url = `http://127.0.0.1:${closed.port}`;
    await closed.stop(true);
    const run = await spawned(
      ["show", "7", "--output", "json"],
      environment({ BUNNYNET_API_URL: url }),
    );
    expect(run).toEqual({
      exitCode: 2,
      stdout:
        '{"error":"Could not reach the bunny.net API (GET /widget/7): ECONNREFUSED."}\n',
      stderr: "",
    });
  });

  test("Ctrl-C runs the finalizers, prints nothing more and exits 130", async () => {
    const marker = join(home, "released");
    const child = spawnFixture(["wizard", "--hang", marker]);
    const reader = child.stderr.getReader();
    let seen = "";
    while (!seen.includes("ready")) {
      const { value, done } = await reader.read();
      if (done) break;
      seen += new TextDecoder().decode(value);
    }
    expect(existsSync(marker)).toBe(false);
    child.kill("SIGINT");
    expect(await child.exited).toBe(130);
    expect(existsSync(marker)).toBe(true);
    expect(await new Response(child.stdout).text()).toBe("");
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      seen += new TextDecoder().decode(value);
    }
    expect(seen).toBe("ℹ ready\n");
  });

  // What a command prints inside a region that an interrupt does not cut reaches the terminal before the signal ends the run. `scripts deploy --force` rests on it for the id of a script it has just created; the region here is a stand-in, since the edge names no family.
  for (const fails of [false, true]) {
    test(`Ctrl-C during a region that is not cut${fails ? ", which then fails" : ""}: the region ends, what it said is printed, nothing after it, exit 130`, async () => {
      const gate = join(home, `gate-${fails}`);
      const child = spawnFixture([
        "wizard",
        "--hold",
        gate,
        ...(fails ? ["--hold-fails"] : []),
      ]);
      const reader = child.stderr.getReader();
      let seen = "";
      while (!seen.includes("ready")) {
        const { value, done } = await reader.read();
        if (done) break;
        seen += new TextDecoder().decode(value);
      }
      child.kill("SIGINT");
      // The signal is in, and the region is still held: the run goes on until the file is there. Held on that file and not on a wait, so a slow machine cannot pass this by being cut before the region.
      const early = await Promise.race([
        child.exited,
        new Promise<"running">((resolve) =>
          setTimeout(() => resolve("running"), 150),
        ),
      ]);
      expect(early).toBe("running");
      writeFileSync(gate, "");
      expect(await child.exited).toBe(130);
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        seen += new TextDecoder().decode(value);
      }
      // The typed failure of the region is not printed: the signal is looked at first.
      expect(seen).toBe("ℹ ready\n✓ said inside the region\n");
      expect(await new Response(child.stdout).text()).toBe("");
    });
  }

  test("a program that is interrupted from within exits 130 as well", async () => {
    expect(await spawned(["wizard", "--die", "interrupt"])).toEqual({
      exitCode: 130,
      stdout: "",
      stderr: "",
    });
  });

  test("an offer with no terminal is a no: the command succeeds and says nothing more", async () => {
    const run = await spawned(["add", "offered"]);
    expect(run.exitCode).toBe(0);
    const removed = await spawned(["remove", "7", "--force"]);
    // `core/ui.ts` refuses the offer: a blank line on stdout and its warning, then the command goes on.
    expect(removed.exitCode).toBe(0);
    expect(removed.stderr).toContain("✓ Removed widget 7.\n");
    expect(removed.stderr).toContain("Can't prompt");
    expect(removed.stderr).not.toContain("Backups of widget 7");
  });

  test("--verbose prints the exchange through the CLI's own HTTP layer, with the key's source once", async () => {
    const run = await spawned(["show", "100", "--verbose"]);
    expect(run.stderr).toBe(
      [
        "[debug] API key loaded from BUNNYNET_API_KEY",
        `[debug] → GET http://127.0.0.1:${server.port}/widget/100`,
        "[debug] ← 200 OK",
        `[debug] ← Body: ${JSON.stringify(
          {
            Id: 100,
            Name: "offered",
            DeploymentKey: "[redacted]",
            DateCreated: "2026-02-03T04:05:06Z",
          },
          null,
          2,
        )}`,
        "",
      ].join("\n"),
    );
  });

  test("a second Ctrl-C does not wait for a finalizer that never ends", async () => {
    const child = spawnFixture(["wizard", "--hang", "unused", "--stuck"]);
    const reader = child.stderr.getReader();
    let seen = "";
    while (!seen.includes("ready")) {
      const { value, done } = await reader.read();
      if (done) break;
      seen += new TextDecoder().decode(value);
    }
    child.kill("SIGINT");
    const first = await Promise.race([
      child.exited,
      Bun.sleep(300).then(() => "still running" as const),
    ]);
    expect(first).toBe("still running");
    child.kill("SIGINT");
    expect(await child.exited).toBe(130);
  });
});

// ---------------------------------------------------------------------------
// What a failure prints
// ---------------------------------------------------------------------------

/**
 * Every way a call can fail, each in text, in JSON and under --verbose, as
 * a real process: no canary may reach stdout or stderr. The answers carry
 * the canaries where they leak if a cause is ever printed: a secret field
 * of the wrong kind, a body of the wrong shape, an undeclared status with a
 * body, a page that is not JSON, a truncated body.
 */
const LEAKY = {
  Id: 7,
  Name: "seven",
  DeploymentKey: [DEPLOYMENT_KEY],
  CertificateKey: CERTIFICATE_KEY,
  DateCreated: "2026-01-02T03:04:05Z",
};

const failures: ReadonlyArray<{
  readonly name: string;
  readonly argv: ReadonlyArray<string>;
  readonly answer?: () => Response;
  readonly exitCode: number;
  /** Part of what the user is told, in every mode. */
  readonly says: string;
}> = [
  {
    name: "ApiDrift, a secret field of the wrong kind",
    argv: ["show", "7"],
    answer: () => Response.json(LEAKY),
    exitCode: 1,
    says: "The API answered getWidget with HTTP 200 in a form this version of the CLI does not expect.",
  },
  {
    name: "ApiDrift, a body of the wrong shape",
    argv: ["show", "7"],
    answer: () => Response.json([LEAKY, { Secret: SECRET }]),
    exitCode: 1,
    says: "The API answered getWidget with HTTP 200 in a form this version of the CLI does not expect.",
  },
  {
    name: "ApiDrift, a success status the spec does not declare, with a body",
    argv: ["remove", "7", "--force"],
    answer: () => Response.json({ ...LEAKY, Secret: SECRET }),
    exitCode: 1,
    says: "The API answered removeWidget with HTTP 200 in a form this version of the CLI does not expect.",
  },
  {
    name: "ApiRejected, an undeclared status whose body is not Bunny's",
    argv: ["show", "7"],
    answer: () => Response.json({ ...LEAKY, Secret: SECRET }, { status: 418 }),
    exitCode: 1,
    says: "API request failed (418).",
  },
  {
    name: "ApiRejected, a declared error whose body the schema rejects",
    argv: ["show", "7"],
    answer: () => Response.json({ Message: 12, Field: LEAKY }, { status: 400 }),
    exitCode: 1,
    says: "API request failed (400).",
  },
  {
    name: "ApiGarbled, a truncated body",
    argv: ["show", "7"],
    answer: () =>
      new Response(
        `{"Id":7,"DeploymentKey":"${DEPLOYMENT_KEY}","CertificateKey":"${CERTIFICATE_KEY}","Secret":"${SECRET}","Na`,
        { headers: { "content-type": "application/json" } },
      ),
    exitCode: 1,
    // The body claims to be JSON and is cut short: it is the API's own, so none of it is quoted.
    says: "API returned a 200 response that is not valid JSON.",
  },
  {
    name: "a defect carrying the client's own cause",
    argv: ["wizard", "--die", "drift"],
    answer: () => Response.json(LEAKY),
    exitCode: 2,
    says: "rror",
  },
  {
    name: "a defect that copied the client's message into an error of its own",
    argv: ["wizard", "--die", "wrapped"],
    answer: () => Response.json(LEAKY),
    exitCode: 2,
    says: "rror",
  },
  {
    name: "ApiInputRejected, an input holding a secret",
    argv: ["add", `${SECRET}-and-far-too-long-a-name`, "--secret", SECRET],
    exitCode: 1,
    says: "The request for addWidget is not valid: body.Name does not fit what the API accepts.",
  },
  {
    name: "ApiRejected, the key refused",
    argv: ["show", "7"],
    answer: () => new Response(null, { status: 401 }),
    exitCode: 1,
    says: "Unauthorized. Your API key was rejected.",
  },
];

describe("what a failure prints", () => {
  for (const failure of failures) {
    for (const mode of [[], ["--output", "json"], ["--verbose"]] as const) {
      test(`${failure.name} ${mode.join(" ") || "in text"}: no canary`, async () => {
        if (failure.answer) fake.answerNext(failure.answer);
        const run = await spawned([...failure.argv, ...mode]);
        expect(run.exitCode).toBe(failure.exitCode);
        expect(`${run.stdout}${run.stderr}`).not.toContain("canary");
        // The failure the case is named for is the one that was printed.
        expect(`${run.stdout}${run.stderr}`).toContain(failure.says);
      });
    }
  }

  test("without --verbose a drifted answer is not described at all", async () => {
    fake.answerNext(() => Response.json(LEAKY));
    const run = await spawned(["show", "7"]);
    expect(run.stderr).toBe(
      "✖ The API answered getWidget with HTTP 200 in a form this version of the CLI does not expect.\nCheck for a newer version of the CLI. --verbose names the fields that do not fit.\n",
    );
  });

  test("under --verbose a drifted answer is described by field and expectation", async () => {
    fake.answerNext(() => Response.json(LEAKY));
    const run = await spawned(["show", "7", "--verbose"]);
    expect(run.stderr).toContain(
      "[debug] getWidget: the HTTP 200 answer does not match the spec: DeploymentKey is not string\n",
    );
    expect(run.stderr).toContain(
      "✖ The API answered getWidget with HTTP 200 in a form this version of the CLI does not expect.\n",
    );
  });
});
