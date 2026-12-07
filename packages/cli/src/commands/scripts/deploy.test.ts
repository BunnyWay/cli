import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  Progress,
  ProjectConfig,
  ProjectDirectory,
  type ProjectDirectoryService,
} from "@bunny.net/effect-kit";
import {
  type MemoryConfigFile,
  MemoryFiles,
  memoryProjectConfig,
  memoryProjectDirectory,
  recordingProgress,
  runEffect,
} from "@bunny.net/effect-kit/testing";
import {
  ReleaseRepository,
  ScriptCode,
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
import { Effect, Either, Layer, Option, Redacted, type Scope } from "effect";
import { ApiCredential } from "@/core/effect/credential.ts";
import { Output } from "@/core/effect/output.ts";
import { capturedOutput } from "@/core/effect/testing/captured-output.ts";
import { temporaryDirectory } from "@/core/effect/testing/temporary-directory.ts";
import { type DeployArgs, deployErrors, runDeploy } from "./deploy.ts";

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
  readonly loggedIn?: boolean;
  /** A file typed as the argument, relative to the project: handed over whole, since a typed file is resolved against the process's own directory. */
  readonly typed?: string;
}

const run = (
  world: World,
  args: DeployArgs & { output?: "json" | "text"; verbose?: boolean } = {},
) =>
  Effect.gen(function* () {
    const project = yield* temporaryDirectory("deploy");
    const from = world.cwd === undefined ? project : join(project, world.cwd);
    mkdirSync(join(project, "dist"), { recursive: true });
    mkdirSync(from, { recursive: true });
    writeFileSync(join(project, "dist", "index.js"), CODE);
    world.plant?.(project);

    const configurations = new Map<string, MemoryConfigFile>();
    if (world.configuration !== undefined) {
      configurations.set(join(project, "bunny.jsonc"), {
        text: world.configuration,
      });
    }
    const store = memoryStore(seededAccount(), seededPullZones());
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
      write: never,
      remove: never,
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
        world.linkMustNotBeRead ? untouchable : memoryProjectDirectory(files),
      ),
      Layer.succeed(ScriptRepository, memoryScriptRepository(store)),
      Layer.succeed(PullZoneHostnames, memoryPullZones(store).hostnames),
      Layer.succeed(ScriptCode, {
        upload: (script, text) =>
          Effect.zipLeft(
            code.upload(script, text),
            Effect.sync(() => void uploads.push({ script, code: text })),
          ),
      }),
      Layer.succeed(ReleaseRepository, {
        ...releases,
        publishLatest: (script) =>
          Effect.zipLeft(
            releases.publishLatest(script),
            Effect.sync(() => void published.push(script)),
          ),
      }),
      Layer.succeed(Progress, recordingProgress().progress),
      Layer.succeed(Output, captured.output),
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
    return { outcome, uploads, published, stderr: captured.stderr() };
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

  test("the link is never looked at, whatever it holds", () =>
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

  test("no scripts.id and no id: the link, which names a script, is not used", () =>
    scoped(
      Effect.gen(function* () {
        const { outcome, uploads } = yield* run({
          configuration: `{ ${VERSION}, "scripts": { "main": "dist/index.js" } }`,
          link: JSON.stringify({ id: IDS.alpha }),
        });
        expect(failed(outcome)).toMatchObject({
          _tag: "ScriptsIdMissing",
          path: "bunny.jsonc",
        });
        expect(uploads).toEqual([]);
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

  test("nothing to deploy, and a configuration that names no script or no file", () => {
    expect(worded("DeployFileNotGiven", {})).toEqual({
      message: "No file to deploy.",
      hint: "Pass the built file, or name it as scripts.main in bunny.jsonc.",
    });
    expect(worded("ScriptsIdMissing", { path: "../bunny.jsonc" })).toEqual({
      message: "../bunny.jsonc names no script.",
      hint: "Set scripts.id in it, or pass --id. The linked script is not used beside a scripts section.",
    });
    expect(worded("ScriptsMainMissing", { path: "bunny.jsonc" })).toEqual({
      message: "bunny.jsonc names no file to deploy.",
      hint: "Set scripts.main in it, or pass the built file.",
    });
  });
});
