import { describe, expect } from "bun:test";
import {
  EnvFile,
  Progress,
  ProjectConfig,
  ProjectDirectory,
} from "@bunny.net/effect-kit";
import {
  effectTest,
  type MemoryEnvFile,
  MemoryFiles,
  memoryEnvFile,
  memoryProjectConfig,
  memoryProjectDirectory,
  recordingProgress,
} from "@bunny.net/effect-kit/testing";
import {
  EnvironmentRepository,
  envName,
  ScriptRepository,
} from "@bunny.net/scripting";
import {
  memoryScripting,
  SEEDED,
  seededAccount,
} from "@bunny.net/scripting/testing";
import { Effect, Layer, Option, Redacted } from "effect";
import { ApiCredential } from "@/core/effect/credential.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { capturedOutput } from "@/core/effect/testing/captured-output.ts";
import {
  CANCEL,
  type ScriptedAnswer,
  scriptedPrompt,
} from "@/core/effect/testing/scripted-prompt.ts";
import {
  choosePush,
  PushNeedsAll,
  type PushRequest,
  pushDocument,
  pushErrors,
  pushExitCode,
  reportPush,
  runPush,
  runSet,
} from "./env-push.ts";
import { preparePush, pushProgram, renderPush } from "./push.ts";
import { fromFileErrors, needsErrors, runEnvSet } from "./set.ts";

/** What the snapshots pin from outside, held here by what is asked, chosen and sent. */

const PATH = "/work/.env";

interface World {
  readonly file?: MemoryEnvFile;
  readonly terminal?: boolean;
  readonly answers?: ReadonlyArray<ScriptedAnswer>;
  /** The configuration file the run was given (`--config`), absolute. */
  readonly config?: string;
}

const world = (options: World = {}) => {
  const files = new Map<string, MemoryEnvFile>(
    options.file === undefined ? [] : [[PATH, options.file]],
  );
  const scripted = scriptedPrompt(options.answers ?? []);
  const captured = capturedOutput();
  const progress = recordingProgress();
  const terminal = options.terminal ?? false;
  const layer = Layer.mergeAll(
    memoryScripting(seededAccount()),
    Layer.succeed(EnvFile, memoryEnvFile(files)),
    Layer.succeed(
      ProjectConfig,
      memoryProjectConfig(new Map(), {
        cwd: "/work",
        ...(options.config === undefined ? {} : { config: options.config }),
      }),
    ),
    Layer.succeed(Prompt, scripted.prompt),
    Layer.succeed(Output, captured.output),
    Layer.succeed(Progress, progress.progress),
    Layer.succeed(Interactivity, {
      canPrompt: (output) => Effect.succeed(terminal && output !== "json"),
      stdoutIsTerminal: (output) =>
        Effect.succeed(terminal && output !== "json"),
      stdinIsTerminal: () => Effect.succeed(terminal),
    }),
  );
  return { layer, scripted, captured, progress };
};

const entries = (...lines: string[]) => ({
  entries: lines.map((line) => {
    const [key = "", value = ""] = line.split("=");
    return { key, value };
  }),
});

const text: Pick<PushRequest, "output"> = { output: "text" };

describe("choosing what to push", () => {
  effectTest(
    "--secrets naming a variable the file does not have is refused, with the names there are",
    () =>
      Effect.gen(function* () {
        const { layer } = world({ file: entries("STRIPE_SIGNATURE=whsec_x") });
        const refusal = yield* Effect.flip(
          choosePush({ ...text, all: true, secrets: ["STRIPE_SIG"] }),
        ).pipe(Effect.provide(layer));
        expect(refusal).toMatchObject({
          _tag: "ForcedNamesNotInFile",
          flag: "--secrets",
          missing: ["STRIPE_SIG"],
          available: ["STRIPE_SIGNATURE"],
          path: PATH,
        });
      }),
  );

  effectTest(
    "without a terminal, --all is required and not assumed, and nothing is asked",
    () =>
      Effect.gen(function* () {
        for (const request of [text, { output: "json" as const }]) {
          const { layer, scripted } = world({ file: entries("SECRET_KEY=x") });
          const refusal = yield* Effect.flip(choosePush(request)).pipe(
            Effect.provide(layer),
          );
          expect(refusal).toMatchObject({ _tag: "PushNeedsAll", path: PATH });
          expect(scripted.asked()).toEqual([]);
        }
      }),
  );

  effectTest(
    "with --all nothing is asked even at a terminal, and the name decides what is a secret",
    () =>
      Effect.gen(function* () {
        const { layer, scripted, captured } = world({
          file: entries("PLAIN=1", "DB_PASSWORD=2"),
          terminal: true,
        });
        const choice = yield* choosePush({ ...text, all: true }).pipe(
          Effect.provide(layer),
        );
        expect(choice.chosen.map((entry) => entry.key)).toEqual([
          "PLAIN",
          "DB_PASSWORD",
        ]);
        expect([...choice.secretKeys]).toEqual(["DB_PASSWORD"]);
        expect(scripted.asked()).toEqual([]);
        expect(captured.stderr()).toEqual([
          `info: Reading ${PATH} (2 variables).`,
        ]);
      }),
  );

  effectTest(
    "at a terminal the entries are picked, then the secrets among them, and the second answer is what counts",
    () =>
      Effect.gen(function* () {
        const file = entries("PLAIN=1", "DB_PASSWORD=2", "LEFT=3");
        const [plain, password] = file.entries;
        if (plain === undefined || password === undefined) {
          throw new Error("the file has fewer than two entries");
        }
        const { layer, scripted } = world({
          file,
          terminal: true,
          answers: [[plain, password], ["PLAIN"]],
        });
        const choice = yield* choosePush(text).pipe(Effect.provide(layer));
        expect(choice.chosen).toEqual([plain, password]);
        // The name guessed DB_PASSWORD; the person said PLAIN.
        expect([...choice.secretKeys]).toEqual(["PLAIN"]);
        expect(scripted.asked().map((asked) => asked.operation)).toEqual([
          "multiselect",
          "multiselect",
        ]);
      }),
  );

  effectTest(
    "nothing picked is an empty choice, and the secrets are not asked about",
    () =>
      Effect.gen(function* () {
        const { layer, scripted } = world({
          file: entries("PLAIN=1"),
          terminal: true,
          answers: [[]],
        });
        const choice = yield* choosePush(text).pipe(Effect.provide(layer));
        expect(choice.chosen).toEqual([]);
        expect(scripted.asked().length).toBe(1);
      }),
  );

  effectTest(
    "a cancelled picker, either one, is a refusal and not an empty or a plain choice",
    () =>
      Effect.gen(function* () {
        const file = entries("PLAIN=1", "A_TOKEN=2");
        for (const answers of [[CANCEL], [file.entries, CANCEL]]) {
          const { layer } = world({ file, terminal: true, answers });
          const refusal = yield* Effect.flip(choosePush(text)).pipe(
            Effect.provide(layer),
          );
          expect(refusal._tag).toBe("PushCancelled");
        }
      }),
  );

  effectTest(
    "no file, a file that is not there, an empty one and an unclosed quote are each refused before anything is asked",
    () =>
      Effect.gen(function* () {
        const tags: string[] = [];
        for (const [options, request] of [
          [{}, {}],
          [{}, { file: "/work/nowhere.env" }],
          [{ file: { entries: [] } }, {}],
          [{ file: { unterminated: ["BROKEN"] } }, {}],
        ] as const) {
          const { layer, scripted } = world({ ...options, terminal: true });
          const refusal = yield* Effect.flip(
            choosePush({ ...text, ...request }),
          ).pipe(Effect.provide(layer));
          tags.push(refusal._tag);
          expect(scripted.asked()).toEqual([]);
        }
        // An empty path is no path, though a .env is there to be found.
        const { layer } = world({ file: entries("PLAIN=1") });
        const empty = yield* Effect.flip(
          choosePush({ ...text, file: "", all: true }),
        ).pipe(Effect.provide(layer));
        expect(empty._tag).toBe("NoEnvFile");
        expect(tags).toEqual([
          "NoEnvFile",
          "EnvFileMissing",
          "EnvFileEmpty",
          "EnvFileMalformed",
        ]);
      }),
  );
});

describe("pushing", () => {
  effectTest(
    "each entry is reported, a skipped one with what holds it, and the script is read for its secrets only",
    () =>
      Effect.gen(function* () {
        const { layer, captured, progress } = world();
        const outcomes = yield* Effect.gen(function* () {
          const script = yield* Effect.flatMap(ScriptRepository, (scripts) =>
            scripts.get(SEEDED.alpha),
          );
          const pushed = yield* runPush(script, {
            chosen: [
              { key: "greeting", value: "salut" },
              { key: "API_TOKEN", value: "plain" },
              { key: "FRESH_TOKEN", value: "CANARY-secret-value" },
            ],
            secretKeys: new Set(["FRESH_TOKEN"]),
          });
          yield* reportPush(pushed, Option.none());
          return pushed;
        }).pipe(Effect.provide(layer));
        expect(pushDocument(outcomes)).toEqual([
          { name: "GREETING", secret: false, action: "updated" },
          {
            name: "API_TOKEN",
            secret: false,
            action: "skipped",
            reason: "already exists as a secret",
          },
          { name: "FRESH_TOKEN", secret: true, action: "created" },
        ]);
        expect(pushExitCode(outcomes)).toBe(0);
        expect(captured.stderr()).toEqual([
          'success: Variable "GREETING" updated.',
          "warn: Skipped API_TOKEN: already exists as a secret.",
          'success: Secret "FRESH_TOKEN" created.',
          "dim:   Remove a conflicting name first: bunny scripts env remove API_TOKEN",
        ]);
        const said = JSON.stringify([
          captured.lines(),
          progress.events(),
          pushDocument(outcomes),
        ]);
        expect(said).not.toContain("CANARY-secret-value");
        expect(said).toContain("Pushing FRESH_TOKEN...");
        expect(progress.running()).toBe(0);
      }),
  );

  effectTest("nothing chosen asks nothing of the API and says so", () =>
    Effect.gen(function* () {
      const { layer, captured, progress } = world();
      // The ports die when reached: an empty push must not reach for one.
      const unreachable = Layer.succeed(EnvironmentRepository, {
        listSecrets: () => Effect.die("listSecrets was reached"),
        setVariable: () => Effect.die("setVariable was reached"),
        setSecret: () => Effect.die("setSecret was reached"),
        removeVariable: () => Effect.die("removeVariable was reached"),
        removeSecret: () => Effect.die("removeSecret was reached"),
      });
      const outcomes = yield* runPush(
        { id: SEEDED.alpha, variables: [] },
        { chosen: [], secretKeys: new Set() },
      ).pipe(Effect.provide(unreachable), Effect.provide(layer));
      yield* reportPush(outcomes, Option.none()).pipe(Effect.provide(layer));
      expect(pushDocument(outcomes)).toEqual([]);
      expect(captured.stderr()).toEqual(["info: Nothing pushed."]);
      expect(progress.events()).toEqual([]);
    }),
  );
});

describe("setting one entry", () => {
  const alpha = Effect.flatMap(ScriptRepository, (scripts) =>
    scripts.get(SEEDED.alpha),
  );

  effectTest(
    "runs under one step, relabelled when the check has passed, and the step has ended when it returns",
    () =>
      Effect.gen(function* () {
        const { layer, progress } = world();
        const running = yield* Effect.gen(function* () {
          yield* runSet(yield* alpha, {
            secret: true,
            name: envName("fresh_token"),
            value: Redacted.make("CANARY-secret-value"),
          });
          // Read before the layer's scope closes: the step must not outlive the write.
          return progress.running();
        }).pipe(Effect.provide(layer));
        expect(running).toBe(0);
        expect(progress.events()).toEqual([
          { event: "started", label: "Checking for conflicts..." },
          { event: "relabelled", label: "Setting secret..." },
          { event: "ended", label: "Setting secret..." },
        ]);
      }),
  );

  effectTest("a refused set never says it is setting", () =>
    Effect.gen(function* () {
      const { layer, progress } = world();
      const refusal = yield* Effect.flip(
        Effect.flatMap(alpha, (script) =>
          runSet(script, {
            secret: false,
            name: envName("api_token"),
            value: "x",
          }),
        ),
      ).pipe(Effect.provide(layer));
      expect(refusal._tag).toBe("EnvNameConflict");
      expect(progress.events()).toEqual([
        { event: "started", label: "Checking for conflicts..." },
        { event: "ended", label: "Checking for conflicts..." },
      ]);
    }),
  );
});

describe("for a run given its configuration file", () => {
  const SHOWN = "apps/my api/x.jsonc";
  const GIVEN = Option.some(SHOWN);

  effectTest(
    "bound: the hint of a push that nobody can choose for runs env push --all --config",
    () =>
      Effect.gen(function* () {
        const { layer } = world({
          file: entries("A=1"),
          config: `/work/${SHOWN}`,
        });
        expect(
          yield* Effect.flip(choosePush(text)).pipe(Effect.provide(layer)),
        ).toMatchObject({ _tag: "PushNeedsAll", config: GIVEN });
        const entry = pushErrors.PushNeedsAll;
        expect(
          typeof entry === "function"
            ? entry(new PushNeedsAll({ path: ".env", config: GIVEN }))
            : entry,
        ).toEqual({
          message:
            "Nothing chose which variables to push: the picker needs a terminal, and --all was not given.",
          hint: "Run `bunny scripts env push .env --all --config 'apps/my api/x.jsonc'` to push every variable in the file.",
        });
      }),
  );

  effectTest("bound: a skipped conflict's line names env remove --config", () =>
    Effect.gen(function* () {
      const { layer, captured } = world();
      yield* reportPush(
        [
          {
            _tag: "Skipped",
            name: envName("API_TOKEN"),
            secret: false,
            heldAs: "Secret",
          },
        ],
        GIVEN,
      ).pipe(Effect.provide(layer));
      expect(captured.lines().at(-1)).toEqual({
        channel: "dim",
        text: "  Remove a conflicting name first: bunny scripts env remove API_TOKEN --config 'apps/my api/x.jsonc'",
      });
    }),
  );

  effectTest(
    "bound: env set's refusals, from-file with a name or with --secret and a missing name or value under JSON, carry --config in their remedy, each hint whole",
    () =>
      Effect.gen(function* () {
        const { layer } = world({
          file: entries("A=1"),
          config: `/work/${SHOWN}`,
        });
        const projectFiles = new Map([
          [
            `/work/${SHOWN}`,
            { text: '{ "version": "2026-05-11", "apps": {} }' },
          ],
        ]);
        const set = (args: Record<string, unknown>) =>
          Effect.flip(
            runEnvSet({
              profile: "default",
              verbose: false,
              output: "text",
              id: SEEDED.alpha,
              ...args,
            }),
          ).pipe(
            Effect.provideService(
              ProjectConfig,
              memoryProjectConfig(projectFiles, {
                cwd: "/work",
                config: `/work/${SHOWN}`,
              }),
            ),
            Effect.provideService(
              ProjectDirectory,
              memoryProjectDirectory(new MemoryFiles("/work")),
            ),
            Effect.provideService(ApiCredential, {
              account: Effect.succeed({
                credential: Option.some(Redacted.make("a-test-key")),
                apiUrl: Option.none(),
                profile: "default",
              }),
            }),
            Effect.provide(layer),
          );
        const named = yield* set({ "from-file": ".env", name: "A" });
        expect(named).toMatchObject({
          _tag: "FromFileTakesNoName",
          config: GIVEN,
        });
        expect(
          named._tag === "FromFileTakesNoName" &&
            fromFileErrors.FromFileTakesNoName(named).hint,
        ).toBe(
          "Drop the name, or run `bunny scripts env push .env --config 'apps/my api/x.jsonc'`.",
        );
        const secret = yield* set({ "from-file": "", secret: true });
        expect(secret).toMatchObject({
          _tag: "FromFileTakesNoSecret",
          config: GIVEN,
        });
        expect(
          secret._tag === "FromFileTakesNoSecret" &&
            fromFileErrors.FromFileTakesNoSecret(secret).hint,
        ).toBe(
          "Name the encrypted ones with `bunny scripts env push .env --secrets DB_TOKEN,API_KEY --config 'apps/my api/x.jsonc'`.",
        );
        // Under JSON nobody is asked: a missing name, then a missing value, each with a remedy that runs env set --config.
        const noName = yield* set({ output: "json" });
        expect(
          noName._tag === "SetNeedsName" && needsErrors.SetNeedsName(noName),
        ).toEqual({
          message: "A variable name is required under --output json.",
          hint: "Pass the name and the value: `bunny scripts env set <name> <value> --config 'apps/my api/x.jsonc'`.",
        });
        const noValue = yield* set({ output: "json", name: "A" });
        expect(
          noValue._tag === "SetNeedsValue" &&
            needsErrors.SetNeedsValue(noValue),
        ).toEqual({
          message: "A variable value is required under --output json.",
          hint: "Pass the value: `bunny scripts env set <name> <value> --config 'apps/my api/x.jsonc'`.",
        });
      }),
  );

  effectTest(
    "bound: no .env file to push: the example carries --config; unbound, as ever",
    () =>
      Effect.gen(function* () {
        const hint = (config?: string) =>
          Effect.flip(choosePush({ ...text, file: "" })).pipe(
            Effect.provide(
              world({ ...(config === undefined ? {} : { config }) }).layer,
            ),
            Effect.map((failure) => {
              if (failure._tag !== "NoEnvFile") {
                throw new Error(`NoEnvFile expected, ${failure._tag} found`);
              }
              const entry = pushErrors.NoEnvFile;
              return typeof entry === "function" ? entry(failure) : entry;
            }),
          );
        expect(yield* hint(`/work/${SHOWN}`)).toEqual({
          message: "No .env file found.",
          hint: "Pass a path explicitly, e.g. `bunny scripts env push .env.production --config 'apps/my api/x.jsonc'`.",
        });
        expect(yield* hint()).toEqual({
          message: "No .env file found.",
          hint: "Pass a path explicitly, e.g. `bunny scripts env push .env.production`.",
        });
      }),
  );

  effectTest(
    "bound: a name skipped for a conflict, from env push and from env set --from-file, names env remove with --config",
    () =>
      Effect.gen(function* () {
        // At a terminal: env set --from-file asks what to push and which are secrets; env push --all asks nothing.
        const file = entries("SITE_NAME=plain");
        const { layer, captured } = world({
          file,
          config: `/work/${SHOWN}`,
          terminal: true,
          answers: [file.entries, []],
        });
        // A secret whose name reads as a plain variable's: pushed as one, it conflicts and is skipped.
        const seeded = seededAccount();
        const [held] = seeded.secrets.get(SEEDED.alpha) ?? [];
        if (held === undefined) throw new Error("the seeded secret is gone");
        const account = {
          ...seeded,
          secrets: new Map([[SEEDED.alpha, [{ ...held, name: "SITE_NAME" }]]]),
        };
        const bound = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
          effect.pipe(
            Effect.provide(memoryScripting(account)),
            Effect.provideService(
              ProjectConfig,
              memoryProjectConfig(
                new Map([
                  [
                    `/work/${SHOWN}`,
                    { text: '{ "version": "2026-05-11", "apps": {} }' },
                  ],
                ]),
                { cwd: "/work", config: `/work/${SHOWN}` },
              ),
            ),
            Effect.provideService(
              ProjectDirectory,
              memoryProjectDirectory(new MemoryFiles("/work")),
            ),
            Effect.provideService(ApiCredential, {
              account: Effect.succeed({
                credential: Option.some(Redacted.make("a-test-key")),
                apiUrl: Option.none(),
                profile: "default",
              }),
            }),
            Effect.provide(layer),
          );
        const line = `  Remove a conflicting name first: bunny scripts env remove SITE_NAME --config 'apps/my api/x.jsonc'`;
        // env push: its prepare, its program and its render, as the bridge runs them: `renderPush` is the command's `render`, by reference.
        const prepared = yield* bound(
          preparePush({
            id: SEEDED.alpha,
            file: PATH,
            all: true,
            output: "text",
          }),
        );
        const pushed = yield* bound(pushProgram(prepared));
        yield* bound(renderPush(pushed));
        expect(captured.lines().at(-1)).toEqual({ channel: "dim", text: line });
        // env set --from-file: the same line, from its own run.
        yield* bound(
          runEnvSet({
            profile: "default",
            verbose: false,
            output: "text",
            id: SEEDED.alpha,
            "from-file": PATH,
            link: false,
          }),
        );
        expect(
          captured.lines().filter((entry) => entry.text === line),
        ).toHaveLength(2);
      }),
  );
});
