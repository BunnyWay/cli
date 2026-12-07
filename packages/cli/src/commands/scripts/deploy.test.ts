import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { jsonSchemaText } from "@bunny.net/config";
import {
  Progress,
  ProjectConfig,
  ProjectDirectory,
  type ProjectDirectoryService,
} from "@bunny.net/effect-kit";
import {
  ApiDrift,
  ApiGarbled,
  ApiInputRejected,
  ApiRejected,
  ApiUnreachable,
  NotLoggedIn,
  ProfileNotFound,
} from "@bunny.net/effect-kit/api";
import {
  type MemoryConfigFile,
  MemoryFiles,
  memoryProjectConfig,
  memoryProjectDirectory,
  recordingProgress,
  runEffect,
} from "@bunny.net/effect-kit/testing";
import {
  CREATABLE_KINDS,
  ReleaseRepository,
  ScriptCode,
  ScriptCreationUnread,
  ScriptLinkUnusable,
  ScriptRepository,
} from "@bunny.net/scripting";
import { PullZoneHostnames } from "@bunny.net/scripting/pullzone";
import {
  IDS,
  memoryPullZones,
  memoryReleaseRepository,
  memoryScriptCode,
  memoryScriptRepository,
  memoryStore,
  seededAccount,
  seededPullZones,
} from "@bunny.net/scripting/testing";
import {
  Cause,
  type Context,
  Deferred,
  Effect,
  Either,
  Exit,
  Fiber,
  Layer,
  Option,
  Redacted,
  type Scope,
} from "effect";
import { ApiCredential } from "@/core/effect/credential.ts";
import { Output } from "@/core/effect/output.ts";
import { capturedOutput } from "@/core/effect/testing/captured-output.ts";
import { temporaryDirectory } from "@/core/effect/testing/temporary-directory.ts";
import {
  creationMayHaveHappened,
  type DeployArgs,
  deployErrors,
  runDeploy,
} from "./deploy.ts";

/**
 * `scripts deploy` as a whole, on in-memory ports and real files in a
 * temporary directory. The snapshots hold the same command from outside;
 * this holds what a sandbox cannot be made to hold: a file the system will
 * not let be read, a pipe, a link file that must never be looked at, and a
 * working directory that is not the test process's own.
 */

const CODE = "export default { fetch() {} };\n";
const VERSION = '"version": "2026-05-11"';

interface World {
  /** `<project>/bunny.jsonc`, when the project has one. */
  readonly configuration?: string;
  /** Where the command runs, below the project. The project itself when left out. */
  readonly cwd?: string;
  /** Put things in the project before the run. */
  readonly plant?: (project: string) => void;
  /** The link file `.bunny/script.json` holds, in the working directory. */
  readonly link?: string;
  /** Any look at `.bunny/` is a defect. */
  readonly linkMustNotBeRead?: boolean;
  /** The system's code for refusing to read the link file. */
  readonly linkUnreadable?: string;
  readonly loggedIn?: boolean;
  /** A file typed as the argument, relative to the project: handed over whole, since a typed file is resolved against the process's own directory. */
  readonly typed?: string;
  /** The system's code for refusing a write to the configuration. */
  readonly unwritable?: string;
  /** Every success and warning line, as it is printed: for a run that is cut before it can answer. */
  readonly printed?: string[];
  /** The publish is refused by the API. */
  readonly publishRefused?: boolean;
  /** The upload is refused by the API. */
  readonly uploadRefused?: boolean;
  /** What the repository's `create` does in place of creating; it is handed the real one. */
  readonly create?: (real: Create, state: Staged) => Create;
}

type Create = Context.Tag.Service<typeof ScriptRepository>["create"];

/** What a run leaves, for a second run in the same project. */
interface Staged {
  readonly project: string;
  readonly configurations: Map<string, MemoryConfigFile>;
  readonly store: ReturnType<typeof memoryStore>;
  /** Print a warning as the command would, from wherever a run stands. */
  readonly warn: (text: string) => Effect.Effect<void>;
}

const run = (
  world: World,
  args: DeployArgs & { output?: "json" | "text"; verbose?: boolean } = {},
  /** A run before this one, in whose project and account this one happens. */
  after?: Staged,
) =>
  Effect.gen(function* () {
    const project = after?.project ?? (yield* temporaryDirectory("deploy"));
    const from = world.cwd === undefined ? project : join(project, world.cwd);
    mkdirSync(join(project, "dist"), { recursive: true });
    mkdirSync(from, { recursive: true });
    writeFileSync(join(project, "dist", "index.js"), CODE);
    world.plant?.(project);

    const configurations =
      after?.configurations ?? new Map<string, MemoryConfigFile>();
    if (world.configuration !== undefined && after === undefined) {
      configurations.set(join(project, "bunny.jsonc"), {
        text: world.configuration,
        ...(world.unwritable === undefined
          ? {}
          : { unwritable: world.unwritable }),
      });
    }
    const store =
      after?.store ?? memoryStore(seededAccount(), seededPullZones());
    const staged: Staged = {
      project,
      configurations,
      store,
      // The run's own output, made below: called only once the run is under way.
      warn: (text) => output.warn(text),
    };
    const repository = memoryScriptRepository(store);
    const creations: Array<Parameters<Create>[0]> = [];
    const create: Create = (script) => {
      creations.push(script);
      return (world.create?.(repository.create, staged) ?? repository.create)(
        script,
      );
    };
    const recording = recordingProgress();
    // Every line with how many steps were running when it was printed.
    const printedUnder: Array<readonly [string, number]> = [];
    const uploads: Array<{ script: number; code: string }> = [];
    const published: number[] = [];
    const code = memoryScriptCode(store);
    const releases = memoryReleaseRepository(store);
    const captured = capturedOutput();
    const files = new MemoryFiles(from);
    if (world.link !== undefined) {
      files.write(`${from}/.bunny/script.json`, world.link);
    }
    const never = () => Effect.dieMessage("the link was looked at");
    const untouchable: ProjectDirectoryService = {
      locate: never,
      pathOf: () => {
        throw new Error("the link was looked at");
      },
      read: never,
      readPlain: never,
      write: never,
      remove: never,
    };
    const output: Context.Tag.Service<typeof Output> = {
      ...captured.output,
      success: (text) =>
        Effect.zipRight(
          Effect.sync(() => {
            world.printed?.push(text);
            printedUnder.push([text, recording.running()]);
          }),
          captured.output.success(text),
        ),
      warn: (text) =>
        Effect.zipRight(
          Effect.sync(() => {
            world.printed?.push(text);
            printedUnder.push([text, recording.running()]);
          }),
          captured.output.warn(text),
        ),
    };
    const layer = Layer.mergeAll(
      Layer.succeed(
        ProjectConfig,
        memoryProjectConfig(configurations, {
          cwd: from,
        }),
      ),
      Layer.succeed(
        ProjectDirectory,
        world.linkMustNotBeRead
          ? untouchable
          : memoryProjectDirectory(
              files,
              world.linkUnreadable === undefined
                ? {}
                : { read: world.linkUnreadable },
            ),
      ),
      Layer.succeed(ScriptRepository, { ...repository, create }),
      Layer.succeed(PullZoneHostnames, memoryPullZones(store).hostnames),
      Layer.succeed(ScriptCode, {
        upload: (script, text) =>
          world.uploadRefused
            ? Effect.fail(
                new ApiRejected({
                  operation: "upload",
                  status: 500,
                  message: "refused",
                }),
              )
            : Effect.zipLeft(
                code.upload(script, text),
                Effect.sync(() => void uploads.push({ script, code: text })),
              ),
      }),
      Layer.succeed(ReleaseRepository, {
        ...releases,
        publishLatest: (script) =>
          world.publishRefused
            ? Effect.fail(
                new ApiRejected({
                  operation: "publish",
                  status: 400,
                  message: "Nothing to publish",
                }),
              )
            : Effect.zipLeft(
                releases.publishLatest(script),
                Effect.sync(() => void published.push(script)),
              ),
      }),
      Layer.succeed(Progress, recording.progress),
      Layer.succeed(Output, output),
      Layer.succeed(ApiCredential, {
        account: Effect.succeed({
          credential:
            world.loggedIn === false
              ? Option.none()
              : Option.some(Redacted.make("a-test-key")),
          apiUrl: Option.none(),
          profile: "default",
        }),
      }),
    );
    const outcome = yield* Effect.either(
      runDeploy({
        output: "json",
        verbose: false,
        ...(world.typed === undefined
          ? {}
          : { file: join(project, world.typed) }),
        ...args,
      }),
    ).pipe(Effect.provide(layer));
    return {
      outcome,
      uploads,
      published,
      stderr: captured.stderr(),
      stdout: captured.stdout(),
      staged,
      creations,
      printedUnder,
      steps: recording.events(),
      /** The configuration's text now. */
      configuration: () =>
        configurations.get(join(project, "bunny.jsonc"))?.text,
      /** The link file's text now. */
      link: () => files.read(`${from}/.bunny/script.json`)?.content,
    };
  });

const scoped = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
  runEffect(Effect.scoped(Effect.orDie(effect)));

const failed = (outcome: Either.Either<unknown, unknown>) =>
  Either.getOrThrowWith(Either.flip(outcome), () => new Error("it succeeded"));

const CONFIGURED = `{ ${VERSION}, "scripts": { "id": ${IDS.alpha}, "main": "dist/index.js" } }`;

describe("a project with a configuration", () => {
  test("from a directory below: the file is the configuration's, found beside it and named as it reads from where the command runs", () =>
    scoped(
      Effect.gen(function* () {
        // The test process is somewhere else entirely: nothing here may be read relative to it.
        const { outcome, uploads, published, stderr } = yield* run({
          configuration: CONFIGURED,
          cwd: "src/deep",
        });
        expect<unknown>(Either.getOrThrow(outcome)).toEqual({
          id: IDS.alpha,
          file: "../../dist/index.js",
          published: true,
        });
        expect(uploads).toEqual([{ script: IDS.alpha, code: CODE }]);
        expect(published).toEqual([IDS.alpha]);
        expect(stderr).toContain(
          `info: Using ../../bunny.jsonc (script ${IDS.alpha})`,
        );
      }),
    ));

  test("in the working directory: no line names the file, which is the one the person is looking at", () =>
    scoped(
      Effect.gen(function* () {
        const { outcome, stderr } = yield* run({ configuration: CONFIGURED });
        expect(Either.getOrThrow(outcome)).toMatchObject({
          file: "dist/index.js",
        });
        expect(stderr.filter((line) => line.includes("Using"))).toEqual([]);
      }),
    ));

  test("an id argument wins, and the line then names the file without a script it did not choose", () =>
    scoped(
      Effect.gen(function* () {
        const { uploads, stderr } = yield* run(
          { configuration: CONFIGURED, cwd: "src" },
          { id: IDS.gamma },
        );
        expect(uploads.map((upload) => upload.script)).toEqual([IDS.gamma]);
        expect(stderr).toContain("info: Using ../bunny.jsonc");
        expect(stderr.join("\n")).not.toContain("(script");
      }),
    ));

  test("--verbose says which file was used, here and above", () =>
    scoped(
      Effect.gen(function* () {
        const here = yield* run(
          { configuration: CONFIGURED },
          { verbose: true },
        );
        expect(here.stderr).toContain("debug: Configuration: bunny.jsonc");
        const above = yield* run(
          { configuration: CONFIGURED, cwd: "src" },
          { verbose: true },
        );
        expect(above.stderr).toContain("debug: Configuration: ../bunny.jsonc");
      }),
    ));

  test("beside a section that names a script the link is never looked at, whatever it holds", () =>
    scoped(
      Effect.gen(function* () {
        const { outcome, uploads } = yield* run({
          configuration: CONFIGURED,
          linkMustNotBeRead: true,
        });
        expect(Either.isRight(outcome)).toBe(true);
        expect(uploads.map((upload) => upload.script)).toEqual([IDS.alpha]);
      }),
    ));

  test("control: without a configuration the link is looked at, so the test above can fail", async () => {
    const died = await runEffect(
      Effect.scoped(
        Effect.exit(
          run({ linkMustNotBeRead: true }, { file: "dist/index.js" }),
        ),
      ),
    );
    expect(String(died)).toContain("the link was looked at");
  });

  test("no scripts.id, no link and no id: the failure names the file, with deploy's own hint", () =>
    scoped(
      Effect.gen(function* () {
        const { outcome, uploads } = yield* run({
          configuration: `{ ${VERSION}, "scripts": { "main": "dist/index.js" } }`,
        });
        expect(failed(outcome)).toMatchObject({
          _tag: "ScriptsIdMissing",
          path: "bunny.jsonc",
          argument: "deploy",
        });
        expect(uploads).toEqual([]);
      }),
    ));

  test("no scripts.id and a link beside the file: its id is written into the file, the link removed, and the code goes to that script", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run({
          configuration: `{ ${VERSION}, "scripts": { "main": "dist/index.js" } }`,
          link: JSON.stringify({ id: IDS.alpha }),
        });
        expect(Either.isRight(ran.outcome)).toBe(true);
        expect(ran.uploads.map((upload) => upload.script)).toEqual([IDS.alpha]);
        expect(ran.configuration()).toBe(
          `{ ${VERSION}, "scripts": { "id": ${IDS.alpha}, "main": "dist/index.js" } }`,
        );
        expect(ran.link()).toBeUndefined();
        expect(ran.stderr[0]).toBe(
          `success: Wrote scripts.id ${IDS.alpha} to bunny.jsonc and removed .bunny/script.json. Commit bunny.jsonc.`,
        );
        expect(ran.creations).toEqual([]);
      }),
    ));

  test("a name, no id, and a link beside the file: the linked script is deployed to without --force, and nothing is created", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run({
          configuration: `{ ${VERSION}, "scripts": { "name": "my-script", "main": "dist/index.js" } }`,
          link: JSON.stringify({ id: IDS.alpha }),
        });
        expect(Either.isRight(ran.outcome)).toBe(true);
        expect(ran.uploads.map((upload) => upload.script)).toEqual([IDS.alpha]);
        expect(ran.creations).toEqual([]);
        expect(ran.link()).toBeUndefined();
      }),
    ));

  test("a link beside the file that the system will not read stops the deploy, with --force too: nothing is created past a link that was not read", () =>
    scoped(
      Effect.gen(function* () {
        const named = `{ ${VERSION}, "scripts": { "name": "my-script", "main": "dist/index.js" } }`;
        const ran = yield* run(
          {
            configuration: named,
            link: JSON.stringify({ id: IDS.alpha }),
            linkUnreadable: "EACCES",
          },
          { force: true },
        );
        expect(failed(ran.outcome)).toEqual(
          new ScriptLinkUnusable({
            link: ".bunny/script.json",
            path: "bunny.jsonc",
            reason: { kind: "unavailable", code: "EACCES" },
          }),
        );
        expect(ran.creations).toEqual([]);
        expect(ran.uploads).toEqual([]);
        expect(ran.configuration()).toBe(named);
        // Control: the same deploy with no link at all creates.
        const control = yield* run({ configuration: named }, { force: true });
        expect(Either.isRight(control.outcome)).toBe(true);
        expect(control.creations).toHaveLength(1);
      }),
    ));

  test("a configuration that cannot be read as one stops the deploy with an id and a file typed too: it takes its file from it", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          { configuration: '{\n  "scripts": \n', typed: "dist/index.js" },
          { id: IDS.alpha },
        );
        expect(failed(ran.outcome)).toMatchObject({
          _tag: "ScriptsConfigInvalid",
        });
        expect(ran.uploads).toEqual([]);
      }),
    ));

  test("a deploy that fails after the merge has merged: the file to deploy is missing, and the id is in the configuration", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run({
          configuration: `{ ${VERSION}, "scripts": { "main": "dist/absent.js" } }`,
          link: JSON.stringify({ id: IDS.alpha }),
        });
        expect(failed(ran.outcome)).toMatchObject({
          _tag: "DeployFileMissing",
        });
        expect(ran.configuration()).toBe(
          `{ ${VERSION}, "scripts": { "id": ${IDS.alpha}, "main": "dist/absent.js" } }`,
        );
        expect(ran.link()).toBeUndefined();
        expect(ran.uploads).toEqual([]);
      }),
    ));

  test("the script the file names does not exist: the upload's failure says which file names it, with the API's own failure inside", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run({
          configuration: `{ ${VERSION}, "scripts": { "id": ${IDS.missing}, "main": "dist/index.js" } }`,
        });
        expect(failed(ran.outcome)).toMatchObject({
          _tag: "ConfiguredScriptNotFound",
          path: "bunny.jsonc",
          cause: { _tag: "ScriptNotFound", id: IDS.missing },
        });
        // Typed, the same script fails as it always did.
        const typed = yield* run(
          { configuration: CONFIGURED },
          { id: IDS.missing },
        );
        expect(failed(typed.outcome)).toMatchObject({ _tag: "ScriptNotFound" });
      }),
    ));
});

describe("a project without a configuration", () => {
  test("the linked script is deployed, the typed file is the one uploaded, and nothing names a configuration", () =>
    scoped(
      Effect.gen(function* () {
        const { outcome, uploads, stderr } = yield* run({
          link: JSON.stringify({ id: IDS.gamma }),
          typed: "dist/index.js",
        });
        expect(Either.isRight(outcome)).toBe(true);
        expect(uploads).toEqual([{ script: IDS.gamma, code: CODE }]);
        expect(stderr.filter((line) => line.includes("Using"))).toEqual([]);
      }),
    ));

  test("a bunny.jsonc without a scripts section is not a configuration: no file typed is the answer of link mode", () =>
    scoped(
      Effect.gen(function* () {
        const { outcome } = yield* run({
          configuration: '{ "sites": {} }',
          link: JSON.stringify({ id: IDS.gamma }),
        });
        expect(failed(outcome)).toMatchObject({ _tag: "DeployFileNotGiven" });
      }),
    ));

  test("no link and no id: the family's answer, before the file is asked for", () =>
    scoped(
      Effect.gen(function* () {
        const { outcome } = yield* run({});
        expect(failed(outcome)).toMatchObject({ _tag: "NoLinkedScript" });
      }),
    ));
});

describe("what scripts.main names", () => {
  const naming = (
    main: string,
    plant?: World["plant"],
    cwd?: string,
  ): World => ({
    configuration: `{ ${VERSION}, "scripts": { "id": ${IDS.alpha}, "main": "${main}" } }`,
    ...(plant === undefined ? {} : { plant }),
    ...(cwd === undefined ? {} : { cwd }),
  });

  test.skipIf(process.getuid?.() === 0)(
    "a file the system will not let be read: its own failure, the system's code, and the path as it reads from here",
    () =>
      scoped(
        Effect.gen(function* () {
          const { outcome, uploads } = yield* run(
            naming(
              "dist/index.js",
              (project) => chmodSync(join(project, "dist", "index.js"), 0o000),
              "src",
            ),
          );
          expect(failed(outcome)).toMatchObject({
            _tag: "ScriptsMainUnreadable",
            path: "../bunny.jsonc",
            main: "../dist/index.js",
            code: "EACCES",
          });
          expect(uploads).toEqual([]);
        }),
      ),
  );

  test("a named pipe: refused, and never opened (opening it would wait for ever)", () =>
    scoped(
      Effect.gen(function* () {
        const { outcome, uploads } = yield* run(
          naming("dist/pipe", (project) => {
            const made = Bun.spawnSync([
              "mkfifo",
              join(project, "dist", "pipe"),
            ]);
            if (made.exitCode !== 0) throw new Error("mkfifo failed");
          }),
        );
        expect(failed(outcome)).toMatchObject({
          _tag: "ScriptsMainNotAFile",
          path: "bunny.jsonc",
          main: "dist/pipe",
          what: "something that is not a file",
        });
        expect(uploads).toEqual([]);
      }),
    ));

  test("a link to a directory, and a directory: a directory", () =>
    scoped(
      Effect.gen(function* () {
        const direct = yield* run(naming("dist"));
        expect(failed(direct.outcome)).toMatchObject({
          _tag: "ScriptsMainNotAFile",
          main: "dist",
          what: "a directory",
        });
        const linked = yield* run(
          naming("built", (project) =>
            symlinkSync(join(project, "dist"), join(project, "built")),
          ),
        );
        expect(failed(linked.outcome)).toMatchObject({
          _tag: "ScriptsMainNotAFile",
          what: "a directory",
        });
      }),
    ));

  test("a link to a file is followed: the rule on main is on its text", () =>
    scoped(
      Effect.gen(function* () {
        const { uploads } = yield* run(
          naming("built.js", (project) =>
            symlinkSync(
              join(project, "dist", "index.js"),
              join(project, "built.js"),
            ),
          ),
        );
        expect(uploads).toEqual([{ script: IDS.alpha, code: CODE }]);
      }),
    ));

  test("a file that is not there: named by the configuration, and a number is not taken for an id", () =>
    scoped(
      Effect.gen(function* () {
        const above = yield* run(naming("1001", undefined, "src"));
        expect(failed(above.outcome)).toMatchObject({
          _tag: "DeployFileMissing",
          file: "../1001",
          looksLikeId: false,
          namedBy: Option.some("../bunny.jsonc"),
        });
        // From the project itself the file reads as a bare number, and is still the configuration's file.
        const here = yield* run(naming("1001"));
        expect(failed(here.outcome)).toMatchObject({
          _tag: "DeployFileMissing",
          file: "1001",
          looksLikeId: false,
          namedBy: Option.some("bunny.jsonc"),
        });
      }),
    ));

  test("a path through a file is nothing with that name: not found, as a file that is absent", () =>
    scoped(
      Effect.gen(function* () {
        const { outcome } = yield* run(naming("dist/index.js/inside.js"));
        expect(failed(outcome)).toMatchObject({
          _tag: "DeployFileMissing",
          file: "dist/index.js/inside.js",
          namedBy: Option.some("bunny.jsonc"),
        });
      }),
    ));

  /** Directories closed by a case, opened again after it so the temporary directory can be removed. */
  const closed: string[] = [];
  const refusals: ReadonlyArray<readonly [string, string, World["plant"]]> = [
    [
      "in a directory that may not be entered",
      "EACCES",
      (project) => {
        mkdirSync(join(project, "closed"));
        writeFileSync(join(project, "closed", "index.js"), CODE);
        chmodSync(join(project, "closed"), 0o000);
        closed.push(join(project, "closed"));
      },
    ],
    [
      "a link to itself",
      "ELOOP",
      (project) => {
        mkdirSync(join(project, "closed"));
        symlinkSync(
          join(project, "closed", "index.js"),
          join(project, "closed", "index.js"),
        );
      },
    ],
  ];
  for (const [name, code, plant] of refusals) {
    test.skipIf(code === "EACCES" && process.getuid?.() === 0)(
      `${name}: there and refused, so it is said with the system's code and not as "not found"`,
      () =>
        scoped(
          Effect.gen(function* () {
            const { outcome, uploads } = yield* run(
              naming("closed/index.js", plant),
            ).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  for (const directory of closed.splice(0)) {
                    chmodSync(directory, 0o700);
                  }
                }),
              ),
            );
            expect(failed(outcome)).toMatchObject({
              _tag: "ScriptsMainUnreadable",
              path: "bunny.jsonc",
              main: "closed/index.js",
              code,
            });
            expect(uploads).toEqual([]);
          }),
        ),
    );
  }
});

describe("a typed file", () => {
  test("that is not there: not named by any configuration, though one is present", () =>
    scoped(
      Effect.gen(function* () {
        const { outcome } = yield* run({
          configuration: CONFIGURED,
          typed: "dist/absent.js",
        });
        expect(failed(outcome)).toMatchObject({
          _tag: "DeployFileMissing",
          namedBy: Option.none(),
        });
      }),
    ));

  test.skipIf(process.getuid?.() === 0)(
    "in a directory that may not be entered: not found, as it always was, and never the configuration's failure",
    () =>
      scoped(
        Effect.gen(function* () {
          let shut = "";
          const { outcome } = yield* run({
            configuration: CONFIGURED,
            typed: "shut/index.js",
            plant: (project) => {
              shut = join(project, "shut");
              mkdirSync(shut);
              chmodSync(shut, 0o000);
            },
          }).pipe(Effect.ensuring(Effect.sync(() => chmodSync(shut, 0o700))));
          expect(failed(outcome)).toMatchObject({
            _tag: "DeployFileMissing",
            namedBy: Option.none(),
          });
        }),
      ),
  );

  test("a number with no id given is probably an id; with an id given it is a file", () =>
    scoped(
      Effect.gen(function* () {
        const bare = yield* run(
          { configuration: CONFIGURED },
          { file: "424242" },
        );
        expect(failed(bare.outcome)).toMatchObject({
          _tag: "DeployFileMissing",
          looksLikeId: true,
        });
        const withId = yield* run(
          { configuration: CONFIGURED },
          { file: "424242", id: IDS.alpha },
        );
        expect(failed(withId.outcome)).toMatchObject({
          _tag: "DeployFileMissing",
          looksLikeId: false,
        });
      }),
    ));

  test.each([
    "absent/v2.js",
    "1001.js",
    "v1001",
    "0123",
    "0",
  ])("%s is not a whole script id: no hint about --id", (file) =>
    scoped(
      Effect.gen(function* () {
        const { outcome } = yield* run({ configuration: CONFIGURED }, { file });
        expect(failed(outcome)).toMatchObject({
          _tag: "DeployFileMissing",
          looksLikeId: false,
        });
      }),
    ));

  test("a directory is left to the read, and fails there as an unexpected error, with or without a configuration", () =>
    scoped(
      Effect.gen(function* () {
        for (const world of [{ configuration: CONFIGURED }, {}]) {
          const { outcome } = yield* run(
            { ...world, typed: "dist" },
            { id: IDS.alpha },
          );
          expect(failed(outcome)).toMatchObject({
            _tag: "DeployFileUnreadable",
          });
        }
      }),
    ));
});

describe("the order of the checks", () => {
  test("the file is asked for before the login: logged out, a missing file is what is said", () =>
    scoped(
      Effect.gen(function* () {
        const { outcome } = yield* run({
          configuration: `{ ${VERSION}, "scripts": { "id": ${IDS.alpha}, "main": "dist/absent.js" } }`,
          loggedIn: false,
        });
        expect(failed(outcome)).toMatchObject({ _tag: "DeployFileMissing" });
      }),
    ));

  test("logged out with everything else right: the login is what fails, and nothing is uploaded", () =>
    scoped(
      Effect.gen(function* () {
        const { outcome, uploads } = yield* run({
          configuration: CONFIGURED,
          loggedIn: false,
        });
        expect(failed(outcome)).toMatchObject({ _tag: "NotLoggedIn" });
        expect(uploads).toEqual([]);
      }),
    ));

  test("--skip-publish uploads and does not publish", () =>
    scoped(
      Effect.gen(function* () {
        const { outcome, uploads, published } = yield* run(
          { configuration: CONFIGURED },
          { "skip-publish": true },
        );
        expect(Either.getOrThrow(outcome)).toMatchObject({ published: false });
        expect(uploads.length).toBe(1);
        expect(published).toEqual([]);
      }),
    ));
});

describe("how the failures of deploy read", () => {
  const worded = (
    tag: keyof typeof deployErrors,
    failure: Record<string, unknown>,
  ) => {
    const entry: unknown = deployErrors[tag];
    return typeof entry === "function" ? entry(failure) : entry;
  };

  test("what scripts.main names is said with the key, and no absolute path", () => {
    expect(
      worded("ScriptsMainNotAFile", {
        path: "../bunny.jsonc",
        main: "../dist",
        what: "a directory",
      }),
    ).toEqual({
      message: "scripts.main in ../bunny.jsonc names a directory: ../dist",
      hint: "Name the built file.",
    });
    expect(
      worded("ScriptsMainUnreadable", {
        path: "bunny.jsonc",
        main: "dist/index.js",
        code: "EACCES",
      }),
    ).toEqual({
      message: "Could not read dist/index.js (EACCES).",
      hint: "Named by scripts.main in bunny.jsonc.",
    });
  });

  test("a file that is not there: a hint for a number that was typed, another for a name the configuration gave, none otherwise", () => {
    const missing = (looksLikeId: boolean, namedBy: Option.Option<string>) =>
      worded("DeployFileMissing", { file: "1001", looksLikeId, namedBy });
    expect(missing(true, Option.none())).toEqual({
      message: "File not found: 1001",
      hint: "To deploy to script 1001, pass it as --id 1001.",
    });
    expect(missing(false, Option.some("bunny.jsonc"))).toEqual({
      message: "File not found: 1001",
      hint: "Named by scripts.main in bunny.jsonc.",
    });
    expect(missing(false, Option.none())).toEqual({
      message: "File not found: 1001",
    });
  });

  test("nothing to deploy, and a configuration that names no file", () => {
    expect(worded("DeployFileNotGiven", {})).toEqual({
      message: "No file to deploy.",
      hint: "Pass the built file, or name it as scripts.main in bunny.jsonc.",
    });
    expect(worded("ScriptsMainMissing", { path: "bunny.jsonc" })).toEqual({
      message: "bunny.jsonc names no file to deploy.",
      hint: "Set scripts.main in it, or pass the built file.",
    });
  });
});

/** A project whose configuration names a script to create. */
const named = (extra = "") =>
  `{\n  ${VERSION},\n  "scripts": {\n    "name": "my-script",${extra}\n    "main": "dist/index.js"\n  }\n}\n`;
const NAMED = named();
/** `NAMED` once a script's id is recorded in it. */
const recordedIn = (id: number, extra = "") =>
  `{\n  ${VERSION},\n  "scripts": {\n    "id": ${id},\n    "name": "my-script",${extra}\n    "main": "dist/index.js"\n  }\n}\n`;

describe("a configuration that names a script to create", () => {
  test("without --force nothing is created, nothing written, and the failure says what would be", () =>
    scoped(
      Effect.gen(function* () {
        for (const args of [{}, { force: false }]) {
          const ran = yield* run({ configuration: NAMED, cwd: "src" }, args);
          expect(failed(ran.outcome)).toEqual(
            expect.objectContaining({
              _tag: "ScriptCreationNeedsForce",
              name: "my-script",
              kind: "standalone",
              path: "../bunny.jsonc",
            }),
          );
          expect(ran.creations).toEqual([]);
          expect(ran.uploads).toEqual([]);
          expect(ran.configuration()).toBe(NAMED);
        }
      }),
    ));

  test("with --force: created with a pull zone, its id written first in the section, the code uploaded to it, and said in that order", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run({ configuration: NAMED }, { force: true });
        const result = Either.getOrThrow(ran.outcome);
        expect(ran.creations).toEqual([
          {
            name: "my-script",
            kind: "standalone",
            pullZone: Option.some({ name: Option.none() }),
          },
        ]);
        expect(ran.configuration()).toBe(recordedIn(result.id));
        expect(ran.uploads).toEqual([{ script: result.id, code: CODE }]);
        expect(ran.published).toEqual([result.id]);
        expect(ran.stderr).toEqual([
          `success: Created script "my-script" (${result.id}).`,
          "success: Wrote scripts.id to bunny.jsonc. Commit it: without it, deploy --force creates another script.",
          "success: Code uploaded.",
          "success: Deployment published.",
        ]);
        expect(ran.stdout).toEqual([]);
      }),
    ));

  test("the document of a deploy that created says so, with the file's path as it is printed; one that did not has no such key", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          { configuration: NAMED, cwd: "src" },
          { force: true },
        );
        const result = Either.getOrThrow(ran.outcome);
        expect(result.created).toEqual({
          id: result.id,
          name: "my-script",
          type: "standalone",
          hostname: expect.stringMatching(/^https:\/\//),
          configFile: "../bunny.jsonc",
        });
        const plain = yield* run(
          { configuration: CONFIGURED },
          { force: true },
        );
        expect("created" in Either.getOrThrow(plain.outcome)).toBe(false);
      }),
    ));

  test.each([
    ["no zone answered", [], null],
    ["a zone with an empty address", [""], ""],
  ] as const)("the document's hostname, %s", (_name, hostnames, expected) =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: NAMED,
            create: (real) => (script) =>
              Effect.map(real(script), (created) => ({
                ...created,
                // The zone the creation answered, with the address under test; none of them for "no zone".
                pullZones: created.pullZones
                  .slice(0, hostnames.length)
                  .map((zone, index) => ({
                    ...zone,
                    hostname: hostnames[index] ?? zone.hostname,
                  })),
              })),
          },
          { force: true },
        );
        expect(Either.getOrThrow(ran.outcome).created?.hostname).toBe(expected);
      }),
    ));

  test.each([
    ["none written", "", "standalone"],
    ["standalone", `\n    "type": "standalone",`, "standalone"],
    ["middleware", `\n    "type": "middleware",`, "middleware"],
  ] as const)("the kind created, %s", (_name, extra, kind) =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          { configuration: named(extra) },
          { force: true },
        );
        const result = Either.getOrThrow(ran.outcome);
        expect(ran.creations.map((script) => script.kind)).toEqual([kind]);
        expect(result.created?.type).toBe(kind);
        expect(ran.configuration()).toBe(recordedIn(result.id, extra));
      }),
    ));

  test("from a directory below, the file above is the one written, and is named as it reads from there", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          { configuration: NAMED, cwd: "src/deep" },
          { force: true },
        );
        const result = Either.getOrThrow(ran.outcome);
        expect(ran.configuration()).toBe(recordedIn(result.id));
        expect(ran.stderr.slice(0, 3)).toEqual([
          "info: Using ../../bunny.jsonc",
          `success: Created script "my-script" (${result.id}).`,
          "success: Wrote scripts.id to ../../bunny.jsonc. Commit it: without it, deploy --force creates another script.",
        ]);
      }),
    ));

  test("deployed again, the id written is the script: nothing is created, the flag is not needed, and the same script takes the code", () =>
    scoped(
      Effect.gen(function* () {
        const first = yield* run({ configuration: NAMED }, { force: true });
        const created = Either.getOrThrow(first.outcome).id;
        for (const args of [{}, { force: true }]) {
          const again = yield* run({}, args, first.staged);
          expect(Either.getOrThrow(again.outcome)).toEqual({
            id: created,
            file: "dist/index.js",
            published: true,
          });
          expect(again.creations).toEqual([]);
          expect(again.uploads).toEqual([{ script: created, code: CODE }]);
          expect(again.configuration()).toBe(recordedIn(created));
        }
      }),
    ));

  test("an id typed, or an id in the file, beside a name: nothing is created and nothing written, with --force or without", () =>
    scoped(
      Effect.gen(function* () {
        const withId = recordedIn(IDS.alpha);
        for (const force of [true, false]) {
          const typed = yield* run(
            { configuration: NAMED },
            { id: IDS.gamma, force },
          );
          expect(typed.creations).toEqual([]);
          expect(typed.uploads.map((upload) => upload.script)).toEqual([
            IDS.gamma,
          ]);
          expect(typed.configuration()).toBe(NAMED);
          const inFile = yield* run({ configuration: withId }, { force });
          expect(inFile.creations).toEqual([]);
          expect(inFile.uploads.map((upload) => upload.script)).toEqual([
            IDS.alpha,
          ]);
          expect(inFile.configuration()).toBe(withId);
        }
      }),
    ));

  test("--force in a project with no configuration changes nothing", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          { typed: "dist/index.js" },
          { id: IDS.alpha, force: true },
        );
        expect(ran.creations).toEqual([]);
        expect(ran.uploads.map((upload) => upload.script)).toEqual([IDS.alpha]);
      }),
    ));

  test("--skip-publish: created, recorded, uploaded, not published", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          { configuration: NAMED },
          { force: true, "skip-publish": true },
        );
        const result = Either.getOrThrow(ran.outcome);
        expect(result.published).toBe(false);
        expect(ran.uploads.length).toBe(1);
        expect(ran.published).toEqual([]);
        expect(ran.configuration()).toBe(recordedIn(result.id));
      }),
    ));

  test("in text mode the address is printed after the publish, as for any deploy", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          { configuration: NAMED },
          { force: true, output: "text" },
        );
        expect(Either.isRight(ran.outcome)).toBe(true);
        expect(ran.stderr.slice(0, 2).join("\n")).toContain("Created script");
        expect([...ran.stdout, ...ran.stderr].join("\n")).toContain("https://");
      }),
    ));
});

describe("a script to create: what is refused before anything exists, and in which order", () => {
  const nothingDone = (ran: {
    creations: ReadonlyArray<unknown>;
    uploads: ReadonlyArray<unknown>;
  }) => {
    expect(ran.creations).toEqual([]);
    expect(ran.uploads).toEqual([]);
  };

  test("the file to deploy is missing: said first, though the configuration is unwritable, the flag absent and nobody logged in", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run({
          configuration: named().replace("dist/index.js", "dist/absent.js"),
          unwritable: "EACCES",
          loggedIn: false,
        });
        expect(failed(ran.outcome)).toMatchObject({
          _tag: "DeployFileMissing",
        });
        nothingDone(ran);
      }),
    ));

  test("the configuration may not be written: said before the flag is asked for and before the login, with the path as it reads from here", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run({
          configuration: NAMED,
          unwritable: "EROFS",
          loggedIn: false,
          cwd: "src",
        });
        expect(failed(ran.outcome)).toMatchObject({
          _tag: "ScriptIdNotRecordable",
          path: "../bunny.jsonc",
          reason: { kind: "unavailable", code: "EROFS" },
        });
        nothingDone(ran);
        // With the flag too: it is not what was missing.
        const forced = yield* run(
          { configuration: NAMED, unwritable: "EROFS" },
          { force: true },
        );
        expect(failed(forced.outcome)).toMatchObject({
          _tag: "ScriptIdNotRecordable",
        });
        nothingDone(forced);
      }),
    ));

  test("a text the id cannot be placed in: a comment that opens on the section's line and closes below", () =>
    scoped(
      Effect.gen(function* () {
        const text = `{\n  ${VERSION},\n  "scripts": { /* opens\n  closes */\n    "name": "my-script",\n    "main": "dist/index.js"\n  }\n}\n`;
        const ran = yield* run({ configuration: text }, { force: true });
        expect(failed(ran.outcome)).toMatchObject({
          _tag: "ScriptIdNotRecordable",
          path: "bunny.jsonc",
          reason: { kind: "edit" },
        });
        nothingDone(ran);
        expect(ran.configuration()).toBe(text);
      }),
    ));

  test("the flag is asked for before the login", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run({ configuration: NAMED, loggedIn: false });
        expect(failed(ran.outcome)).toMatchObject({
          _tag: "ScriptCreationNeedsForce",
        });
        nothingDone(ran);
      }),
    ));

  test("logged out with everything else right and the flag given: the login is what fails, and nothing is created", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          { configuration: NAMED, loggedIn: false },
          { force: true },
        );
        expect(failed(ran.outcome)).toMatchObject({ _tag: "NotLoggedIn" });
        nothingDone(ran);
        expect(ran.configuration()).toBe(NAMED);
      }),
    ));

  test("a name with a character that is not shown is an issue of the configuration, said with the character written out", () =>
    scoped(
      Effect.gen(function* () {
        const hidden = String.fromCodePoint(0x202e);
        const ran = yield* run(
          { configuration: NAMED.replace("my-script", `my${hidden}script`) },
          { force: true },
        );
        expect(failed(ran.outcome)).toMatchObject({
          _tag: "ScriptsConfigInvalid",
          of: "section",
          issues: [
            'scripts.name: holds a character that is not shown ("my\\u{202e}script")',
          ],
        });
        nothingDone(ran);
      }),
    ));
});

describe("a script to create: after the creation", () => {
  test("the write is refused: the script exists, its id is said twice over, nothing is uploaded, and the path is as it reads from here", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: NAMED,
            cwd: "src",
            create: (real, staged) => (script) =>
              Effect.tap(real(script), () =>
                Effect.sync(() => {
                  const path = join(staged.project, "bunny.jsonc");
                  staged.configurations.set(path, {
                    text: NAMED,
                    unwritable: "EACCES",
                  });
                }),
              ),
          },
          { force: true },
        );
        const failure = failed(ran.outcome);
        expect(failure).toMatchObject({
          _tag: "ScriptCreatedNotRecorded",
          name: "my-script",
          path: "../bunny.jsonc",
          reason: { kind: "unavailable", code: "EACCES" },
        });
        const id = "id" in Object(failure) ? Object(failure).id : undefined;
        expect(ran.stderr).toEqual([
          "info: Using ../bunny.jsonc",
          `success: Created script "my-script" (${id}).`,
          `warn: The id of script "my-script" (${id}) was not written to ../bunny.jsonc.`,
        ]);
        expect(ran.uploads).toEqual([]);
        expect(ran.configuration()).toBe(NAMED);
      }),
    ));

  test("an id written into the file while the script was being created is kept, and both ids are named", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: NAMED,
            create: (real, staged) => (script) =>
              Effect.tap(real(script), () =>
                Effect.sync(() => {
                  staged.configurations.set(
                    join(staged.project, "bunny.jsonc"),
                    { text: recordedIn(4242) },
                  );
                }),
              ),
          },
          { force: true },
        );
        expect(failed(ran.outcome)).toMatchObject({
          _tag: "ScriptCreatedNotRecorded",
          reason: { kind: "has-id", found: 4242 },
        });
        expect(ran.configuration()).toBe(recordedIn(4242));
        expect(ran.uploads).toEqual([]);
      }),
    ));

  test("nothing of the API's answer reaches the file but the id, through the real edit", () =>
    scoped(
      Effect.gen(function* () {
        const CANARY = "canary-7f3a";
        const ran = yield* run(
          {
            configuration: NAMED,
            create: (real) => (script) =>
              Effect.map(real(script), (created) => ({
                ...created,
                name: `${CANARY}-name`,
                pullZones: created.pullZones.map((zone) => ({
                  ...zone,
                  hostname: `https://${CANARY}.example`,
                })),
              })),
          },
          { force: true },
        );
        const result = Either.getOrThrow(ran.outcome);
        // The answered name is what is printed and what the document holds; the file holds the number.
        expect(result.created?.name).toBe(`${CANARY}-name`);
        expect(ran.stderr[0]).toBe(
          `success: Created script "${CANARY}-name" (${result.id}).`,
        );
        expect(ran.configuration()).toBe(recordedIn(result.id));
      }),
    ));

  test("the upload fails after the creation: the id is in the file by then, the failure is the upload's own, and the next deploy creates nothing", () =>
    scoped(
      Effect.gen(function* () {
        const first = yield* run(
          { configuration: NAMED, uploadRefused: true },
          { force: true },
        );
        expect(failed(first.outcome)).toMatchObject({
          _tag: "ApiRejected",
          operation: "upload",
        });
        expect(first.creations.length).toBe(1);
        const written = first.configuration() ?? "";
        const id = Number(/"id": (\d+),/.exec(written)?.[1]);
        expect(written).toBe(recordedIn(id));
        expect(first.stderr.slice(0, 2)).toEqual([
          `success: Created script "my-script" (${id}).`,
          "success: Wrote scripts.id to bunny.jsonc. Commit it: without it, deploy --force creates another script.",
        ]);
        const again = yield* run({}, { force: true }, first.staged);
        expect(again.creations).toEqual([]);
        expect(again.uploads).toEqual([{ script: id, code: CODE }]);
      }),
    ));

  test("a name that would break a sentence is printed through the printer: quoted, cut, and with nothing that is not shown", () =>
    scoped(
      Effect.gen(function* () {
        const long = `say "hi" ${"x".repeat(80)}`;
        const ran = yield* run({
          configuration: NAMED.replace("my-script", long.replace(/"/g, '\\"')),
        });
        const failure = failed(ran.outcome);
        expect(failure).toMatchObject({ _tag: "ScriptCreationNeedsForce" });
        const entry: unknown = deployErrors.ScriptCreationNeedsForce;
        const worded = typeof entry === "function" ? entry(failure) : undefined;
        expect(worded?.message).toBe(
          `bunny.jsonc names script "say \\"hi\\" ${"x".repeat(51)}…", which has no id: deploying would create a new standalone script and a pull zone.`,
        );
      }),
    ));
});

describe("a creation whose outcome is not known is said before its own failure", () => {
  const unknown = [
    [
      new ApiUnreachable({ operation: "create", code: "ECONNRESET" }),
      "the bunny.net API could not be reached (ECONNRESET)",
    ],
    [
      new ApiUnreachable({ operation: "create" }),
      "the bunny.net API could not be reached (no answer)",
    ],
    [
      new ApiRejected({ operation: "create", status: 502, message: "bad" }),
      "the API answered 502",
    ],
    [
      new ScriptCreationUnread({ name: "my-script" }),
      "the API's answer could not be read",
    ],
  ] as const;
  test.each(
    unknown.map(([failure, why]) => [failure._tag, why, failure] as const),
  )("%s: %s", (_tag, why, failure) =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: NAMED,
            cwd: "src",
            create: () => () => Effect.fail(failure),
          },
          { force: true },
        );
        // The failure itself, untouched: its own sentence and exit code follow. One is worded by `deploy` with the configuration's path, and is that failure with the path added.
        if (failure._tag === "ScriptCreationUnread") {
          expect(failed(ran.outcome)).toMatchObject({
            _tag: "DeployCreationUnread",
            name: "my-script",
            path: "../bunny.jsonc",
          });
        } else {
          expect(failed(ran.outcome)).toBe(failure);
        }
        expect(ran.stderr).toEqual([
          "info: Using ../bunny.jsonc",
          `warn: Script "my-script" may have been created: ${why}. Run \`bunny scripts list\`: if a new script of that name is there, set scripts.id in ../bunny.jsonc to its id before deploying again.`,
        ]);
        expect(ran.stdout).toEqual([]);
        expect(ran.uploads).toEqual([]);
        expect(ran.configuration()).toBe(NAMED);
      }),
    ));

  test("a creation the API refused says nothing of a script that may exist", () =>
    scoped(
      Effect.gen(function* () {
        const failure = new ApiRejected({
          operation: "create",
          status: 400,
          message: "no",
        });
        const ran = yield* run(
          { configuration: NAMED, create: () => () => Effect.fail(failure) },
          { force: true },
        );
        expect(failed(ran.outcome)).toBe(failure);
        expect(ran.stderr).toEqual([]);
      }),
    ));

  describe("creationMayHaveHappened", () => {
    const rejected = (status: number) =>
      new ApiRejected({ operation: "create", status, message: "x" });
    test.each([
      [399, true],
      [302, true],
      [400, false],
      [408, false],
      [409, false],
      [499, false],
      [500, true],
      [503, true],
    ])("a status of %i: a script may exist, %p", (status, may) => {
      expect(Option.isSome(creationMayHaveHappened(rejected(status)))).toBe(
        may,
      );
    });

    test.each([
      ["no login", new NotLoggedIn()],
      ["no such profile", new ProfileNotFound({ profile: "work" })],
      [
        "an input the client refused before sending",
        new ApiInputRejected({ operation: "create", paths: ["Name"] }),
      ],
    ])("%s: nothing was sent, so no script can exist", (_name, failure) => {
      expect(creationMayHaveHappened(failure)).toEqual(Option.none());
    });

    test("an answer that was a success and did not have the shape of a script: one may exist", () => {
      expect(
        creationMayHaveHappened(
          new ApiDrift({ operation: "create", status: 201, cause: "shape" }),
        ),
      ).toEqual(Option.some("the API's answer could not be read"));
      expect(
        creationMayHaveHappened(new ScriptCreationUnread({ name: "x" })),
      ).toEqual(Option.some("the API's answer could not be read"));
    });

    test("an answer that could not be read follows its status too", () => {
      const garbled = (status: number) =>
        creationMayHaveHappened(
          new ApiGarbled({
            operation: "create",
            status,
            contentType: "text/html",
            excerpt: "<html>",
          }),
        );
      expect(garbled(404)).toEqual(Option.none());
      expect(garbled(502)).toEqual(Option.some("the API answered 502"));
    });
  });
});

describe("a script to create: an interrupt, and what is printed under a step", () => {
  test("no step is running when a line of the creation is printed, whether it succeeds, fails or is not recorded", () =>
    scoped(
      Effect.gen(function* () {
        const worlds: ReadonlyArray<World> = [
          { configuration: NAMED },
          {
            configuration: NAMED,
            create: () => () =>
              Effect.fail(new ApiUnreachable({ operation: "create" })),
          },
          {
            configuration: NAMED,
            create: (real, staged) => (script) =>
              Effect.tap(real(script), () =>
                Effect.sync(
                  () =>
                    void staged.configurations.delete(
                      join(staged.project, "bunny.jsonc"),
                    ),
                ),
              ),
          },
        ];
        for (const world of worlds) {
          const ran = yield* run(world, { force: true });
          const ofCreation = ran.printedUnder.filter(
            ([line]) => !line.startsWith("Code") && !line.startsWith("Deploy"),
          );
          expect(ofCreation.length).toBeGreaterThan(0);
          expect(ofCreation.map(([, running]) => running)).toEqual(
            ofCreation.map(() => 0),
          );
          // And the creation did run under a step of its own.
          expect(ran.steps).toContainEqual({
            event: "started",
            label: 'Creating script "my-script"...',
          });
        }
      }),
    ));

  test("control: a line printed while a step runs is seen as such", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: NAMED,
            // Printed from inside the creation, which is inside the step.
            create: (real, staged) => (script) =>
              Effect.zipRight(
                staged.warn("printed inside the step"),
                real(script),
              ),
          },
          { force: true },
        );
        expect(ran.printedUnder[0]).toEqual(["printed inside the step", 1]);
      }),
    ));

  /** A creation held open until released, so that an interrupt can be sent while it is under way; then what `then` does. */
  const held = (then: (real: Create, staged: Staged) => Create) =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const printed: string[] = [];
      const world: World = {
        configuration: NAMED,
        printed,
        create: (real, staged) => (script) =>
          Effect.zipRight(
            Effect.zipRight(
              Deferred.succeed(started, undefined),
              Deferred.await(release),
            ),
            then(real, staged)(script),
          ),
      };
      const fiber = yield* Effect.fork(run(world, { force: true }));
      yield* Deferred.await(started);
      yield* Fiber.interruptFork(fiber);
      yield* Deferred.succeed(release, undefined);
      const exit = yield* Fiber.await(fiber);
      expect(Exit.isFailure(exit) && Cause.isInterrupted(exit.cause)).toBe(
        true,
      );
      return printed;
    });

  test("interrupted while the creation is under way: what was created and that its id was written are printed before the run ends, and nothing is uploaded after", () =>
    scoped(
      Effect.gen(function* () {
        const printed = yield* held((real) => real);
        expect(printed.length).toBe(2);
        expect(printed[0]).toMatch(/^Created script "my-script" \(\d+\)\.$/);
        expect(printed[1]).toBe(
          "Wrote scripts.id to bunny.jsonc. Commit it: without it, deploy --force creates another script.",
        );
      }),
    ));

  test("interrupted, and the API then cannot be reached: the warning is printed before the run ends", () =>
    scoped(
      Effect.gen(function* () {
        const printed = yield* held(
          () => () => Effect.fail(new ApiUnreachable({ operation: "create" })),
        );
        expect(printed).toEqual([
          'Script "my-script" may have been created: the bunny.net API could not be reached (no answer). Run `bunny scripts list`: if a new script of that name is there, set scripts.id in bunny.jsonc to its id before deploying again.',
        ]);
      }),
    ));

  test("interrupted, and the write then fails: the id is printed, and that it was not written", () =>
    scoped(
      Effect.gen(function* () {
        const printed = yield* held(
          (real, staged) => (script) =>
            Effect.tap(real(script), () =>
              Effect.sync(
                () =>
                  void staged.configurations.delete(
                    join(staged.project, "bunny.jsonc"),
                  ),
              ),
            ),
        );
        expect(printed.length).toBe(2);
        expect(printed[0]).toMatch(/^Created script "my-script" \(\d+\)\.$/);
        expect(printed[1]).toMatch(
          /^The id of script "my-script" \(\d+\) was not written to bunny\.jsonc\.$/,
        );
      }),
    ));
});

describe("how the failures of a creation by deploy read", () => {
  const worded = (
    tag: keyof typeof deployErrors,
    failure: Record<string, unknown>,
  ) => {
    const entry: unknown = deployErrors[tag];
    return typeof entry === "function" ? entry(failure) : entry;
  };
  const ADD =
    'Add "id": 4242 to the scripts section of ../bunny.jsonc, then deploy again. Without it, deploy --force creates another script.';
  const not = (reason: Record<string, unknown>) =>
    worded("ScriptCreatedNotRecorded", {
      id: 4242,
      name: "my-script",
      path: "../bunny.jsonc",
      reason,
    });

  test("a script that would be created, without the flag", () => {
    expect(
      worded("ScriptCreationNeedsForce", {
        name: "my-script",
        kind: "middleware",
        path: "../bunny.jsonc",
      }),
    ).toEqual({
      message:
        '../bunny.jsonc names script "my-script", which has no id: deploying would create a new middleware script and a pull zone.',
      hint: "Pass --force to create them, or set scripts.id to deploy to an existing script.",
    });
  });

  test("a configuration the id cannot be recorded in: each reason, and that nothing was created", () => {
    expect(
      worded("ScriptIdNotRecordable", {
        path: "bunny.jsonc",
        reason: { kind: "unavailable", code: "EROFS" },
      }),
    ).toEqual({
      message:
        "bunny.jsonc cannot be written to (EROFS), and the id of the script to create has to be written there. Nothing was created.",
      hint: "Make the file writable, or create the script with `bunny scripts create` and set scripts.id by hand.",
    });
    expect(
      worded("ScriptIdNotRecordable", {
        path: "bunny.jsonc",
        reason: { kind: "edit" },
      }),
    ).toEqual({
      message:
        "Could not work out where to add scripts.id in bunny.jsonc, so nothing was created.",
      hint: 'Put the opening brace of "scripts" on a line with no comment that continues below it, or create the script with `bunny scripts create` and set scripts.id by hand.',
    });
  });

  test("a script created and not recorded: each reason has its sentence, and each names the id", () => {
    expect(not({ kind: "unavailable", code: "ENOSPC" })).toEqual({
      message:
        'Created script "my-script" (4242), but could not write its id to ../bunny.jsonc (ENOSPC).',
      hint: `Check ../bunny.jsonc first: a write that failed midway can leave it damaged. ${ADD}`,
    });
    expect(not({ kind: "gone" })).toEqual({
      message:
        'Created script "my-script" (4242), but could not write its id to ../bunny.jsonc: the file is no longer there.',
      hint: 'Put ../bunny.jsonc back with "id": 4242 in its scripts section, then deploy again. Without it, deploy --force creates another script.',
    });
    expect(not({ kind: "changed" })).toEqual({
      message:
        'Created script "my-script" (4242), but could not write its id to ../bunny.jsonc: the file changed during the deploy.',
      hint: ADD,
    });
    expect(not({ kind: "has-id", found: 77 })).toEqual({
      message:
        'Created script "my-script" (4242), and ../bunny.jsonc now names script 77.',
      hint: "Two scripts may exist. Keep the id you want in ../bunny.jsonc; `bunny scripts delete` removes the other script; look for its pull zone too.",
    });
  });

  test("a creation answered in a form that cannot be read: deploy's own words, which say the script may exist and where its id goes", () => {
    expect(
      worded("DeployCreationUnread", {
        name: "my-script",
        path: "../../bunny.jsonc",
      }),
    ).toEqual({
      message:
        'bunny.net answered the creation of "my-script" with success, in a form this version of the CLI cannot read: the script may exist.',
      hint: "Run `bunny scripts list`: if a new script of that name is there, set scripts.id in ../../bunny.jsonc to its id.",
    });
  });
});

describe("the kinds a configuration may name are the kinds the family creates", () => {
  test("the schema's list and the model's are the same list", () => {
    const schema = JSON.parse(jsonSchemaText());
    expect(schema.properties.scripts.properties.type.enum).toEqual([
      ...CREATABLE_KINDS,
    ]);
  });
});

describe("a script's name in what deploy prints", () => {
  // Quotes that would close the sentence's own, and more characters than are printed. The configuration's name and the API's answered name are different texts, so each sentence shows which it takes.
  const CONFIGURED_NAME = `cfg "q" ${"c".repeat(70)}`;
  const ANSWERED_NAME = `api "q" ${"a".repeat(70)}`;
  const configuredAs = `"cfg \\"q\\" ${"c".repeat(52)}…"`;
  const answeredAs = `"api \\"q\\" ${"a".repeat(52)}…"`;
  const world = (create: World["create"]): World => ({
    configuration: NAMED.replace(
      "my-script",
      CONFIGURED_NAME.replace(/"/g, '\\"'),
    ),
    create,
  });
  const answering =
    (then?: (staged: Staged) => void): NonNullable<World["create"]> =>
    (real, staged) =>
    (script) =>
      Effect.map(real(script), (created) => {
        then?.(staged);
        return { ...created, name: ANSWERED_NAME };
      });

  test("control: the two names print differently, each quoted, escaped and cut", () => {
    expect(configuredAs).not.toBe(answeredAs);
    expect(configuredAs.length).toBe(answeredAs.length);
  });

  test("the step and the line of what was created: the step has the configured name, the line the answered one", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(world(answering()), { force: true });
        const id = Either.getOrThrow(ran.outcome).id;
        expect(ran.steps[0]).toEqual({
          event: "started",
          label: `Creating script ${configuredAs}...`,
        });
        expect(ran.stderr[0]).toBe(
          `success: Created script ${answeredAs} (${id}).`,
        );
        // The document holds the name as the API gave it, whole: a document is not a sentence.
        expect(Either.getOrThrow(ran.outcome).created?.name).toBe(
          ANSWERED_NAME,
        );
      }),
    ));

  test("the id was not written: the warning and the failure both carry the answered name, through the printer", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          world(
            answering((staged) =>
              staged.configurations.delete(join(staged.project, "bunny.jsonc")),
            ),
          ),
          { force: true },
        );
        const failure = failed(ran.outcome);
        expect(failure).toMatchObject({
          _tag: "ScriptCreatedNotRecorded",
          name: ANSWERED_NAME,
        });
        const id = Object(failure).id;
        expect(ran.stderr[1]).toBe(
          `warn: The id of script ${answeredAs} (${id}) was not written to bunny.jsonc.`,
        );
        const entry: unknown = deployErrors.ScriptCreatedNotRecorded;
        const worded = typeof entry === "function" ? entry(failure) : undefined;
        expect(worded?.message).toBe(
          `Created script ${answeredAs} (${id}), but could not write its id to bunny.jsonc: the file is no longer there.`,
        );
      }),
    ));

  test("a creation whose outcome is not known: the warning carries the configured name, through the printer", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          world(
            () => () =>
              Effect.fail(new ApiUnreachable({ operation: "create" })),
          ),
          { force: true },
        );
        expect(ran.stderr[0]).toBe(
          `warn: Script ${configuredAs} may have been created: the bunny.net API could not be reached (no answer). Run \`bunny scripts list\`: if a new script of that name is there, set scripts.id in bunny.jsonc to its id before deploying again.`,
        );
      }),
    ));

  test("a creation answered in a form that cannot be read: the failure carries the name through the printer", () => {
    const entry: unknown = deployErrors.DeployCreationUnread;
    const worded =
      typeof entry === "function"
        ? entry({ name: CONFIGURED_NAME, path: "bunny.jsonc" })
        : undefined;
    expect(worded?.message).toBe(
      `bunny.net answered the creation of ${configuredAs} with success, in a form this version of the CLI cannot read: the script may exist.`,
    );
  });

  test("a script created and not recorded, each reason: the name goes through the printer in all four", () => {
    const entry: unknown = deployErrors.ScriptCreatedNotRecorded;
    for (const reason of [
      { kind: "unavailable", code: "EIO" },
      { kind: "gone" },
      { kind: "changed" },
      { kind: "has-id", found: 7 },
    ]) {
      const worded =
        typeof entry === "function"
          ? entry({ id: 9, name: ANSWERED_NAME, path: "bunny.jsonc", reason })
          : undefined;
      expect(
        worded?.message.startsWith(`Created script ${answeredAs} (9)`),
      ).toBe(true);
    }
  });
});

describe("a script to create: the publish fails after the creation", () => {
  test("the script exists, its id is in the file and its code was uploaded: the failure is the publish's own, and the next deploy creates nothing", () =>
    scoped(
      Effect.gen(function* () {
        const first = yield* run(
          { configuration: NAMED, publishRefused: true },
          { force: true },
        );
        expect(failed(first.outcome)).toMatchObject({
          _tag: "ApiRejected",
          operation: "publish",
        });
        expect(first.uploads.length).toBe(1);
        const id = first.uploads[0]?.script ?? 0;
        expect(first.configuration()).toBe(recordedIn(id));
        const again = yield* run({}, {}, first.staged);
        expect(again.creations).toEqual([]);
        expect(again.published).toEqual([id]);
      }),
    ));
});
