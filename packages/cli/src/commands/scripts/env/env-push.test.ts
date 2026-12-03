import { describe, expect } from "bun:test";
import { EnvFile, Progress } from "@bunny.net/effect-kit";
import {
  effectTest,
  type MemoryEnvFile,
  memoryEnvFile,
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
import { Effect, Layer, Redacted } from "effect";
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
  type PushRequest,
  pushDocument,
  pushExitCode,
  reportPush,
  runPush,
  runSet,
} from "./env-push.ts";

/** What the snapshots pin from outside, held here by what is asked, chosen and sent. */

const PATH = "/work/.env";

interface World {
  readonly file?: MemoryEnvFile;
  readonly terminal?: boolean;
  readonly answers?: ReadonlyArray<ScriptedAnswer>;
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
          yield* reportPush(pushed);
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
      yield* reportPush(outcomes).pipe(Effect.provide(layer));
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
