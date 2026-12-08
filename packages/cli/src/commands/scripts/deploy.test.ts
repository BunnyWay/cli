import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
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
  describeCause,
  NotLoggedIn,
  ProfileNotFound,
  withApiFailures,
} from "@bunny.net/effect-kit/api";
import {
  fixedAccount,
  type MemoryConfigFile,
  MemoryFiles,
  memoryProjectConfig,
  memoryProjectDirectory,
  type RecordingProgress,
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
import {
  PullZoneCreatedUnread,
  PullZoneHostnames,
  PullZoneId,
  PullZones,
  type PullZonesService,
  PullZoneUnread,
  pullZoneNameFrom,
  RuleReadOnly,
  RuleUnreadable,
} from "@bunny.net/scripting/pullzone";
import {
  AssetLinkRefused,
  AssetNameRefused,
  AssetNotAFile,
  AssetsTooMany,
  AssetsUnreadable,
  assetPathFrom,
  LocalAssets,
  type LocalAssetsService,
  localAssetsLayer,
  regionCodeFrom,
  StorageAnswerUnread,
  StorageEndpointRefused,
  StorageRefused,
  StorageRegionUnsupported,
  StorageUnreachable,
  StorageZones,
  type StorageZonesService,
  StorageZoneUnread,
  StoredAssets,
  type StoredAssetsService,
  StoredListingTooLarge,
  StoredNameRefused,
  shownName,
  ZoneMarkedForAnother,
  ZoneMarker,
  type ZoneMarkerService,
  ZoneMarkerUnreadable,
  ZonePasswordRefused,
  zoneNameFrom,
} from "@bunny.net/scripting/storage";
import {
  accountOverFake,
  type FakeStorageState,
  type FakeStoredFile,
  IDS,
  MARKED_PULL_ZONE,
  MARKED_STORAGE_ZONE,
  MemoryAssetTree,
  type MemoryPullZonesPort,
  type MemoryStorageZones,
  type MemoryStoredAssets,
  memoryLocalAssets,
  memoryPullZones,
  memoryPullZonesPort,
  memoryReleaseRepository,
  memoryScriptCode,
  memoryScriptRepository,
  memoryStorageZones,
  memoryStore,
  memoryStoredAssets,
  pullZonesOverFake,
  seededAccount,
  seededPullZones,
  seededZoneSettings,
  sha256Of,
  storageZonesOverFake,
} from "@bunny.net/scripting/testing";
import {
  Cause,
  Chunk,
  type Context,
  Data,
  Deferred,
  Effect,
  Either,
  Exit,
  Fiber,
  Layer,
  Option,
  Redacted,
  type Scope,
  TestClock,
  TestContext,
} from "effect";
import { Account } from "@/core/effect/account.ts";
import { ApiCredential } from "@/core/effect/credential.ts";
import { Declined } from "@/core/effect/define-effect-command.ts";
import { liveProjectConfig } from "@/core/effect/host/project-config.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { capturedOutput } from "@/core/effect/testing/captured-output.ts";
import { inOneOrder } from "@/core/effect/testing/in-one-order.ts";
import {
  type ScriptedAnswer,
  scriptedPrompt,
} from "@/core/effect/testing/scripted-prompt.ts";
import { temporaryDirectory } from "@/core/effect/testing/temporary-directory.ts";
import { ConfigNamesNoScript, configFlagErrors } from "./config-flag.ts";
import {
  creationMayHaveHappened,
  type DeployArgs,
  deployErrors,
  deployExitCode,
  runDeploy,
} from "./deploy.ts";
import { failurePresentation } from "./family.ts";
import {
  printablePath,
  ScriptsConfigInvalid,
  scriptsConfigErrors,
} from "./project-config.ts";
import { ConfiguredScriptNotFound } from "./project-script.ts";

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
  /** The file the run was given (`--config`), relative to the project, and its text when it is there. */
  readonly bound?: { readonly path: string; readonly text?: string };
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
  /** The configuration is whatever `plant` put on the disk, read and written by the live `ProjectConfig`: for what only a file system has, such as a `bunny.jsonc` that is a symbolic link. */
  readonly configurationOnDisk?: boolean;
  /** The system's code for refusing a write to the configuration. */
  readonly unwritable?: string;
  /** The configuration takes this many writes, then refuses every other with the code. */
  readonly writesTaken?: { readonly writes: number; readonly code: string };
  /** Every success and warning line, as it is printed: for a run that is cut before it can answer. */
  readonly printed?: string[];
  /** The publish is refused by the API, or the API cannot be reached for it. */
  readonly publishRefused?: boolean | "unreachable";
  /** The upload is refused by the API, or the API cannot be reached for it. */
  readonly uploadRefused?: boolean | "unreachable";
  /** What the repository's `create` does in place of creating; it is handed the real one. */
  readonly create?: (real: Create, state: Staged) => Create;
  /** The account's storage, before the run: none, unless a test seeds some. */
  readonly storage?: FakeStorageState;
  /** Faults, holds and state for the in-memory ports of the assets, set before the run. */
  readonly arrange?: (ports: Ports) => void;
  /** Who is there: both ends are a terminal, stdout alone (a person reads, and no question can be answered), or nobody. Nobody, unless a test says so. Each of the three questions a command may ask of the terminal is answered on its own, and the two about a format answer no under JSON. */
  readonly terminal?: "both" | "stdout" | "none";
  /** The answers of whoever is there, in order. */
  readonly answers?: ReadonlyArray<ScriptedAnswer>;
  /** What the API answers as the account's id. */
  readonly accountId?: string | null;
  /** The environment the command reads `BUNNYNET_STORAGE_URL` in: an empty one, unless a test hands one in. */
  readonly environment?: Readonly<Record<string, string | undefined>>;
  /** The API's address for this run, when the profile gives one. */
  readonly apiUrl?: string;
  /** The profile named does not exist. */
  readonly profileMissing?: string;
  /** Run once a pull zone was added, before it is read back: to change what the account then holds. */
  readonly afterPullZoneAdd?: (ports: Ports) => void;
  /** Awaited once a pull zone was added, before it is read back: to hold the run there. */
  readonly heldAfterPullZoneAdd?: Effect.Effect<void>;
  /** Awaited by each write to a pull zone that exists (its origin, a rule) once it has begun and before it does anything: to hold a write open. */
  readonly heldPullZoneWrite?: (label: string) => Effect.Effect<void>;
  /** Makes a success or a warning line a defect in place of printing it, when it answers true: a terminal that is gone. */
  readonly lineDies?: (channel: "success" | "warn", text: string) => boolean;
  /** The files of the project in place of the disk's: a tree in memory, for what the test machine's disk cannot hold or do, such as two names that differ only by case. It is handed the project's directory and plants the deployed file too. */
  readonly localAssets?: (project: string) => LocalAssetsService;
  /** The recording of the run's steps, when a test reads it while the run is under way or after an interrupt. A new one when left out. */
  readonly recording?: RecordingProgress;
  /** Ports to run on in place of the in-memory ones: the real adapters over a fake API, for what only an adapter can show. */
  readonly adapters?: {
    readonly storageZones?: StorageZonesService;
    readonly zones?: PullZonesService;
    readonly account?: Context.Tag.Service<typeof Account>;
  };
}

/** The in-memory ports of a deploy's assets, over the stores the run's other ports share. */
interface Ports {
  readonly storageZones: MemoryStorageZones;
  readonly stored: MemoryStoredAssets;
  readonly zones: MemoryPullZonesPort;
  readonly storage: FakeStorageState;
  readonly store: ReturnType<typeof memoryStore>;
  /** What was done so far, in order: see `timeline` of a run. */
  readonly timeline: ReadonlyArray<string>;
  /** Each write to a pull zone that exists, as two lines, in order: `began <label>` when it was asked for, `ended <label>` once it was answered. */
  readonly zoneWrites: ReadonlyArray<string>;
  /** The configuration's text as it is at that moment. */
  readonly configuration: () => string | undefined;
  /** Writes the configuration behind the command's back, as an editor would. */
  readonly setConfiguration: (text: string) => void;
}

/** The person answered no: the run's own result for it, as a failure here, so that every other test reads a result that is a deploy's. */
class Cancelled extends Data.TaggedError("Cancelled") {}

type Create = Context.Tag.Service<typeof ScriptRepository>["create"];

/** What a run leaves, for a second run in the same project. */
interface Staged {
  readonly project: string;
  readonly configurations: Map<string, MemoryConfigFile>;
  readonly store: ReturnType<typeof memoryStore>;
  /** The account's storage zones and what each holds. */
  readonly storage: FakeStorageState;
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
        ...(world.writesTaken === undefined
          ? {}
          : { unwritableAfter: world.writesTaken }),
      });
    }
    const store =
      after?.store ??
      memoryStore(seededAccount(), seededPullZones(), seededZoneSettings());
    const storage: FakeStorageState = after?.storage ??
      world.storage ?? { zones: new Map(), unsupportedRegions: new Set() };
    const staged: Staged = {
      project,
      configurations,
      store,
      storage,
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
    const recording = world.recording ?? recordingProgress();
    // Every line with how many steps were running when it was printed.
    const printedUnder: Array<readonly [string, number]> = [];
    const uploads: Array<{ script: number; code: string }> = [];
    const published: number[] = [];
    const code = memoryScriptCode(store);
    const releases = memoryReleaseRepository(store);
    const captured = capturedOutput();
    // Everything the run does that leaves a trace, in order: one word for the port, one for the operation, and what it was about.
    const timeline: string[] = [];
    const noted =
      (label: string) =>
      <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
        Effect.zipRight(
          Effect.sync(() => void timeline.push(label)),
          effect,
        );
    const zoneWrites: string[] = [];
    /** A write to a pull zone that exists: noted when it begins and when it ends, and held in between when the test holds it. */
    const written =
      (label: string) =>
      <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
        Effect.zipRight(
          Effect.sync(() => void zoneWrites.push(`began ${label}`)),
          Effect.zipRight(
            Effect.suspend(
              () => world.heldPullZoneWrite?.(label) ?? Effect.void,
            ),
            effect,
          ),
        ).pipe(
          Effect.ensuring(
            Effect.sync(() => void zoneWrites.push(`ended ${label}`)),
          ),
        );
    const ports: Ports = {
      storageZones: memoryStorageZones(storage),
      stored: memoryStoredAssets(storage),
      zones: memoryPullZonesPort(store, storage),
      storage,
      store,
      timeline,
      zoneWrites,
      configuration: () =>
        configurations.get(join(project, "bunny.jsonc"))?.text,
      setConfiguration: (text) => {
        const path = join(project, "bunny.jsonc");
        configurations.set(path, { text });
      },
    };
    world.arrange?.(ports);
    const storageZonesPort =
      world.adapters?.storageZones ?? ports.storageZones.zones;
    const zonesPort = world.adapters?.zones ?? ports.zones.zones;
    const storageZonesNoted: StorageZonesService = {
      byName: (name) =>
        noted(`storage-zone find ${name}`)(storageZonesPort.byName(name)),
      byId: (id) => noted(`storage-zone read ${id}`)(storageZonesPort.byId(id)),
      add: (name, region) =>
        noted(`storage-zone add ${name}`)(storageZonesPort.add(name, region)),
    };
    const storedNoted: StoredAssetsService = {
      list: (access, owns) =>
        noted("storage list")(ports.stored.assets.list(access, owns)),
      upload: (access, asset, bytes) =>
        noted(`storage upload ${asset.path}`)(
          ports.stored.assets.upload(access, asset, bytes),
        ),
      remove: (access, path) =>
        noted(`storage remove ${path}`)(
          ports.stored.assets.remove(access, path),
        ),
    };
    const markerNoted: ZoneMarkerService = {
      read: (access) => noted("marker read")(ports.stored.marker.read(access)),
      write: (access, bytes) =>
        noted("marker write")(ports.stored.marker.write(access, bytes)),
    };
    const zonesNoted: PullZonesService = {
      byId: (id, script) =>
        noted(`pull-zone read ${id}`)(zonesPort.byId(id, script)),
      byName: (name, script) =>
        noted(`pull-zone find ${name}`)(zonesPort.byName(name, script)),
      add: (zone) =>
        noted(`pull-zone add ${zone.name}`)(
          zonesPort
            .add(zone)
            .pipe(
              Effect.zipLeft(
                Effect.sync(() => world.afterPullZoneAdd?.(ports)),
              ),
              Effect.zipLeft(world.heldAfterPullZoneAdd ?? Effect.void),
            ),
        ),
      serveFrom: (id, storageZoneId) =>
        noted(`pull-zone origin ${id}`)(
          written(`origin ${id}`)(zonesPort.serveFrom(id, storageZoneId)),
        ),
      putRule: (id, step) =>
        noted(`pull-zone rule ${id} ${step.kind} ${step.action}`)(
          written(`rule ${id} ${step.kind}`)(zonesPort.putRule(id, step)),
        ),
    };
    const boundTo =
      world.bound === undefined ? undefined : join(project, world.bound.path);
    if (
      boundTo !== undefined &&
      world.bound?.text !== undefined &&
      after === undefined
    ) {
      configurations.set(boundTo, { text: world.bound.text });
    }
    const projectConfig =
      world.configurationOnDisk === true
        ? liveProjectConfig({ cwd: () => from }, boundTo)
        : memoryProjectConfig(configurations, {
            cwd: from,
            ...(boundTo === undefined ? {} : { config: boundTo }),
          });
    let accountAsked = 0;
    const terminal = world.terminal ?? "none";
    const prompt = scriptedPrompt(world.answers ?? []);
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
    const printing =
      (channel: "success" | "warn") =>
      (text: string): Effect.Effect<void> =>
        world.lineDies?.(channel, text) === true
          ? Effect.dieMessage(`the ${channel} line died: ${text}`)
          : Effect.zipRight(
              Effect.sync(() => {
                world.printed?.push(text);
                printedUnder.push([text, recording.running()]);
              }),
              captured.output[channel](text),
            );
    // Every line, with how many step events had been recorded when it was printed: what puts lines and steps in one order.
    const linesAmongSteps: Array<readonly [string, number]> = [];
    const placed =
      (channel: keyof Context.Tag.Service<typeof Output>) =>
      (print: (text: string) => Effect.Effect<void>) =>
      (text = ""): Effect.Effect<void> =>
        Effect.zipRight(
          Effect.sync(
            () =>
              void linesAmongSteps.push([
                `${channel}: ${text}`,
                recording.events().length,
              ]),
          ),
          print(text),
        );
    const output: Context.Tag.Service<typeof Output> = {
      log: placed("log")(captured.output.log),
      info: placed("info")(captured.output.info),
      success: placed("success")(printing("success")),
      warn: placed("warn")(printing("warn")),
      error: placed("error")(captured.output.error),
      dim: placed("dim")(captured.output.dim),
      accent: placed("accent")(captured.output.accent),
      debug: placed("debug")(captured.output.debug),
    };
    const layer = Layer.mergeAll(
      Layer.succeed(ProjectConfig, {
        ...projectConfig,
        rewrite: (file, change) =>
          noted("file write")(projectConfig.rewrite(file, change)),
      }),
      Layer.succeed(StorageZones, storageZonesNoted),
      Layer.succeed(StoredAssets, storedNoted),
      Layer.succeed(ZoneMarker, markerNoted),
      Layer.succeed(PullZones, zonesNoted),
      world.localAssets === undefined
        ? localAssetsLayer
        : Layer.succeed(LocalAssets, world.localAssets(project)),
      Layer.succeed(Account, {
        id: Effect.suspend(() => {
          accountAsked += 1;
          return (
            world.adapters?.account ??
            fixedAccount(
              world.accountId === undefined ? "account-1" : world.accountId,
            )
          ).id;
        }),
      }),
      Layer.succeed(Prompt, prompt.prompt),
      Layer.succeed(Interactivity, {
        canPrompt: (format) =>
          Effect.succeed(terminal === "both" && format !== "json"),
        stdoutIsTerminal: (format) =>
          Effect.succeed(terminal !== "none" && format !== "json"),
        stdinIsTerminal: () => Effect.succeed(terminal === "both"),
      }),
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
          world.uploadRefused === "unreachable"
            ? Effect.fail(new ApiUnreachable({ operation: "upload" }))
            : world.uploadRefused
              ? Effect.fail(
                  new ApiRejected({
                    operation: "upload",
                    status: 500,
                    message: "refused",
                  }),
                )
              : Effect.zipLeft(
                  noted("code upload")(code.upload(script, text)),
                  Effect.sync(() => void uploads.push({ script, code: text })),
                ),
      }),
      Layer.succeed(ReleaseRepository, {
        ...releases,
        publishLatest: (script) =>
          world.publishRefused === "unreachable"
            ? Effect.fail(new ApiUnreachable({ operation: "publish" }))
            : world.publishRefused
              ? Effect.fail(
                  new ApiRejected({
                    operation: "publish",
                    status: 400,
                    message: "Nothing to publish",
                  }),
                )
              : Effect.zipLeft(
                  noted("publish")(releases.publishLatest(script)),
                  Effect.sync(() => void published.push(script)),
                ),
      }),
      Layer.succeed(Progress, recording.progress),
      Layer.succeed(Output, output),
      Layer.succeed(ApiCredential, {
        account:
          world.profileMissing === undefined
            ? Effect.succeed({
                credential:
                  world.loggedIn === false
                    ? Option.none()
                    : Option.some(Redacted.make("a-test-key")),
                apiUrl: Option.fromNullable(world.apiUrl),
                profile: "default",
              })
            : Effect.fail(
                new ProfileNotFound({ profile: world.profileMissing }),
              ),
      }),
    );
    const outcome = yield* Effect.either(
      Effect.flatMap(
        runDeploy(
          {
            output: "json",
            verbose: false,
            ...(world.typed === undefined
              ? {}
              : { file: join(project, world.typed) }),
            ...args,
          },
          () => world.environment ?? {},
        ),
        (result) =>
          result === Declined
            ? Effect.fail(new Cancelled())
            : Effect.succeed(result),
      ),
    ).pipe(Effect.provide(layer));
    // No deploy without assets asks who the account is: read in the file the run was given, when it was given one.
    const configured =
      world.bound === undefined
        ? ports.configuration()
        : configurations.get(join(project, world.bound.path))?.text;
    if (!(configured ?? "").includes('"assets"')) {
      expect(accountAsked).toBe(0);
    }
    return {
      outcome,
      ports,
      timeline,
      /** How many times the account's id was asked of the API. */
      accountAsked: () => accountAsked,
      /** Every question that was asked. */
      asked: prompt.asked,
      uploads,
      published,
      stderr: captured.stderr(),
      stdout: captured.stdout(),
      staged,
      creations,
      printedUnder,
      steps: recording.events(),
      /** The steps' events and the lines printed, in one order: `started <label>`, `ended <label>`, `info: <text>` and the like. */
      sequence: inOneOrder(recording.events(), linesAmongSteps),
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
    expect(worded("DeployFileNotGiven", { config: Option.none() })).toEqual({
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
/** `NAMED` once the id of a script created with a pull zone and that zone are recorded in it. The in-memory account gives the zone the id after the script's, and the script's name with `-zone`. */
const recordedWithZone = (id: number, extra = "") =>
  `{\n  ${VERSION},\n  "scripts": {\n    "id": ${id},\n    "name": "my-script",${extra}\n    "main": "dist/index.js",\n    "pullZones": [{ "id": ${id + 1}, "name": "my-script-zone" }]\n  }\n}\n`;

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
        expect(ran.configuration()).toBe(recordedWithZone(result.id));
        expect(ran.uploads).toEqual([{ script: result.id, code: CODE }]);
        expect(ran.published).toEqual([result.id]);
        expect(ran.stderr).toEqual([
          `success: Created script "my-script" (${result.id}).`,
          "success: Wrote scripts.id to bunny.jsonc. Commit it: without it, deploy --force creates another script.",
          `success: Wrote pull zone ${result.id + 1} to scripts.pullZones in bunny.jsonc.`,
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
        expect(ran.configuration()).toBe(recordedWithZone(result.id, extra));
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
        expect(ran.configuration()).toBe(recordedWithZone(result.id));
        expect(ran.stderr.slice(0, 4)).toEqual([
          "info: Using ../../bunny.jsonc",
          `success: Created script "my-script" (${result.id}).`,
          "success: Wrote scripts.id to ../../bunny.jsonc. Commit it: without it, deploy --force creates another script.",
          `success: Wrote pull zone ${result.id + 1} to scripts.pullZones in ../../bunny.jsonc.`,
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
          expect(again.configuration()).toBe(recordedWithZone(created));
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
        // The linked zone is recorded whether or not the code is published.
        expect(ran.configuration()).toBe(recordedWithZone(result.id));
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

describe("a script to create, in a project whose bunny.jsonc is a symbolic link: the live ProjectConfig, on a disk", () => {
  test("with --force the id and the linked zone are written to the file the link leads to, and the link stays a link", () =>
    scoped(
      Effect.gen(function* () {
        let real = "";
        let link = "";
        const ran = yield* run(
          {
            configurationOnDisk: true,
            plant: (project) => {
              real = join(project, "conf", "real.jsonc");
              link = join(project, "bunny.jsonc");
              mkdirSync(join(project, "conf"));
              writeFileSync(real, NAMED);
              symlinkSync(real, link);
            },
          },
          { force: true },
        );
        const result = Either.getOrThrow(ran.outcome);
        expect(ran.creations).toHaveLength(1);
        expect(readFileSync(real, "utf8")).toBe(recordedWithZone(result.id));
        expect(lstatSync(link).isSymbolicLink()).toBe(true);
        expect(ran.uploads).toEqual([{ script: result.id, code: CODE }]);
        expect(ran.stderr.slice(0, 3)).toEqual([
          `success: Created script "my-script" (${result.id}).`,
          "success: Wrote scripts.id to bunny.jsonc. Commit it: without it, deploy --force creates another script.",
          `success: Wrote pull zone ${result.id + 1} to scripts.pullZones in bunny.jsonc.`,
        ]);
      }),
    ));

  test("a bunny.jsonc that is a link to nothing: the deploy fails on the file, creates no script, and nothing is made where the link leads", () =>
    scoped(
      Effect.gen(function* () {
        let target = "";
        const ran = yield* run(
          {
            configurationOnDisk: true,
            plant: (project) => {
              target = join(project, "conf", "absent.jsonc");
              mkdirSync(join(project, "conf"));
              symlinkSync(target, join(project, "bunny.jsonc"));
            },
          },
          { force: true },
        );
        expect(failed(ran.outcome)).toMatchObject({
          _tag: "ProjectFileUnavailable",
          operation: "read",
          code: "ENOENT",
        });
        expect(ran.creations).toEqual([]);
        expect(ran.uploads).toEqual([]);
        expect(lstatSync(target, { throwIfNoEntry: false })).toBeUndefined();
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
        // The zone linked to the script was to follow the id, and was not attempted: the hint gives both to add by hand.
        expect(present(failure).hint).toContain(
          `Add "id": ${id} and "pullZones": [{ "id": ${Number(id) + 1} }] to the scripts section of ../bunny.jsonc, then deploy again.`,
        );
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

  test("nothing of the API's answer reaches the file but the script's id and its zone's id and name, through the real edits", () =>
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
        expect(ran.configuration()).toBe(recordedWithZone(result.id));
        expect(ran.configuration()).not.toContain(CANARY);
      }),
    ));

  test("a file that takes the id and not the zone (a comment after the section's last key): the script is created all the same, its id written, the zone said in a warning with its id, and the code deployed", () =>
    scoped(
      Effect.gen(function* () {
        const commented = (text: string) =>
          text.replace(
            '"main": "dist/index.js"',
            '"main": "dist/index.js" // the built file',
          );
        // Logged out, and without the flag: neither run is refused for the zone.
        const out = yield* run(
          { configuration: commented(NAMED), loggedIn: false },
          { force: true },
        );
        expect(failed(out.outcome)).toMatchObject({ _tag: "NotLoggedIn" });
        const unforced = yield* run({ configuration: commented(NAMED) });
        expect(failed(unforced.outcome)).toMatchObject({
          _tag: "ScriptCreationNeedsForce",
        });

        const ran = yield* run(
          { configuration: commented(NAMED) },
          { force: true },
        );
        const result = Either.getOrThrow(ran.outcome);
        expect(ran.creations.length).toBe(1);
        expect(ran.configuration()).toBe(commented(recordedIn(result.id)));
        expect(ran.configuration()).not.toContain("pullZones");
        expect(ran.stderr).toEqual([
          `success: Created script "my-script" (${result.id}).`,
          "success: Wrote scripts.id to bunny.jsonc. Commit it: without it, deploy --force creates another script.",
          `warn: Pull zone ${result.id + 1} ("my-script-zone") was created, and its id was not written to bunny.jsonc (a comment is where it would go). List it in scripts.pullZones as { "id": ${result.id + 1} }, in place of any entry that has its name and no id.`,
          "success: Code uploaded.",
          "success: Deployment published.",
        ]);
        // One write of the file: the zone's was never tried.
        expect(ran.timeline).toEqual(["file write", "code upload", "publish"]);
        expect(ran.uploads).toEqual([{ script: result.id, code: CODE }]);
        expect(deployExitCode(result)).toBe(0);
        // Deployed again: nothing is created, and nothing is written.
        const again = yield* run({}, {}, ran.staged);
        expect(again.creations).toEqual([]);
        expect(again.configuration()).toBe(commented(recordedIn(result.id)));
      }),
    ));

  test("the zone's write is refused after the id's was made: a warning with the zone's id and the system's code, and the deploy goes on", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          { configuration: NAMED, writesTaken: { writes: 1, code: "EIO" } },
          { force: true },
        );
        const result = Either.getOrThrow(ran.outcome);
        expect(ran.configuration()).toBe(recordedIn(result.id));
        expect(ran.stderr).toContain(
          `warn: Pull zone ${result.id + 1} ("my-script-zone") was created, and its id was not written to bunny.jsonc (EIO). List it in scripts.pullZones as { "id": ${result.id + 1} }, in place of any entry that has its name and no id.`,
        );
        expect(ran.timeline).toEqual([
          "file write",
          "file write",
          "code upload",
          "publish",
        ]);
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
        expect(written).toBe(recordedWithZone(id));
        expect(first.stderr.slice(0, 3)).toEqual([
          `success: Created script "my-script" (${id}).`,
          "success: Wrote scripts.id to bunny.jsonc. Commit it: without it, deploy --force creates another script.",
          `success: Wrote pull zone ${id + 1} to scripts.pullZones in bunny.jsonc.`,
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

  test("interrupted while the creation is under way: what was created, that its id was written and that its zone was are printed before the run ends, and nothing is uploaded after", () =>
    scoped(
      Effect.gen(function* () {
        const printed = yield* held((real) => real);
        expect(printed.length).toBe(3);
        expect(printed[0]).toMatch(/^Created script "my-script" \(\d+\)\.$/);
        expect(printed[1]).toBe(
          "Wrote scripts.id to bunny.jsonc. Commit it: without it, deploy --force creates another script.",
        );
        expect(printed[2]).toMatch(
          /^Wrote pull zone \d+ to scripts\.pullZones in bunny\.jsonc\.$/,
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
      linkedZone: Option.none(),
      config: Option.none(),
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
        config: Option.none(),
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
        config: Option.none(),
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
    // With the zone linked to the script, which was to follow the id: both are to be added by hand.
    const withZone = (reason: Record<string, unknown>) =>
      worded("ScriptCreatedNotRecorded", {
        id: 4242,
        name: "my-script",
        path: "../bunny.jsonc",
        reason,
        linkedZone: Option.some(4243),
        config: Option.none(),
      });
    const ADD_BOTH =
      'Add "id": 4242 and "pullZones": [{ "id": 4243 }] to the scripts section of ../bunny.jsonc, then deploy again. Without the id, deploy --force creates another script.';
    expect(withZone({ kind: "unavailable", code: "ENOSPC" }).hint).toBe(
      `Check ../bunny.jsonc first: a write that failed midway can leave it damaged. ${ADD_BOTH}`,
    );
    expect(withZone({ kind: "gone" }).hint).toBe(
      'Put ../bunny.jsonc back with "id": 4242 and "pullZones": [{ "id": 4243 }] in its scripts section, then deploy again. Without the id, deploy --force creates another script.',
    );
    expect(withZone({ kind: "changed" }).hint).toBe(ADD_BOTH);
    // A file that names a script by now is not told to add anything.
    expect(withZone({ kind: "has-id", found: 77 })).toEqual(
      not({ kind: "has-id", found: 77 }),
    );
    // A preparation that had failed and was kept: `deploy` creates only with a file found fit, so no run of it has this reason. The arm is the use case's union, said as the write that was not made.
    expect(not({ kind: "not-recordable", why: { kind: "edit" } })).toEqual({
      message:
        'Created script "my-script" (4242), but could not write its id to ../bunny.jsonc (a comment is where it would go).',
      hint: ADD,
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

  test("a script created and not recorded, each reason: the name goes through the printer in every one", () => {
    const entry: unknown = deployErrors.ScriptCreatedNotRecorded;
    for (const reason of [
      { kind: "unavailable", code: "EIO" },
      { kind: "gone" },
      { kind: "changed" },
      { kind: "has-id", found: 7 },
      { kind: "not-recordable", why: { kind: "unavailable", code: "EIO" } },
    ]) {
      const worded =
        typeof entry === "function"
          ? entry({
              id: 9,
              name: ANSWERED_NAME,
              path: "bunny.jsonc",
              reason,
              linkedZone: Option.none(),
              config: Option.none(),
            })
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
        expect(first.configuration()).toBe(recordedWithZone(id));
        const again = yield* run({}, {}, first.staged);
        expect(again.creations).toEqual([]);
        expect(again.published).toEqual([id]);
      }),
    ));
});

/**
 * `scripts deploy` with `scripts.assets`, on the in-memory ports of the
 * storage and pull-zone contexts over the stores the run's other ports
 * share, and on a real directory for the files. What is held here is what
 * a snapshot cannot hold: the order of the writes across three ports, what
 * is not yet done while a request is held, and a state that changes
 * between the question and the write.
 */

/** A small site: ten files in three directories, more than a sync sends at one time. */
const SITE: Readonly<Record<string, string>> = Object.fromEntries(
  [
    "index.html",
    "about.html",
    "404.html",
    "css/site.css",
    "css/print.css",
    "js/app.js",
    "js/vendor.js",
    "img/logo.svg",
    "img/icons/a.svg",
    "img/icons/b.svg",
  ].map((path) => [path, `<!-- ${path} -->\n`]),
);

/** Puts files under a directory of the project before the run. */
const site =
  (files: Readonly<Record<string, string>> = SITE, directory = "public") =>
  (project: string) => {
    mkdirSync(join(project, directory), { recursive: true });
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(project, directory, path)), { recursive: true });
      writeFileSync(join(project, directory, path), content);
    }
  };

/**
 * The project's files held in memory in place of the disk's: the deployed
 * file, and these under `public`. The tree keeps cases apart, which the
 * disk of the machine the tests run on may not. `remove` and `forbid` change
 * a file of `public` once the run is under way.
 */
const inMemory = (files: Readonly<Record<string, string>>) => {
  const tree = new MemoryAssetTree();
  let root = "";
  return {
    localAssets: (project: string): LocalAssetsService => {
      root = project;
      tree.plantFile(`${project}/dist/index.js`, CODE);
      tree.plantDirectory(`${project}/public`);
      for (const [path, content] of Object.entries(files)) {
        tree.plantFile(`${project}/public/${path}`, content);
      }
      return memoryLocalAssets(tree);
    },
    remove: (path: string) => tree.remove(`${root}/public/${path}`),
    forbid: (path: string) => tree.forbid(`${root}/public/${path}`),
  };
};

/** A configuration with assets. `script` is the first key of the section: an id, unless a test names a script to create. */
const withAssets = (
  given: {
    readonly script?: string;
    readonly assets?: string;
    readonly pullZones?: string;
  } = {},
) =>
  `{\n  ${VERSION},\n  "scripts": {\n    ${given.script ?? `"id": ${IDS.alpha}`},\n    "main": "dist/index.js",\n    "assets": ${given.assets ?? '{ "directory": "public" }'}${
    given.pullZones === undefined
      ? ""
      : `,\n    "pullZones": ${given.pullZones}`
  }\n  }\n}\n`;

/** The first eight characters of the digest of the test account's id: what a derived storage zone's name holds of the account. */
const ACCOUNT = createHash("sha256")
  .update("account-1")
  .digest("hex")
  .slice(0, 8);
/** The storage zone a deploy derives for the seeded script `alpha-standalone`. */
const DERIVED = `sz-${ACCOUNT}-alpha-standalone`;
/** A storage zone named by the configuration. */
const BOUND = "my-assets";
const BOUND_ASSETS = `{ "directory": "public", "binding": "${BOUND}" }`;

const storedFile = (content: string): FakeStoredFile => {
  const bytes = new TextEncoder().encode(content);
  return { bytes, checksum: sha256Of(bytes) };
};

/** An account's storage with one zone: its files, and a marker when one is given (a script's id, or the file's own text). */
const storageWith = (
  name: string,
  files: Readonly<Record<string, string>>,
  marker?: number | string,
  id = 77,
): FakeStorageState => ({
  zones: new Map([
    [
      name,
      {
        id,
        password: "the-zone-password-of-these-tests",
        region: "DE",
        deleted: false,
        files: new Map([
          ...Object.entries(files).map(
            ([path, content]) => [path, storedFile(content)] as const,
          ),
          ...(marker === undefined
            ? []
            : [
                [
                  ".bunny/assets.json",
                  storedFile(
                    typeof marker === "number"
                      ? `{"version":1,"script":${marker}}\n`
                      : marker,
                  ),
                ] as const,
              ]),
        ]),
        directories: new Set<string>(),
      },
    ],
  ]),
  unsupportedRegions: new Set(),
});

/** A pull zone of the seeded account made to serve from the storage zone of `storageWith`, with both rules for a script, exact: a zone that needs nothing. */
const settle =
  (zone: number, script: { readonly id: number; readonly name: string }) =>
  ({ store }: Ports) => {
    const id = PullZoneId.make(zone);
    const held = store.zoneSettings.get(id);
    store.zoneSettings = new Map(store.zoneSettings).set(id, {
      name: held?.name,
      originType: 2,
      storageZoneId: 77,
      rules: [wireRule("404", script, 1), wireRule("POST", script, 2)],
    });
  };

/** An edge rule as the API states one that runs a script. */
const wireRule = (
  kind: "404" | "POST",
  script: { readonly id: number; readonly name: string },
  guid: number,
) => ({
  Guid: `00000000-0000-4000-8000-${String(guid).padStart(12, "0")}`,
  ActionType: 21,
  ActionParameter1: String(script.id),
  ActionParameter2: script.name,
  Triggers: [
    {
      Type: kind === "404" ? 8 : 9,
      PatternMatches: [kind],
      PatternMatchingType: 0,
    },
  ],
  ExtraActions: [{ ActionType: 24 }],
  TriggerMatchingType: 0,
  Description: "",
  Enabled: true,
});
const ALPHA_SCRIPT = { id: IDS.alpha, name: "alpha-standalone" };
const BETA_SCRIPT = { id: IDS.beta, name: "beta-middleware" };

/** A timeline with each run of uploads and of removals as one line: their order among themselves is not the command's. */
const shape = (timeline: ReadonlyArray<string>): ReadonlyArray<string> => {
  const lines: string[] = [];
  let run: { kind: string; count: number } | undefined;
  const flush = () => {
    if (run !== undefined) lines.push(`${run.kind} x${run.count}`);
    run = undefined;
  };
  for (const line of timeline) {
    const kind = ["storage upload", "storage remove"].find((prefix) =>
      line.startsWith(`${prefix} `),
    );
    if (kind === undefined) {
      flush();
      lines.push(line);
    } else if (run?.kind === kind) {
      run.count += 1;
    } else {
      flush();
      run = { kind, count: 1 };
    }
  }
  flush();
  return lines;
};

const KIT_FAILURES = [
  ApiDrift,
  ApiGarbled,
  ApiInputRejected,
  ApiRejected,
  ApiUnreachable,
  NotLoggedIn,
  ProfileNotFound,
] as const;

/** How a failure of the command reads: its own table's entry, and the family's for a failure of the kit. */
const present = (failure: unknown) => {
  for (const kit of KIT_FAILURES) {
    if (failure instanceof kit) return failurePresentation(failure);
  }
  if (failure instanceof ScriptsConfigInvalid) {
    return scriptsConfigErrors.ScriptsConfigInvalid(failure);
  }
  if (
    typeof failure !== "object" ||
    failure === null ||
    !("_tag" in failure) ||
    typeof failure._tag !== "string" ||
    !(failure._tag in deployErrors)
  ) {
    throw new Error(`no entry of deploy's table for ${Bun.inspect(failure)}`);
  }
  const entry: unknown = Reflect.get(deployErrors, failure._tag);
  return typeof entry === "function" ? entry(failure) : entry;
};

/** The labels of the steps a run showed, in the order they started. */
const stepLabels = (
  events: ReadonlyArray<{ readonly event: string; readonly label: string }>,
): ReadonlyArray<string> =>
  events.filter((step) => step.event === "started").map((step) => step.label);

const writes = (timeline: ReadonlyArray<string>) =>
  timeline.filter((line) =>
    [
      "storage-zone add",
      "marker write",
      "storage upload",
      "storage remove",
      "pull-zone add",
      "pull-zone origin",
      "pull-zone rule",
      "file write",
      "code upload",
      "publish",
    ].some((prefix) => line.startsWith(prefix)),
  );

describe("a deploy with assets: what it does, and in which order", () => {
  test("a first deploy with --force: the storage zone before any file, the marker before any upload, no pull zone until the sync is through, the created zone's id in the file before its first rule, then the code and the publish", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          { configuration: withAssets(), plant: site() },
          { force: true },
        );
        const result = Either.getOrThrow(ran.outcome);
        const [zone] = result.pullZones ?? [];
        expect(shape(ran.timeline)).toEqual([
          `storage-zone find ${DERIVED}`,
          `storage-zone add ${DERIVED}`,
          "storage-zone read 1",
          "marker read",
          "storage list",
          "marker write",
          "storage upload x10",
          "storage list",
          "pull-zone add alpha-standalone",
          "pull-zone find alpha-standalone",
          "file write",
          `pull-zone rule ${zone?.id} 404 add`,
          `pull-zone rule ${zone?.id} POST add`,
          "code upload",
          "publish",
        ]);
        // The uploads as a set: eight are under way at one time, and which arrives first is not the command's.
        expect(
          new Set(
            ran.timeline.filter((line) => line.startsWith("storage upload ")),
          ),
        ).toEqual(
          new Set(Object.keys(SITE).map((path) => `storage upload ${path}`)),
        );
        expect<unknown>(result).toEqual({
          id: IDS.alpha,
          file: "dist/index.js",
          published: true,
          pullZones: [
            {
              id: zone?.id,
              name: "alpha-standalone",
              hostname: "https://alpha-standalone.b-cdn.test",
              created: true,
              originChanged: false,
            },
          ],
          storageZone: { id: 1, name: DERIVED, created: true },
          assets: {
            synced: true,
            uploaded: 10,
            removed: 0,
            unchanged: 0,
            notRemoved: [],
          },
        });
        expect(deployExitCode(result)).toBe(0);
        expect(ran.configuration()).toBe(
          withAssets({
            pullZones: `[{ "id": ${zone?.id}, "name": "alpha-standalone" }]`,
          }),
        );
        // What the question would have asked, then what was done: all of it on stderr. Where it is live is not said under JSON, as for a deploy without assets.
        expect(ran.stderr).toEqual([
          `info: This deploy, from bunny.jsonc:\n  creates storage zone "${DERIVED}"\n  creates pull zone "alpha-standalone" and writes its id to bunny.jsonc`,
          `success: Created storage zone "${DERIVED}".`,
          "success: Assets: 10 uploaded, 0 removed, 0 unchanged.",
          `success: Created pull zone "alpha-standalone" (${zone?.id}).`,
          `success: Wrote pull zone ${zone?.id} to scripts.pullZones in bunny.jsonc.`,
          `success: Pull zone ${zone?.id}: rule 404 added (script ${IDS.alpha}).`,
          `success: Pull zone ${zone?.id}: rule POST added (script ${IDS.alpha}).`,
          "success: Code uploaded.",
          "success: Deployment published.",
        ]);
        expect(ran.stdout).toEqual([]);
        expect(stepLabels(ran.steps)).toEqual(
          expect.arrayContaining([
            `Creating storage zone "${DERIVED}"...`,
            "Reading assets...",
            "Uploading assets...",
            'Creating pull zone "alpha-standalone"...',
            `Setting up pull zone ${zone?.id}...`,
          ]),
        );
      }),
    ));

  test("where it is live: in text, one line on stderr per zone set up, after the publish, nothing of it on stdout and the script not read again; under JSON nothing, as a deploy without assets prints nothing there", () =>
    scoped(
      Effect.gen(function* () {
        const world = {
          configuration: withAssets({
            assets: BOUND_ASSETS,
            pullZones: `[{ "id": ${IDS.alphaZone} }, { "id": ${IDS.strayZone} }]`,
          }),
          plant: site(),
        };
        const text = yield* run(world, { force: true, output: "text" });
        expect(Either.isRight(text.outcome)).toBe(true);
        expect(text.stderr.slice(-3)).toEqual([
          "success: Deployment published.",
          "info: Live at: https://alpha-zone.b-cdn.test",
          "info: Live at: https://stray-zone.b-cdn.test",
        ]);
        expect(text.stdout).toEqual([]);
        expect(text.timeline.at(-1)).toBe("publish");

        const json = yield* run(world, { force: true, output: "json" });
        expect(Either.isRight(json.outcome)).toBe(true);
        expect(json.stderr.at(-1)).toBe("success: Deployment published.");
        expect(json.stderr.join("\n")).not.toContain("Live at");
        expect(json.stdout).toEqual([]);

        // The control: a deploy without assets says nothing of it under JSON either.
        const plain = yield* run(
          { configuration: CONFIGURED },
          { output: "json" },
        );
        expect([...plain.stderr, ...plain.stdout].join("\n")).not.toContain(
          "Live at",
        );
      }),
    ));

  test("where it is live, with a hostname the API sent that is no host name: an escape sequence, a right-to-left override and three hundred characters more are printed quoted, escaped and cut short", () =>
    scoped(
      Effect.gen(function* () {
        const ESC = String.fromCodePoint(0x1b);
        const OVERRIDE = String.fromCodePoint(0x202e);
        const hostile = `evil${ESC}[2K${OVERRIDE}moc.elpmaxe${"a".repeat(300)}`;
        const world: World = {
          configuration: withAssets({
            assets: BOUND_ASSETS,
            pullZones: `[{ "id": ${IDS.alphaZone} }, { "id": ${IDS.strayZone} }]`,
          }),
          plant: site(),
          arrange: ({ store }) => {
            // The store's zones are replaced whole, as its own adapters replace them.
            store.zones = new Map(
              [...store.zones].map(([id, hostnames]) => [
                id,
                id === IDS.alphaZone
                  ? hostnames.map((hostname) =>
                      hostname.system
                        ? { ...hostname, name: hostile }
                        : hostname,
                    )
                  : hostnames,
              ]),
            );
          },
        };
        const text = yield* run(world, { force: true, output: "text" });
        expect(Either.isRight(text.outcome)).toBe(true);
        const [first, second] = text.stderr.slice(-2);
        expect(first).toBe(
          `info: Live at: "https://evil\\u001b[2K\\u{202e}moc.elpmaxe${"a".repeat(32)}…"`,
        );
        // The control: the other zone's address, a plain one, is printed as it is.
        expect(second).toBe("info: Live at: https://stray-zone.b-cdn.test");
        const printed = text.stderr.join("\n");
        expect(printed).not.toContain(ESC);
        expect(printed).not.toContain(OVERRIDE);
        expect(printed).not.toContain("a".repeat(33));
        // The document holds the hostname as the API sent it, encoded by JSON.
        const json = yield* run(world, { force: true, output: "json" });
        expect(JSON.stringify(Either.getOrThrow(json.outcome))).not.toContain(
          ESC,
        );
      }),
    ));

  test("deployed again with nothing changed: nothing is asked with nobody to ask, nothing is written but the code, and the plan it carries out is empty", () =>
    scoped(
      Effect.gen(function* () {
        const first = yield* run(
          { configuration: withAssets(), plant: site() },
          { force: true },
        );
        const before = first.configuration();
        const [zone] = Either.getOrThrow(first.outcome).pullZones ?? [];
        const again = yield* run({}, {}, first.staged);
        const result = Either.getOrThrow(again.outcome);
        expect(writes(again.timeline)).toEqual(["code upload", "publish"]);
        expect(again.asked()).toEqual([]);
        expect(again.stderr).toEqual([
          "success: Assets: 0 uploaded, 0 removed, 10 unchanged.",
          "success: Code uploaded.",
          "success: Deployment published.",
        ]);
        expect<unknown>(result.pullZones).toEqual([
          {
            id: zone?.id,
            name: "alpha-standalone",
            hostname: "https://alpha-standalone.b-cdn.test",
            created: false,
            originChanged: false,
          },
        ]);
        expect<unknown>(result.storageZone).toEqual({
          id: 1,
          name: DERIVED,
          created: false,
        });
        expect(result.assets).toEqual({
          synced: true,
          uploaded: 0,
          removed: 0,
          unchanged: 10,
          notRemoved: [],
        });
        expect(again.configuration()).toBe(before);
        // No step is shown for a sync that sends nothing, nor for a pull zone that is set up already.
        expect(stepLabels(again.steps)).not.toContain("Uploading assets...");
        expect(stepLabels(again.steps)).not.toContain(
          `Setting up pull zone ${zone?.id}...`,
        );
      }),
    ));

  test("while an upload is held open, no pull zone has been touched and no code uploaded; once it is let go, they are", () =>
    scoped(
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        let seen: Ports | undefined;
        const fiber = yield* Effect.fork(
          run(
            {
              configuration: withAssets(),
              plant: site(),
              arrange: (ports) => {
                seen = ports;
                ports.stored.hold = (request) =>
                  request.operation === "upload"
                    ? Effect.zipRight(
                        Deferred.succeed(started, undefined),
                        Deferred.await(release),
                      )
                    : Effect.void;
              },
            },
            { force: true },
          ),
        );
        yield* Deferred.await(started);
        const during = [...(seen?.timeline ?? [])];
        expect(during).toContain("marker write");
        expect(during.filter((line) => line.startsWith("pull-zone"))).toEqual(
          [],
        );
        expect(during).not.toContain("code upload");
        expect(during).not.toContain("file write");
        yield* Deferred.succeed(release, undefined);
        const ran = yield* Fiber.join(fiber);
        expect(Either.isRight(ran.outcome)).toBe(true);
        expect(ran.timeline).toContain("pull-zone add alpha-standalone");
      }),
    ));

  test("a zone marked for the script with a stale file: no marker is written, and nothing is removed before the listing that follows the uploads", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: withAssets({
              assets: BOUND_ASSETS,
              pullZones: `[{ "id": ${IDS.alphaZone} }]`,
            }),
            plant: site(),
            storage: storageWith(
              BOUND,
              { "index.html": "old\n", "stale.txt": "stale\n" },
              IDS.alpha,
            ),
            arrange: settle(IDS.alphaZone, ALPHA_SCRIPT),
          },
          {},
        );
        const result = Either.getOrThrow(ran.outcome);
        // Nothing to ask: the zone is the script's, and the files removed are beside files that stay.
        expect(ran.asked()).toEqual([]);
        expect(shape(ran.timeline)).toEqual([
          `storage-zone find ${BOUND}`,
          `pull-zone read ${IDS.alphaZone}`,
          "marker read",
          "storage list",
          "storage upload x10",
          "storage list",
          "storage remove x1",
          "code upload",
          "publish",
        ]);
        expect(result.assets).toEqual({
          synced: true,
          uploaded: 10,
          removed: 1,
          unchanged: 0,
          notRemoved: [],
        });
        expect(stepLabels(ran.steps)).toContain("Uploading assets...");
      }),
    ));

  test("a sync that only removes shows the removal as its step", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: withAssets({
              assets: BOUND_ASSETS,
              pullZones: `[{ "id": ${IDS.alphaZone} }]`,
            }),
            plant: site({ "index.html": "same\n" }),
            storage: storageWith(
              BOUND,
              { "index.html": "same\n", "stale.txt": "stale\n" },
              IDS.alpha,
            ),
            arrange: settle(IDS.alphaZone, ALPHA_SCRIPT),
          },
          {},
        );
        expect(Either.getOrThrow(ran.outcome).assets).toMatchObject({
          uploaded: 0,
          removed: 1,
          unchanged: 1,
        });
        const labels = stepLabels(ran.steps);
        expect(labels).toContain("Removing old assets...");
        expect(labels).not.toContain("Uploading assets...");
      }),
    ));
});

describe("a deploy with assets: the account's id", () => {
  test("with `binding` set the account is not asked who it is; with it left out it is asked once", () =>
    scoped(
      Effect.gen(function* () {
        const bound = yield* run(
          {
            configuration: withAssets({ assets: BOUND_ASSETS }),
            plant: site(),
          },
          { force: true },
        );
        expect(Either.getOrThrow(bound.outcome).storageZone?.name).toBe(BOUND);
        expect(bound.accountAsked()).toBe(0);
        const derived = yield* run(
          { configuration: withAssets(), plant: site() },
          { force: true },
        );
        expect(Either.getOrThrow(derived.outcome).storageZone?.name).toBe(
          DERIVED,
        );
        expect(derived.accountAsked()).toBe(1);
      }),
    ));

  test("an answer that names no account: said with the key to set, and nothing is created", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          { configuration: withAssets(), plant: site(), accountId: null },
          { force: true },
        );
        expect(present(failed(ran.outcome))).toEqual({
          message:
            "The account's id could not be read, and the storage zone's default name needs it.",
          hint: "Set scripts.assets.binding in bunny.jsonc.",
        });
        expect(writes(ran.timeline)).toEqual([]);
      }),
    ));
});

describe("a deploy with assets: the question", () => {
  const FIRST = { configuration: withAssets(), plant: site() };
  const LINES = `info: This deploy, from bunny.jsonc:\n  creates storage zone "${DERIVED}"\n  creates pull zone "alpha-standalone" and writes its id to bunny.jsonc`;

  test("at a terminal: the lines, then one question; answered yes, the deploy is carried out", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          { ...FIRST, terminal: "both", answers: [true] },
          { output: "text" },
        );
        expect(Either.isRight(ran.outcome)).toBe(true);
        expect(ran.asked()).toEqual([
          { operation: "gate", message: "Go ahead?" },
        ]);
        expect(ran.stderr[0]).toBe(LINES);
        expect(ran.timeline).toContain(`storage-zone add ${DERIVED}`);
      }),
    ));

  test("answered no: `Cancelled.` on stdout, and nothing was written anywhere", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          { ...FIRST, terminal: "both", answers: [false] },
          { output: "text" },
        );
        expect(failed(ran.outcome)).toMatchObject({ _tag: "Cancelled" });
        expect(ran.stdout).toEqual(["Cancelled."]);
        expect(ran.stderr).toEqual([LINES]);
        expect(writes(ran.timeline)).toEqual([]);
        expect(ran.configuration()).toBe(withAssets());
      }),
    ));

  test("nobody to ask and no --force: the lines on stderr, then the refusal, and nothing was written anywhere", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(FIRST, {});
        expect(present(failed(ran.outcome))).toEqual({
          message: "This deploy needs a confirmation.",
          hint: "Pass --force to go ahead.",
        });
        expect(ran.stderr).toEqual([LINES]);
        expect(ran.stdout).toEqual([]);
        expect(ran.asked()).toEqual([]);
        expect(writes(ran.timeline)).toEqual([]);
        expect(ran.configuration()).toBe(withAssets());
      }),
    ));

  test("under JSON nobody is asked, with both ends a terminal: the lines, then the refusal", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          { ...FIRST, terminal: "both", answers: [true] },
          { output: "json" },
        );
        expect(present(failed(ran.outcome))).toEqual({
          message: "This deploy needs a confirmation.",
          hint: "Pass --force to go ahead.",
        });
        expect(ran.asked()).toEqual([]);
        expect(ran.stderr).toEqual([LINES]);
        expect(writes(ran.timeline)).toEqual([]);
      }),
    ));

  test("with stdout a terminal and stdin not, nobody can answer: the question is not opened, and the deploy is refused", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          { ...FIRST, terminal: "stdout", answers: [true] },
          { output: "text" },
        );
        expect(failed(ran.outcome)).toMatchObject({
          _tag: "ConfirmationNeedsForce",
        });
        expect(ran.asked()).toEqual([]);
        expect(ran.stderr).toEqual([LINES]);
        expect(writes(ran.timeline)).toEqual([]);
      }),
    ));

  test("a pull zone to create and a sync that is asked about, in one question: the zone to create is the first line, the sync's reason the second", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: withAssets({ assets: BOUND_ASSETS }),
            plant: site(),
            storage: storageWith(BOUND, { "theirs.txt": "x\n" }),
          },
          {},
        );
        expect(ran.stderr).toEqual([
          [
            "info: This deploy, from bunny.jsonc:",
            '  creates pull zone "alpha-standalone" and writes its id to bunny.jsonc',
            `  syncs storage zone "${BOUND}", which is not marked for this script: 10 to upload, 1 to remove`,
          ].join("\n"),
        ]);
        expect(writes(ran.timeline)).toEqual([]);
      }),
    ));

  test("the question left without an answer is the same refusal", () => {
    expect(present({ _tag: "PromptUnanswered" })).toEqual({
      message: "This deploy needs a confirmation.",
      hint: "Pass --force to go ahead.",
    });
  });

  test("each thing that is asked has its line: an unmarked zone with files, a sync that removes everything, an origin replaced, a rule taken over", () =>
    scoped(
      Effect.gen(function* () {
        const unmarked = yield* run(
          {
            configuration: withAssets({
              assets: BOUND_ASSETS,
              pullZones: `[{ "id": ${IDS.alphaZone} }, { "id": ${IDS.betaZoneA} }]`,
            }),
            plant: site({ "index.html": "new\n" }),
            storage: storageWith(BOUND, {
              "index.html": "old\n",
              "theirs.txt": "x\n",
            }),
            arrange: (ports) => {
              // The second zone has a rule that runs another script.
              const id = PullZoneId.make(IDS.betaZoneA);
              ports.store.zoneSettings = new Map(ports.store.zoneSettings).set(
                id,
                {
                  name: "beta-zone-a",
                  originType: 2,
                  storageZoneId: 77,
                  rules: [
                    wireRule("404", BETA_SCRIPT, 1),
                    wireRule("POST", ALPHA_SCRIPT, 2),
                  ],
                },
              );
            },
          },
          {},
        );
        expect(unmarked.stderr[0]).toBe(
          [
            "info: This deploy, from bunny.jsonc:",
            `  syncs storage zone "${BOUND}", which is not marked for this script: 1 to upload, 1 to remove`,
            `  makes pull zone ${IDS.alphaZone} ("alpha-zone") serve from storage zone "${BOUND}", replacing its origin`,
            `  makes the 404 rule of pull zone ${IDS.betaZoneA} ("beta-zone-a") run script ${IDS.alpha} where it runs script ${IDS.beta}`,
          ].join("\n"),
        );
        expect(writes(unmarked.timeline)).toEqual([]);

        const emptied = yield* run(
          {
            configuration: withAssets({
              assets: BOUND_ASSETS,
              pullZones: `[{ "id": ${IDS.alphaZone} }]`,
            }),
            plant: site({}),
            storage: storageWith(
              BOUND,
              { "a.txt": "a\n", "b.txt": "b\n" },
              IDS.alpha,
            ),
            arrange: settle(IDS.alphaZone, ALPHA_SCRIPT),
          },
          {},
        );
        expect(emptied.stderr[0]).toBe(
          `info: This deploy, from bunny.jsonc:\n  removes all 2 files of storage zone "${BOUND}" and uploads none`,
        );
        expect(writes(emptied.timeline)).toEqual([]);
      }),
    ));

  test("--force answers every one of them: the unmarked zone is synced, the origin replaced and the rule taken over, each said on its line", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: withAssets({
              assets: BOUND_ASSETS,
              pullZones: `[{ "id": ${IDS.alphaZone} }]`,
            }),
            plant: site({ "index.html": "new\n" }),
            storage: storageWith(BOUND, {
              "index.html": "old\n",
              "theirs.txt": "x\n",
            }),
            arrange: (ports) => {
              const id = PullZoneId.make(IDS.alphaZone);
              ports.store.zoneSettings = new Map(ports.store.zoneSettings).set(
                id,
                {
                  name: "alpha-zone",
                  originType: 0,
                  storageZoneId: undefined,
                  rules: [
                    wireRule("404", BETA_SCRIPT, 1),
                    wireRule("404", BETA_SCRIPT, 3),
                  ],
                },
              );
            },
          },
          { force: true },
        );
        const result = Either.getOrThrow(ran.outcome);
        expect<unknown>(result.pullZones).toEqual([
          {
            id: IDS.alphaZone,
            name: "alpha-zone",
            hostname: "https://alpha-zone.b-cdn.test",
            created: false,
            originChanged: true,
          },
        ]);
        expect(ran.stderr.slice(1)).toEqual([
          "success: Assets: 1 uploaded, 1 removed, 0 unchanged.",
          `warn: Pull zone ${IDS.alphaZone} has 1 more rule on a 404, left as it is.`,
          `success: Pull zone ${IDS.alphaZone}: origin set to storage zone "${BOUND}".`,
          `success: Pull zone ${IDS.alphaZone}: rule 404 updated (script ${IDS.alpha}, was script ${IDS.beta}).`,
          `success: Pull zone ${IDS.alphaZone}: rule POST added (script ${IDS.alpha}).`,
          "success: Code uploaded.",
          "success: Deployment published.",
        ]);
        expect(shape(ran.timeline).slice(-6)).toEqual([
          "storage remove x1",
          `pull-zone origin ${IDS.alphaZone}`,
          `pull-zone rule ${IDS.alphaZone} 404 update`,
          `pull-zone rule ${IDS.alphaZone} POST add`,
          "code upload",
          "publish",
        ]);
      }),
    ));

  test("--force with nothing to ask prints no line of the question, the first included", () =>
    scoped(
      Effect.gen(function* () {
        const first = yield* run(FIRST, { force: true });
        const again = yield* run({}, { force: true }, first.staged);
        expect(
          again.stderr.filter((line) => line.includes("This deploy")),
        ).toEqual([]);
      }),
    ));
});

describe("a deploy with assets: a plan made after the question is never carried out as consented", () => {
  test("a storage zone just created that then holds files nobody marked: refused with --force too, and nothing is sent to it", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: withAssets(),
            plant: site(),
            arrange: (ports) => {
              // Between the creation and the sync's plan, somebody else puts a file in the zone.
              ports.stored.hold = (request) =>
                Effect.sync(() => {
                  if (request.operation === "readMarker") {
                    ports.storage.zones
                      .get(DERIVED)
                      ?.files.set("theirs.txt", storedFile("x\n"));
                  }
                });
            },
          },
          { force: true },
        );
        const failure = failed(ran.outcome);
        expect(failure).toMatchObject({
          _tag: "AssetsSyncFailed",
          cause: {
            _tag: "SyncNotConsented",
            reasons: ["unmarked-zone-with-files"],
          },
        });
        expect(present(failure)).toEqual({
          message: `Storage zone "${DERIVED}" is not as it was when the deploy was confirmed: it is not marked for this script and holds files.`,
          hint: "Deploy again.",
        });
        expect(writes(ran.timeline)).toEqual([`storage-zone add ${DERIVED}`]);
        // The zone's creation was said once, as a success; no warning says it again.
        expect(ran.stderr).toContain(
          `success: Created storage zone "${DERIVED}".`,
        );
        expect(ran.stderr).not.toContain(
          `warn: Storage zone "${DERIVED}" was created.`,
        );
      }),
    ));

  test("control: the same zone found unmarked before the question is synced under --force", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: withAssets({ assets: BOUND_ASSETS }),
            plant: site(),
            storage: storageWith(BOUND, { "theirs.txt": "x\n" }),
          },
          { force: true },
        );
        expect(Either.getOrThrow(ran.outcome).assets).toMatchObject({
          synced: true,
          uploaded: 10,
          removed: 1,
        });
      }),
    ));

  test("a pull zone just created that then has a rule running another script: its id is in the file, and no rule of it is written, with --force too", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: withAssets(),
            plant: site(),
            // Between the add and the read, somebody else gives the zone a rule.
            afterPullZoneAdd: ({ store }) => {
              const [id, held] =
                [...store.zoneSettings].find(
                  ([, settings]) => settings.name === "alpha-standalone",
                ) ?? [];
              if (id === undefined || held === undefined) return;
              store.zoneSettings = new Map(store.zoneSettings).set(id, {
                ...held,
                rules: [wireRule("404", BETA_SCRIPT, 9)],
              });
            },
          },
          { force: true },
        );
        const failure = failed(ran.outcome);
        expect(failure).toMatchObject({
          _tag: "AssetsStopped",
          zonesDone: [],
          cause: { _tag: "PullZoneNotConsented" },
        });
        const id = Number(
          /"id": (\d+), "name": "alpha-standalone"/.exec(
            ran.configuration() ?? "",
          )?.[1],
        );
        expect(Number.isInteger(id)).toBe(true);
        expect(present(failure)).toEqual({
          message: `Pull zone ${id} ("alpha-standalone") is not as it was when the deploy was confirmed: its 404 rule runs script ${IDS.beta}.`,
          hint: "Deploy again.",
        });
        expect(
          ran.timeline.filter((line) => line.startsWith("pull-zone rule")),
        ).toEqual([]);
        expect(ran.timeline).not.toContain("code upload");
        expect(ran.stderr).toContain(
          "warn: The assets are synced; no code was uploaded.",
        );
      }),
    ));
});

describe("a deploy with assets: an interrupt while a pull zone is being created", () => {
  test("interrupted after the add: the zone is still read, said and written to the file before the run ends, and no rule of it is written after", () =>
    scoped(
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const printed: string[] = [];
        let seen: Ports | undefined;
        const fiber = yield* Effect.fork(
          run(
            {
              configuration: withAssets(),
              plant: site(),
              printed,
              arrange: (ports) => {
                seen = ports;
              },
              heldAfterPullZoneAdd: Effect.zipRight(
                Deferred.succeed(started, undefined),
                Deferred.await(release),
              ),
            },
            { force: true },
          ),
        );
        yield* Deferred.await(started);
        yield* Fiber.interruptFork(fiber);
        yield* Deferred.succeed(release, undefined);
        const exit = yield* Fiber.await(fiber);
        expect(Exit.isFailure(exit) && Cause.isInterrupted(exit.cause)).toBe(
          true,
        );
        const id = Number(
          /"id": (\d+), "name": "alpha-standalone"/.exec(
            seen?.configuration() ?? "",
          )?.[1],
        );
        expect(Number.isInteger(id)).toBe(true);
        expect(printed.slice(-2)).toEqual([
          `Created pull zone "alpha-standalone" (${id}).`,
          `Wrote pull zone ${id} to scripts.pullZones in bunny.jsonc.`,
        ]);
        const timeline = seen?.timeline ?? [];
        expect(timeline.slice(-3)).toEqual([
          "pull-zone add alpha-standalone",
          "pull-zone find alpha-standalone",
          "file write",
        ]);
        expect(timeline).not.toContain("code upload");
      }),
    ));
});

describe("a deploy with assets: a line of the region that creates a pull zone cannot undo what was done", () => {
  const created = (configuration: string | undefined) =>
    Number(
      /"id": (\d+), "name": "alpha-standalone"/.exec(configuration ?? "")?.[1],
    );

  test("the `Created pull zone` line dies: the zone's id is written to the file all the same, and the deploy goes on", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: withAssets(),
            plant: site(),
            lineDies: (channel, text) =>
              channel === "success" && text.startsWith("Created pull zone"),
          },
          { force: true },
        );
        const result = Either.getOrThrow(ran.outcome);
        const id = created(ran.configuration());
        expect(result.pullZones?.map((zone) => zone.id)).toEqual([
          PullZoneId.make(id),
        ]);
        expect(ran.configuration()).toBe(
          withAssets({
            pullZones: `[{ "id": ${id}, "name": "alpha-standalone" }]`,
          }),
        );
        expect(shape(ran.timeline).slice(-7)).toEqual([
          "pull-zone add alpha-standalone",
          "pull-zone find alpha-standalone",
          "file write",
          `pull-zone rule ${id} 404 add`,
          `pull-zone rule ${id} POST add`,
          "code upload",
          "publish",
        ]);
        // The control: the line that died is not among those printed, and the one after it is.
        expect(ran.stderr.filter((line) => line.includes("pull zone"))).toEqual(
          [
            'info: This deploy, from bunny.jsonc:\n  creates storage zone "' +
              `${DERIVED}"\n  creates pull zone "alpha-standalone" and writes its id to bunny.jsonc`,
            `success: Wrote pull zone ${id} to scripts.pullZones in bunny.jsonc.`,
          ],
        );
      }),
    ));

  test("the `Wrote pull zone` line dies: the id is in the file, and the zone's rules are written", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: withAssets(),
            plant: site(),
            lineDies: (channel, text) =>
              channel === "success" && text.startsWith("Wrote pull zone"),
          },
          { force: true },
        );
        expect(Either.isRight(ran.outcome)).toBe(true);
        const id = created(ran.configuration());
        expect(Number.isInteger(id)).toBe(true);
        expect(ran.timeline).toContain(`pull-zone rule ${id} POST add`);
        expect(ran.stderr).toContain(
          `success: Created pull zone "alpha-standalone" (${id}).`,
        );
      }),
    ));

  test("the warning of a creation whose outcome is not known dies: the run ends with the creation's own failure, not with a defect, and the warning after it is printed", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: withAssets(),
            plant: site(),
            arrange: ({ zones }) => {
              zones.faults.push({
                operation: "add",
                failure: new ApiRejected({
                  operation: "pullZonePublicAdd",
                  status: 502,
                  message: "The API's own sentence.",
                }),
              });
            },
            lineDies: (channel, text) =>
              channel === "warn" && text.includes("may have been created"),
          },
          { force: true },
        );
        expect(failed(ran.outcome)).toMatchObject({
          _tag: "AssetsStopped",
          cause: { _tag: "ApiRejected", status: 502 },
        });
        expect(ran.stderr.filter((line) => line.startsWith("warn: "))).toEqual([
          "warn: The assets are synced; no code was uploaded.",
        ]);
      }),
    ));
});

describe("a deploy with assets: one pull zone at a time, in the file's order", () => {
  test("with two listed zones and a write held open, no write of the second zone begins before the last write of the first has ended", () =>
    scoped(
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        let seen: Ports | undefined;
        let held = false;
        const fiber = yield* Effect.fork(
          run(
            {
              configuration: withAssets({
                assets: BOUND_ASSETS,
                pullZones: `[{ "id": ${IDS.alphaZone} }, { "id": ${IDS.betaZoneA} }]`,
              }),
              plant: site({ "index.html": "<p>a page</p>\n" }),
              storage: storageWith(BOUND, {}, IDS.alpha),
              arrange: (ports) => {
                seen = ports;
              },
              // The first write of all, the first zone's origin, is held open; every other goes through.
              heldPullZoneWrite: () => {
                if (held) return Effect.void;
                held = true;
                return Effect.zipRight(
                  Deferred.succeed(started, undefined),
                  Deferred.await(release),
                );
              },
            },
            { force: true },
          ),
        );
        yield* Deferred.await(started);
        // Time for a second zone's fiber to begin a write, were there one.
        yield* Effect.sleep("50 millis");
        expect(seen?.zoneWrites).toEqual([`began origin ${IDS.alphaZone}`]);
        yield* Deferred.succeed(release, undefined);
        const ran = yield* Fiber.join(fiber);
        expect(Either.isRight(ran.outcome)).toBe(true);
        // Each write ends before the next begins, and the first zone's three come before the second's.
        expect(ran.ports.zoneWrites).toEqual(
          [IDS.alphaZone, IDS.betaZoneA].flatMap((zone) =>
            [`origin ${zone}`, `rule ${zone} 404`, `rule ${zone} POST`].flatMap(
              (write) => [`began ${write}`, `ended ${write}`],
            ),
          ),
        );
      }),
    ));
});

describe("a deploy with assets: what a failure leaves, and what is not done after it", () => {
  const LISTED = {
    configuration: withAssets({
      assets: BOUND_ASSETS,
      pullZones: `[{ "id": ${IDS.alphaZone} }, { "id": ${IDS.betaZoneA} }]`,
    }),
    plant: site(),
  };

  test("an upload fails: its path and why are on stderr, nothing is removed, no pull zone is touched, no code is uploaded and nothing is published", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            ...LISTED,
            storage: storageWith(BOUND, { "stale.txt": "x\n" }, IDS.alpha),
            arrange: ({ stored }) => {
              stored.faults.push({
                operation: "upload",
                path: "css/site.css",
                failure: new StorageRefused({ status: 500 }),
              });
              stored.faults.push({
                operation: "upload",
                path: "js/app.js",
                failure: new StorageUnreachable({ code: "ECONNRESET" }),
              });
            },
          },
          { force: true },
        );
        const failure = failed(ran.outcome);
        expect(present(failure)).toEqual({
          message: "2 of 10 files were not uploaded; nothing was removed.",
          hint: "Deploy again.",
        });
        expect(ran.stderr.filter((line) => line.startsWith("dim: "))).toEqual([
          'dim: "css/site.css": refused by storage (500)',
          'dim: "js/app.js": storage could not be reached',
        ]);
        const done = writes(ran.timeline);
        expect(
          done.filter((line) => !line.startsWith("storage upload")),
        ).toEqual([]);
        expect(ran.stdout).toEqual([]);
      }),
    ));

  test("more than twenty uploads fail, and more than twenty are not verified: twenty lines are shown, then how many more", () =>
    scoped(
      Effect.gen(function* () {
        const many = Object.fromEntries(
          Array.from({ length: 22 }, (_, at) => [
            `f/${String(at).padStart(2, "0")}.txt`,
            `${at}\n`,
          ]),
        );
        const failing = yield* run(
          {
            ...LISTED,
            plant: site(many),
            storage: storageWith(BOUND, {}, IDS.alpha),
            arrange: ({ stored }) => {
              stored.faults.push({
                operation: "upload",
                failure: new StorageRefused({ status: 500 }),
              });
            },
          },
          { force: true },
        );
        expect(present(failed(failing.outcome)).message).toBe(
          "22 of 22 files were not uploaded; nothing was removed.",
        );
        const failedLines = failing.stderr.filter((line) =>
          line.startsWith("dim: "),
        );
        expect(failedLines).toEqual([
          ...Object.keys(many)
            .slice(0, 20)
            .map((path) => `dim: "${path}": refused by storage (500)`),
          "dim: … and 2 more",
        ]);

        const unverified = yield* run(
          {
            ...LISTED,
            plant: site(many),
            storage: storageWith(BOUND, {}, IDS.alpha),
            arrange: (ports) => {
              // Every file is gone again by the time the zone is listed.
              ports.stored.hold = (request) =>
                Effect.sync(() => {
                  if (request.operation !== "list") return;
                  const files = ports.storage.zones.get(BOUND)?.files;
                  for (const path of Object.keys(many)) files?.delete(path);
                });
            },
          },
          { force: true },
        );
        expect(present(failed(unverified.outcome)).message).toBe(
          `22 uploaded files are not in storage zone "${BOUND}" as sent; nothing was removed.`,
        );
        expect(
          unverified.stderr.filter((line) => line.startsWith("dim: ")),
        ).toEqual([
          ...Object.keys(many)
            .slice(0, 20)
            .map((path) => `dim: "${path}"`),
          "dim: … and 2 more",
        ]);
      }),
    ));

  test("the sync stops on the marker's write: said before the failure with how much had gone up, and nothing else is done", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            ...LISTED,
            storage: storageWith(BOUND, {}),
            arrange: ({ stored }) => {
              stored.faults.push({
                operation: "writeMarker",
                failure: new StorageRefused({ status: 503 }),
              });
            },
          },
          { force: true },
        );
        const failure = failed(ran.outcome);
        expect(present(failure)).toEqual({
          message: `The assets were not synced: Storage answered 503 for zone "${BOUND}".`,
          hint: "Deploy again: only what differs is uploaded.",
        });
        expect(ran.stderr).toContain(
          "warn: No file had been uploaded; nothing was removed.",
        );
        expect(writes(ran.timeline)).toEqual(["marker write"]);
      }),
    ));

  test("the sync stops on the listing made after the uploads: how many had gone up is said as a floor, `1 file` for one and `10 files` for ten", () =>
    scoped(
      Effect.gen(function* () {
        const stopped = (files: Readonly<Record<string, string>>) =>
          run(
            {
              ...LISTED,
              plant: site(files),
              storage: storageWith(BOUND, {}),
              arrange: ({ stored }) => {
                // The first listing is the plan's; the second is the one that verifies the uploads.
                stored.faults.push({
                  operation: "list",
                  after: 1,
                  failure: new StorageRefused({ status: 503 }),
                });
              },
            },
            { force: true },
          );
        const one = yield* stopped({ "index.html": "<p>a page</p>\n" });
        expect(failed(one.outcome)).toMatchObject({ _tag: "AssetsSyncFailed" });
        expect(one.stderr).toContain(
          "warn: At least 1 file had been uploaded; nothing was removed.",
        );
        const ten = yield* stopped(SITE);
        expect(ten.stderr).toContain(
          "warn: At least 10 files had been uploaded; nothing was removed.",
        );
      }),
    ));

  test("uploads that storage accepted and does not show: their paths on stderr, nothing removed, nothing after", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            ...LISTED,
            plant: site({ "index.html": "new\n" }),
            storage: storageWith(BOUND, { "stale.txt": "x\n" }, IDS.alpha),
            arrange: (ports) => {
              // The file is gone again by the time the zone is listed.
              ports.stored.hold = (request) =>
                Effect.sync(() => {
                  if (request.operation === "list") {
                    ports.storage.zones.get(BOUND)?.files.delete("index.html");
                  }
                });
            },
          },
          { force: true },
        );
        expect(present(failed(ran.outcome))).toEqual({
          message: `1 uploaded file is not in storage zone "${BOUND}" as sent; nothing was removed.`,
          hint: "Deploy again.",
        });
        expect(ran.stderr).toContain('dim: "index.html"');
        expect(
          writes(ran.timeline).filter(
            (line) => !line.startsWith("storage upload"),
          ),
        ).toEqual([]);
      }),
    ));

  test("the second zone stops on its origin: the first is said done, no code is uploaded, nothing is published, and the failure keeps the API's status", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            ...LISTED,
            storage: storageWith(BOUND, {}, IDS.alpha),
            arrange: ({ zones }) => {
              zones.faults.push({
                operation: "serveFrom",
                after: 1,
                failure: new ApiRejected({
                  operation: "pullZonePublicUpdatePullZone",
                  status: 403,
                  message: "Forbidden.",
                }),
              });
            },
          },
          { force: true },
        );
        const failure = failed(ran.outcome);
        expect(failure).toMatchObject({
          _tag: "AssetsStopped",
          zonesDone: [IDS.alphaZone],
        });
        expect(present(failure)).toEqual({
          message: `Pull zone ${IDS.betaZoneA} ("beta-zone-a") was not fully set up: Forbidden.`,
          hint: "Deploy again.",
          status: 403,
        });
        expect(ran.stderr.filter((line) => line.startsWith("warn: "))).toEqual([
          "warn: The assets are synced; no code was uploaded.",
          `warn: Pull zone set up before this: ${IDS.alphaZone}.`,
        ]);
        expect(ran.timeline).not.toContain("code upload");
        expect(ran.timeline).not.toContain("publish");
        // The rest of the second zone was not tried.
        expect(
          ran.timeline.filter((line) =>
            line.startsWith(`pull-zone rule ${IDS.betaZoneA}`),
          ),
        ).toEqual([]);
      }),
    ));

  test("a zone stops on its second rule: how far it got is said, and an API that cannot be reached keeps its exit code", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            ...LISTED,
            storage: storageWith(BOUND, {}, IDS.alpha),
            arrange: ({ zones }) => {
              zones.faults.push({
                operation: "putRule",
                after: 1,
                failure: new ApiUnreachable({
                  operation: "pullZonePublicAddEdgeRule",
                  code: "ECONNRESET",
                }),
              });
            },
          },
          { force: true },
        );
        const presented = present(failed(ran.outcome));
        expect(presented).toMatchObject({
          message: `Pull zone ${IDS.alphaZone} ("alpha-zone") was not fully set up: Could not reach the bunny.net API (pullZonePublicAddEdgeRule): ECONNRESET.`,
          hint: "Deploy again.",
          unexpected: true,
        });
        // In text such a failure prints one fixed sentence, with no hint: what was done, and what to do, are in the warnings.
        expect(ran.stderr.filter((line) => line.startsWith("warn: "))).toEqual([
          "warn: The assets are synced; no code was uploaded. Deploy again.",
          `warn: Done on pull zone ${IDS.alphaZone} before this: its origin, 1 rule.`,
        ]);
        expect(ran.timeline).not.toContain("code upload");
      }),
    ));

  test("a zone stops on its first rule, with one write made: that one is said, alone", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            ...LISTED,
            storage: storageWith(BOUND, {}, IDS.alpha),
            arrange: ({ zones }) => {
              zones.faults.push({
                operation: "putRule",
                failure: new ApiRejected({
                  operation: "pullZonePublicAddEdgeRule",
                  status: 500,
                  message: "Internal error",
                }),
              });
            },
          },
          { force: true },
        );
        expect(failed(ran.outcome)).toMatchObject({ _tag: "AssetsStopped" });
        expect(ran.stderr.filter((line) => line.startsWith("warn: "))).toEqual([
          "warn: The assets are synced; no code was uploaded.",
          `warn: Done on pull zone ${IDS.alphaZone} before this: its origin.`,
        ]);
      }),
    ));

  test("a removal that finds nothing there is a removal: counted in the document and on the line, with nothing left to remove and exit 0", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: withAssets({
              assets: BOUND_ASSETS,
              pullZones: `[{ "id": ${IDS.alphaZone} }]`,
            }),
            plant: site({ "index.html": "same\n" }),
            storage: storageWith(
              BOUND,
              { "index.html": "same\n", "old.css": "x\n", "gone.css": "y\n" },
              IDS.alpha,
            ),
            arrange: (ports) => {
              settle(IDS.alphaZone, ALPHA_SCRIPT)(ports);
              // Somebody else removes one of the two files before this run's removal of it arrives.
              ports.stored.hold = (request) =>
                Effect.sync(() => {
                  if (
                    request.operation === "remove" &&
                    request.path === "gone.css"
                  ) {
                    ports.storage.zones.get(BOUND)?.files.delete("gone.css");
                  }
                });
            },
          },
          {},
        );
        const result = Either.getOrThrow(ran.outcome);
        expect(result.assets).toEqual({
          synced: true,
          uploaded: 0,
          removed: 2,
          unchanged: 1,
          notRemoved: [],
        });
        expect(deployExitCode(result)).toBe(0);
        expect(ran.stderr).toEqual([
          "success: Assets: 0 uploaded, 2 removed, 1 unchanged.",
          "success: Code uploaded.",
          "success: Deployment published.",
        ]);
        // The control: both removals were sent, and the zone holds neither file.
        expect(
          ran.timeline.filter((line) => line.startsWith("storage remove")),
        ).toHaveLength(2);
        expect([
          ...(ran.ports.storage.zones.get(BOUND)?.files.keys() ?? []),
        ]).toEqual(["index.html", ".bunny/assets.json"]);
      }),
    ));

  test("a removal fails: the pull zones, the code and the publish are done, the document says what was not removed, and the command exits 1 after saying it last", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: withAssets({
              assets: BOUND_ASSETS,
              pullZones: `[{ "id": ${IDS.alphaZone} }]`,
            }),
            plant: site(),
            storage: storageWith(
              BOUND,
              { "old/a b.css": "x\n", "old/gone.css": "y\n" },
              IDS.alpha,
            ),
            arrange: ({ stored }) => {
              stored.faults.push({
                operation: "remove",
                path: "old/a b.css",
                failure: new StorageRefused({ status: 500 }),
              });
            },
          },
          { force: true },
        );
        const result = Either.getOrThrow(ran.outcome);
        expect(result.published).toBe(true);
        expect(result.assets).toEqual({
          synced: true,
          uploaded: 10,
          removed: 1,
          unchanged: 0,
          notRemoved: ["old/a b.css"],
        });
        expect(deployExitCode(result)).toBe(1);
        expect(ran.timeline.slice(-2)).toEqual(["code upload", "publish"]);
        expect(ran.stderr.slice(-4)).toEqual([
          "success: Deployment published.",
          `error: 1 file could not be removed from storage zone "${BOUND}":`,
          'dim: "old/a b.css"',
          "info: Deploy again to remove it.",
        ]);
        expect(ran.stdout).toEqual([]);
      }),
    ));

  test("more than twenty paths: twenty are shown, then how many more; the document holds them all", () =>
    scoped(
      Effect.gen(function* () {
        const stale = Object.fromEntries(
          Array.from({ length: 23 }, (_, at) => [
            `old/${String(at).padStart(2, "0")}.txt`,
            "x\n",
          ]),
        );
        const ran = yield* run(
          {
            configuration: withAssets({
              assets: BOUND_ASSETS,
              pullZones: `[{ "id": ${IDS.alphaZone} }]`,
            }),
            plant: site(),
            storage: storageWith(BOUND, stale, IDS.alpha),
            arrange: ({ stored }) => {
              stored.faults.push({
                operation: "remove",
                failure: new StorageRefused({ status: 500 }),
              });
            },
          },
          { force: true },
        );
        const result = Either.getOrThrow(ran.outcome);
        expect(
          result.assets?.synced === true && result.assets.notRemoved.length,
        ).toBe(23);
        const listed = ran.stderr.filter((line) => line.startsWith("dim: "));
        expect(listed.length).toBe(21);
        expect(listed[0]).toBe('dim: "old/00.txt"');
        expect(listed[20]).toBe("dim: … and 3 more");
      }),
    ));

  test("the publish fails after a sync: said before the failure, which is the publish's own with what to do", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: withAssets({
              assets: BOUND_ASSETS,
              pullZones: `[{ "id": ${IDS.alphaZone} }]`,
            }),
            plant: site(),
            storage: storageWith(BOUND, {}, IDS.alpha),
            arrange: settle(IDS.alphaZone, ALPHA_SCRIPT),
            publishRefused: true,
          },
          {},
        );
        const failure = failed(ran.outcome);
        expect(failure).toMatchObject({ _tag: "PublishFailedAfterSync" });
        expect(present(failure)).toEqual({
          message: "Nothing to publish",
          status: 400,
          hint: "Deploy again.",
        });
        expect(ran.stderr.at(-1)).toBe(
          "warn: The assets are synced and the code is uploaded.",
        );
      }),
    ));

  test("the API cannot be reached for the code's upload or for the publish, after a sync: the failure's own line has no hint in text, so the warning before it says to deploy again", () =>
    scoped(
      Effect.gen(function* () {
        const world: World = {
          configuration: withAssets({
            assets: BOUND_ASSETS,
            pullZones: `[{ "id": ${IDS.alphaZone} }]`,
          }),
          plant: site(),
          storage: storageWith(BOUND, {}, IDS.alpha),
          arrange: settle(IDS.alphaZone, ALPHA_SCRIPT),
        };
        const upload = yield* run({ ...world, uploadRefused: "unreachable" });
        expect(failed(upload.outcome)).toMatchObject({
          _tag: "ApiUnreachable",
        });
        expect(upload.stderr.at(-1)).toBe(
          "warn: The assets are synced; no code was uploaded. Deploy again.",
        );
        const publish = yield* run({
          ...world,
          storage: storageWith(BOUND, {}, IDS.alpha),
          publishRefused: "unreachable",
        });
        expect(failed(publish.outcome)).toMatchObject({
          _tag: "PublishFailedAfterSync",
          cause: { _tag: "ApiUnreachable" },
        });
        expect(publish.stderr.at(-1)).toBe(
          "warn: The assets are synced and the code is uploaded. Deploy again.",
        );
      }),
    ));

  test("the code's upload fails after a sync: said before the failure, which is the upload's own", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: withAssets({
              assets: BOUND_ASSETS,
              pullZones: `[{ "id": ${IDS.alphaZone} }]`,
            }),
            plant: site(),
            storage: storageWith(BOUND, {}, IDS.alpha),
            arrange: settle(IDS.alphaZone, ALPHA_SCRIPT),
            uploadRefused: true,
          },
          {},
        );
        expect(failed(ran.outcome)).toMatchObject({
          _tag: "ApiRejected",
          operation: "upload",
        });
        expect(ran.stderr.at(-1)).toBe(
          "warn: The assets are synced; no code was uploaded.",
        );
      }),
    ));

  test("the storage zone's add: refused, it was not created and the hint names the key; answered 500, it may have been, said before the failure with what to do", () =>
    scoped(
      Effect.gen(function* () {
        const failing = (status: number) =>
          run(
            {
              configuration: withAssets(),
              plant: site(),
              arrange: ({ storageZones }) => {
                storageZones.faults.push({
                  operation: "add",
                  failure: new ApiRejected({
                    operation: "storageZonePublicAdd",
                    status,
                    message: "The API's own sentence.",
                    ...(status === 400 ? { field: "Name" } : {}),
                  }),
                });
              },
            },
            { force: true },
          );
        const refused = yield* failing(400);
        expect(present(failed(refused.outcome))).toEqual({
          message: `Storage zone "${DERIVED}" was not created: The API's own sentence.`,
          hint: "Set scripts.assets.binding in bunny.jsonc to another name: that one is taken, or was by a zone since deleted.",
          status: 400,
          field: "Name",
        });
        expect(
          refused.stderr.filter((line) => line.startsWith("warn: ")),
        ).toEqual([]);
        const unknown = yield* failing(500);
        expect(present(failed(unknown.outcome))).toEqual({
          message: `Storage zone "${DERIVED}" may have been created: The API's own sentence.`,
          hint: "Deploy again: a zone of that name is found and used.",
          status: 500,
        });
        expect(unknown.stderr).toContain(
          `warn: Storage zone "${DERIVED}" may have been created. Deploy again: a zone of that name is found and used.`,
        );
        for (const ran of [refused, unknown]) {
          expect(writes(ran.timeline)).toEqual([`storage-zone add ${DERIVED}`]);
        }
      }),
    ));

  test("the storage zone was created and could not be read: said before the failure with what the next deploy does", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: withAssets(),
            plant: site(),
            arrange: ({ storageZones }) => {
              storageZones.faults.push({
                operation: "byId",
                failure: new ApiUnreachable({
                  operation: "storageZonePublicIndex",
                  code: "ETIMEDOUT",
                }),
              });
            },
          },
          { force: true },
        );
        const failure = failed(ran.outcome);
        expect(failure).toMatchObject({ _tag: "StorageZoneCreatedUnread" });
        expect(ran.stderr).toContain(
          `warn: Storage zone "${DERIVED}" was created, and could not be read afterwards. Deploy again: a zone of that name is found and used.`,
        );
        expect(present(failure)).toMatchObject({
          message: `Storage zone "${DERIVED}" was created, and could not be read afterwards: Could not reach the bunny.net API (storageZonePublicIndex): ETIMEDOUT.`,
          hint: "Deploy again: a zone of that name is found and used.",
          unexpected: true,
        });
      }),
    ));

  test("the pull zone's add: refused, it was not created; answered 500, it may have been, said before the failure with where to look; either way the assets are synced and no code went up", () =>
    scoped(
      Effect.gen(function* () {
        const failing = (status: number) =>
          run(
            {
              configuration: withAssets(),
              plant: site(),
              arrange: ({ zones }) => {
                zones.faults.push({
                  operation: "add",
                  failure: new ApiRejected({
                    operation: "pullZonePublicAdd",
                    status,
                    message: "The API's own sentence.",
                  }),
                });
              },
            },
            { force: true },
          );
        const refused = yield* failing(400);
        expect(present(failed(refused.outcome))).toEqual({
          message:
            'Pull zone "alpha-standalone" was not created: The API\'s own sentence.',
          hint: 'If a pull zone of the account has that name, list it by its id in scripts.pullZones in bunny.jsonc; otherwise set "pullZones": [{ "name": "<another name>" }] there.',
          status: 400,
        });
        expect(
          refused.stderr.filter((line) => line.startsWith("warn: ")),
        ).toEqual(["warn: The assets are synced; no code was uploaded."]);
        const unknown = yield* failing(502);
        expect(present(failed(unknown.outcome))).toEqual({
          message:
            'Pull zone "alpha-standalone" may have been created: The API\'s own sentence.',
          hint: "Look for it on the dashboard; if it is there, add its id to scripts.pullZones in bunny.jsonc.",
          status: 502,
        });
        expect(
          unknown.stderr.filter((line) => line.startsWith("warn: ")),
        ).toEqual([
          'warn: Pull zone "alpha-standalone" may have been created. Look for it on the dashboard; if it is there, add its id to scripts.pullZones in bunny.jsonc.',
          "warn: The assets are synced; no code was uploaded.",
        ]);
        for (const ran of [refused, unknown]) {
          expect(ran.timeline).not.toContain("code upload");
          expect(ran.timeline).not.toContain("file write");
        }
      }),
    ));

  test("the pull zone was created and the list does not show it: said before the failure, and nothing is written to the file", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: withAssets(),
            plant: site(),
            // The zone reads back under another name: no zone of the name sent serves from this storage zone.
            afterPullZoneAdd: ({ store }) => {
              store.zoneSettings = new Map(
                [...store.zoneSettings].map(([id, settings]) => [
                  id,
                  settings.name === "alpha-standalone"
                    ? { ...settings, name: "alpha-standalone-1" }
                    : settings,
                ]),
              );
            },
          },
          { force: true },
        );
        const failure = failed(ran.outcome);
        expect(failure).toMatchObject({
          _tag: "AssetsStopped",
          cause: { _tag: "PullZoneCreatedUnread" },
        });
        const sentence =
          'Pull zone "alpha-standalone" was created, and the list of pull zones does not show exactly one zone of that name serving from this storage zone.';
        const hint =
          "Find it on the dashboard and add its id to scripts.pullZones in bunny.jsonc.";
        expect(present(failure)).toEqual({ message: sentence, hint });
        expect(ran.stderr).toContain(`warn: ${sentence} ${hint}`);
        expect(ran.timeline).not.toContain("file write");
        expect(ran.configuration()).toBe(withAssets());
      }),
    ));

  test("a created zone whose id cannot be written: a warning with the entry to add by hand, and the deploy goes on", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: withAssets(),
            plant: site(),
            // The file changes between the check and the write: it lists a zone by then.
            afterPullZoneAdd: (ports) => {
              ports.setConfiguration(
                (ports.configuration() ?? "").replace(
                  '"assets": { "directory": "public" }',
                  '"assets": { "directory": "public" },\n    "pullZones": [{ "id": 4242 }]',
                ),
              );
            },
          },
          { force: true },
        );
        const result = Either.getOrThrow(ran.outcome);
        const [zone] = result.pullZones ?? [];
        expect(ran.stderr).toContain(
          `warn: Pull zone ${zone?.id} ("alpha-standalone") was created, and its id was not written to bunny.jsonc (the file changed during the deploy). List it in scripts.pullZones as { "id": ${zone?.id} }, in place of any entry that has its name and no id.`,
        );
        expect(result.published).toBe(true);
        expect(ran.timeline).toContain(`pull-zone rule ${zone?.id} 404 add`);
      }),
    ));
});

describe("a deploy with assets: an entry with a name alone that names a zone by the time of the write", () => {
  test("the created zone's id is not written over the id found there, and the warning names the zone the entry names now", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: withAssets({ pullZones: '[{ "name": "second" }]' }),
            plant: site(),
            // The entry is given an id between the check and the write.
            afterPullZoneAdd: (ports) => {
              ports.setConfiguration(
                (ports.configuration() ?? "").replace(
                  '{ "name": "second" }',
                  '{ "id": 4242, "name": "second" }',
                ),
              );
            },
          },
          { force: true },
        );
        const result = Either.getOrThrow(ran.outcome);
        const [zone] = result.pullZones ?? [];
        expect(ran.stderr.filter((line) => line.startsWith("warn: "))).toEqual([
          `warn: Pull zone ${zone?.id} ("second") was created, and its id was not written to bunny.jsonc (the entry names pull zone 4242 now). List it in scripts.pullZones as { "id": ${zone?.id} }, in place of any entry that has its name and no id.`,
        ]);
        expect(ran.configuration()).toContain(
          '{ "id": 4242, "name": "second" }',
        );
      }),
    ));
});

describe("a deploy with assets: a script created in the same run", () => {
  const TO_CREATE = '"name": "my-script"';
  const CREATED_ZONE = `sz-${ACCOUNT}-my-script`;

  test("no zone listed: the one target is the zone the creation answered, read by its id, written to the file and made to serve the files; no second zone is created", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          { configuration: withAssets({ script: TO_CREATE }), plant: site() },
          { force: true },
        );
        const result = Either.getOrThrow(ran.outcome);
        const linked = result.id + 1;
        expect<unknown>(result.pullZones).toEqual([
          {
            id: linked,
            name: "my-script-zone",
            hostname: "https://my-script-zone.b-cdn.test",
            created: false,
            originChanged: true,
          },
        ]);
        expect<unknown>(result.storageZone).toEqual({
          id: 1,
          name: CREATED_ZONE,
          created: true,
        });
        expect(
          ran.timeline.filter((line) => line.startsWith("pull-zone add")),
        ).toEqual([]);
        // Two writes of the file, both before anything of the assets: the script's id, then its zone.
        expect(shape(ran.timeline).slice(0, 4)).toEqual([
          "file write",
          "file write",
          `storage-zone find ${CREATED_ZONE}`,
          `pull-zone read ${linked}`,
        ]);
        expect(ran.configuration()).toBe(
          withAssets({
            script: `"id": ${result.id},\n    ${TO_CREATE}`,
            pullZones: `[{ "id": ${linked}, "name": "my-script-zone" }]`,
          }),
        );
        // Never asked: the creation needed --force, which answers the assets' question too. Its lines are printed all the same, after the creation's.
        expect(ran.asked()).toEqual([]);
        expect(ran.stderr.slice(0, 4)).toEqual([
          `success: Created script "my-script" (${result.id}).`,
          "success: Wrote scripts.id to bunny.jsonc. Commit it: without it, deploy --force creates another script.",
          `success: Wrote pull zone ${linked} to scripts.pullZones in bunny.jsonc.`,
          `info: This deploy, from bunny.jsonc:\n  creates storage zone "${CREATED_ZONE}"\n  makes pull zone ${linked} ("my-script-zone") serve from storage zone "${CREATED_ZONE}", replacing its origin`,
        ]);
        // Under JSON nothing says where it is live, as for a deploy without assets.
        expect(ran.stderr.at(-1)).toBe("success: Deployment published.");
      }),
    ));

  test.each([
    [
      "its preparation had failed (a comment where the entry would go)",
      {
        configuration: withAssets({ script: TO_CREATE }).replace(
          '{ "directory": "public" }',
          '{ "directory": "public" } // what is served',
        ),
      },
      "a comment is where it would go",
      1,
    ],
    [
      "its write is refused after the id's was made",
      {
        configuration: withAssets({ script: TO_CREATE }),
        writesTaken: { writes: 1, code: "EIO" },
      },
      "EIO",
      2,
    ],
  ] as const)("no zone listed and the linked zone not recorded, since %s: the target is the linked zone all the same, read by its id; no zone is created and none is in the file", (_name, world, why, fileWrites) =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run({ ...world, plant: site() }, { force: true });
        const result = Either.getOrThrow(ran.outcome);
        const linked = result.id + 1;
        expect<unknown>(result.pullZones).toEqual([
          {
            id: linked,
            name: "my-script-zone",
            hostname: "https://my-script-zone.b-cdn.test",
            created: false,
            originChanged: true,
          },
        ]);
        expect(result.assets).toMatchObject({ synced: true, uploaded: 10 });
        expect(result.published).toBe(true);
        expect(
          ran.timeline.filter((line) => line.startsWith("pull-zone add")),
        ).toEqual([]);
        expect(ran.timeline).toContain(`pull-zone read ${linked}`);
        expect(ran.timeline).toContain(`pull-zone origin ${linked}`);
        expect(
          ran.timeline.filter((line) => line === "file write").length,
        ).toBe(fileWrites);
        // The file has the id and no list: the target is not read from it.
        expect(ran.configuration()).toBe(
          world.configuration.replace(
            TO_CREATE,
            `"id": ${result.id},\n    ${TO_CREATE}`,
          ),
        );
        expect(ran.stderr.slice(0, 4)).toEqual([
          `success: Created script "my-script" (${result.id}).`,
          "success: Wrote scripts.id to bunny.jsonc. Commit it: without it, deploy --force creates another script.",
          `warn: Pull zone ${linked} ("my-script-zone") was created, and its id was not written to bunny.jsonc (${why}). List it in scripts.pullZones as { "id": ${linked} }, in place of any entry that has its name and no id.`,
          `info: This deploy, from bunny.jsonc:\n  creates storage zone "${CREATED_ZONE}"\n  makes pull zone ${linked} ("my-script-zone") serve from storage zone "${CREATED_ZONE}", replacing its origin`,
        ]);
      }),
    ));

  test("a list with entries: those are the targets, a name-only entry is created and filled, and the linked zone is left alone with a line that says so", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: withAssets({
              script: TO_CREATE,
              pullZones: `[{ "id": ${IDS.strayZone} }, { "name": "second" }]`,
            }),
            plant: site(),
          },
          { force: true },
        );
        const result = Either.getOrThrow(ran.outcome);
        const linked = result.id + 1;
        expect(
          result.pullZones?.map((zone) => [zone.name, zone.created]),
        ).toEqual([
          ["stray-zone", false],
          ["second", true],
        ]);
        // One warning, and no second one about a write of the linked zone: nothing of it was prepared or tried.
        expect(ran.stderr.filter((line) => line.startsWith("warn: "))).toEqual([
          `warn: Pull zone ${linked} ("my-script-zone"), linked to the new script, was not added to scripts.pullZones in bunny.jsonc, which already has entries.`,
        ]);
        expect(
          ran.timeline.filter((line) => line.includes(String(linked))),
        ).toEqual([]);
        const second = result.pullZones?.[1]?.id;
        expect(ran.configuration()).toBe(
          withAssets({
            script: `"id": ${result.id},\n    ${TO_CREATE}`,
            pullZones: `[{ "id": ${IDS.strayZone} }, { "id": ${second}, "name": "second" }]`,
          }),
        );
      }),
    ));

  test("the id's write is refused beside a list with entries: the hint gives the id alone to add by hand, since the linked zone was never to be written; with no list it gives both", () =>
    scoped(
      Effect.gen(function* () {
        const refusedAfterCreation = (configuration: string) =>
          run(
            {
              configuration,
              create: (real, staged) => (script) =>
                Effect.tap(real(script), () =>
                  Effect.sync(() => {
                    staged.configurations.set(
                      join(staged.project, "bunny.jsonc"),
                      { text: configuration, unwritable: "EACCES" },
                    );
                  }),
                ),
            },
            { force: true },
          );
        const section = (more: string) =>
          `{\n  ${VERSION},\n  "scripts": {\n    "name": "my-script",\n    "main": "dist/index.js"${more}\n  }\n}\n`;
        const listing = yield* refusedAfterCreation(
          section(`,\n    "pullZones": [{ "id": ${IDS.strayZone} }]`),
        );
        const failure = failed(listing.outcome);
        expect(failure).toMatchObject({
          _tag: "ScriptCreatedNotRecorded",
          reason: { kind: "unavailable", code: "EACCES" },
        });
        const id = "id" in Object(failure) ? Number(Object(failure).id) : 0;
        expect(present(failure)).toEqual({
          message: `Created script "my-script" (${id}), but could not write its id to bunny.jsonc (EACCES).`,
          hint: `Check bunny.jsonc first: a write that failed midway can leave it damaged. Add "id": ${id} to the scripts section of bunny.jsonc, then deploy again. Without it, deploy --force creates another script.`,
        });
        // The control: the same refusal beside a section that lists no zone names the linked zone too.
        const bare = yield* refusedAfterCreation(section(""));
        const second = failed(bare.outcome);
        const made = "id" in Object(second) ? Number(Object(second).id) : 0;
        expect(present(second).hint).toBe(
          `Check bunny.jsonc first: a write that failed midway can leave it damaged. Add "id": ${made} and "pullZones": [{ "id": ${made + 1} }] to the scripts section of bunny.jsonc, then deploy again. Without the id, deploy --force creates another script.`,
        );
      }),
    ));

  test("the creation answers no linked zone and none is listed: the code is published, the assets are not touched, a warning says to list a zone, and the document says not synced", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: withAssets({ script: TO_CREATE }),
            plant: site(),
            create: (real) => (script) =>
              Effect.map(real(script), (created) => ({
                ...created,
                pullZones: [],
              })),
          },
          { force: true },
        );
        const result = Either.getOrThrow(ran.outcome);
        expect(result.published).toBe(true);
        expect(result.assets).toEqual({ synced: false });
        expect(result.pullZones).toBeUndefined();
        expect(result.storageZone).toBeUndefined();
        expect(deployExitCode(result)).toBe(0);
        expect(writes(ran.timeline)).toEqual([
          "file write",
          "code upload",
          "publish",
        ]);
        expect(ran.stderr).toContain(
          "warn: The new script has no pull zone, so its assets were not deployed. Add a pull zone to scripts.pullZones in bunny.jsonc and deploy again.",
        );
        expect(ran.accountAsked()).toBe(0);
      }),
    ));

  test("without assets too: beside a list with entries the linked zone is not added, and a line says so", () =>
    scoped(
      Effect.gen(function* () {
        const configuration = `{\n  ${VERSION},\n  "scripts": {\n    "name": "my-script",\n    "main": "dist/index.js",\n    "pullZones": [{ "id": ${IDS.strayZone} }]\n  }\n}\n`;
        const ran = yield* run({ configuration }, { force: true });
        const result = Either.getOrThrow(ran.outcome);
        expect(ran.stderr.filter((line) => line.startsWith("warn: "))).toEqual([
          `warn: Pull zone ${result.id + 1} ("my-script-zone"), linked to the new script, was not added to scripts.pullZones in bunny.jsonc, which already has entries.`,
        ]);
        expect(ran.configuration()).toBe(
          configuration.replace('"name"', `"id": ${result.id},\n    "name"`),
        );
        expect(result.assets).toBeUndefined();
      }),
    ));
});

describe("a deploy with assets and --skip-publish", () => {
  test("nothing of the assets is touched or checked: a directory that would be refused passes, no zone is read, a line says so and the document says not synced", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: withAssets({
              assets: '{ "directory": "../outside", "binding": "a/b" }',
            }),
            environment: { BUNNYNET_STORAGE_URL: "https://storage.example" },
          },
          { "skip-publish": true },
        );
        const result = Either.getOrThrow(ran.outcome);
        expect<unknown>(result).toEqual({
          id: IDS.alpha,
          file: "dist/index.js",
          published: false,
          assets: { synced: false },
        });
        expect(ran.timeline).toEqual(["code upload"]);
        expect(ran.stderr).toEqual([
          "success: Code uploaded.",
          "warn: Assets not synced: --skip-publish.",
        ]);
        expect(ran.accountAsked()).toBe(0);
      }),
    ));
});

describe("a deploy with assets: what is refused before the login, and before the refusal that a creation needs --force", () => {
  /** Runs logged out, and with a script to create and no `--force`: each refusal of the assets comes before both. */
  const refusal = (world: World) =>
    Effect.gen(function* () {
      const out = yield* run({ ...world, loggedIn: false }, { force: true });
      const failure = failed(out.outcome);
      expect(out.timeline).toEqual([]);
      const creating = yield* run(
        {
          ...world,
          configuration: (world.configuration ?? "").replace(
            `"id": ${IDS.alpha}`,
            '"name": "my-script"',
          ),
          loggedIn: false,
        },
        {},
      );
      expect(failed(creating.outcome)).toMatchObject({
        _tag: Reflect.get(Object(failure), "_tag"),
      });
      return { failure, presented: present(failure), stderr: out.stderr };
    });

  test("control: logged out with nothing to refuse, the login is what fails; and a script to create with no --force is refused for the flag", () =>
    scoped(
      Effect.gen(function* () {
        const world = { configuration: withAssets(), plant: site() };
        const out = yield* run({ ...world, loggedIn: false }, { force: true });
        expect(failed(out.outcome)).toMatchObject({ _tag: "NotLoggedIn" });
        const creating = yield* run(
          {
            ...world,
            configuration: withAssets({ script: '"name": "my-script"' }),
            loggedIn: false,
          },
          {},
        );
        expect(failed(creating.outcome)).toMatchObject({
          _tag: "ScriptCreationNeedsForce",
        });
      }),
    ));

  test("a `binding` that is no storage zone's name is an issue of the configuration, with the key's whole path", () =>
    scoped(
      Effect.gen(function* () {
        const { presented } = yield* refusal({
          configuration: withAssets({
            assets: '{ "directory": "public", "binding": "a/b" }',
          }),
          plant: site(),
        });
        expect(presented).toEqual({
          message:
            "bunny.jsonc is not a valid scripts configuration (1 issue).",
          hint: '- scripts.assets.binding: a storage zone\'s name may not hold "/" or "\\"',
        });
      }),
    ));

  test("an entry of `pullZones` whose id is 0 is an issue of the configuration, said with the entry's key", () =>
    scoped(
      Effect.gen(function* () {
        const { presented } = yield* refusal({
          configuration: withAssets({ pullZones: '[{ "id": 0 }]' }),
          plant: site(),
        });
        // The schema of the section refuses it first, in these words; the command's own check of an entry's id, which has the same words, is never reached with a 0.
        expect(presented).toEqual({
          message:
            "bunny.jsonc is not a valid scripts configuration (1 issue).",
          hint: "- scripts.pullZones[0].id: expected a positive whole number",
        });
      }),
    ));

  test.each([
    ["../outside", 'it holds ".."'],
    ["/var/www", "it starts with /"],
    ["./", "it names the project's own directory"],
    ["pub\\\\lic", 'it holds a "\\"; write "/" between directories'],
    ["C:/site", "it names a drive"],
    ["public./x", "a name in it ends with a dot or a space"],
    ["pub\\u202elic", "it holds an invisible or control character"],
  ])("a directory text that is refused by its grammar: %s", (text, what) =>
    scoped(
      Effect.gen(function* () {
        const { presented } = yield* refusal({
          configuration: withAssets({ assets: `{ "directory": "${text}" }` }),
          plant: site(),
        });
        expect(presented).toEqual({
          message: `scripts.assets.directory in bunny.jsonc must be a relative path inside the project: ${what}.`,
        });
      }),
    ));

  test("a directory that is not there, is a file, is reached through a link, or holds the script's own file", () =>
    scoped(
      Effect.gen(function* () {
        const absent = yield* refusal({ configuration: withAssets() });
        expect(absent.presented).toEqual({
          message:
            "public (scripts.assets.directory in bunny.jsonc) was not found.",
          hint: "Build the project first, or correct the path.",
        });

        const file = yield* refusal({
          configuration: withAssets(),
          plant: (project) => writeFileSync(join(project, "public"), "x"),
        });
        expect(file.presented).toEqual({
          message:
            "public (scripts.assets.directory in bunny.jsonc) is not a directory.",
        });

        const link = yield* refusal({
          configuration: withAssets({
            assets: '{ "directory": "build/public" }',
          }),
          plant: (project) => {
            site(SITE, "real/public")(project);
            symlinkSync(join(project, "real"), join(project, "build"));
          },
        });
        expect(link.presented).toEqual({
          message:
            "build/public (scripts.assets.directory in bunny.jsonc) is reached through a symbolic link: build.",
          hint: "Name the directory itself.",
        });

        const holds = yield* refusal({
          configuration: withAssets({ assets: '{ "directory": "./dist" }' }),
        });
        expect(holds.presented).toEqual({
          message:
            "scripts.assets.directory in bunny.jsonc holds the script's own file (dist/index.js).",
          hint: "Point it at a directory that holds only what is to be public.",
        });
      }),
    ));

  test("a typed file under a directory whose name holds a backslash cannot be held against the assets directory: the refusal says so, in the form of the one beside it", () =>
    scoped(
      Effect.gen(function* () {
        const out = yield* run(
          {
            configuration: withAssets(),
            plant: (project) => {
              site()(project);
              mkdirSync(join(project, "odd\\dir"), { recursive: true });
              writeFileSync(join(project, "odd\\dir", "index.js"), CODE);
            },
            typed: "odd\\dir/index.js",
            loggedIn: false,
          },
          { force: true },
        );
        const presented = present(failed(out.outcome));
        expect(presented.message).toStartWith(
          "Could not tell whether scripts.assets.directory in bunny.jsonc holds the script's own file (",
        );
        expect(presented.message).toEndWith("index.js).");
        expect(presented.hint).toBe(
          "Deploy a file whose path has no backslash, from inside the project.",
        );
      }),
    ));

  describe("the deployed file is held against the assets directory where it really is, not where its text says", () => {
    const HOLDS = {
      message: expect.stringMatching(
        /^scripts\.assets\.directory in bunny\.jsonc holds the script's own file \(.*\)\.$/,
      ),
      hint: "Point it at a directory that holds only what is to be public.",
    };
    const inDist = withAssets({ assets: '{ "directory": "dist" }' });
    /** Whether the file system the projects of these tests are on holds one entry for a name in two cases. */
    const folds = (() => {
      const probe = mkdtempSync(join(tmpdir(), "bunny-case-"));
      const found = existsSync(probe.replace(/bunny-case-/, "BUNNY-CASE-"));
      rmSync(probe, { recursive: true, force: true });
      return found;
    })();

    /** Refused before the login and with it, under `--force`: nothing is sent either way, and no file is uploaded. */
    const held = (world: World, file?: (project: string) => string) =>
      Effect.gen(function* () {
        for (const loggedIn of [false, true]) {
          let project = "";
          const out = yield* run(
            {
              ...world,
              loggedIn,
              plant: (at) => {
                project = at;
                world.plant?.(at);
              },
            },
            // The path is made once the project is planted, so the run is given a file that reads it then.
            file === undefined
              ? { force: true }
              : {
                  force: true,
                  get file() {
                    return file(project);
                  },
                },
          );
          expect(present(failed(out.outcome))).toEqual(HOLDS);
          expect(out.timeline).toEqual([]);
          expect(out.uploads).toEqual([]);
        }
      });

    test("the control: the file typed by its own path", () =>
      scoped(held({ configuration: inDist, typed: "dist/index.js" })));

    test("a typed link to a file inside the assets directory: by its text the file is in the project's directory", () =>
      scoped(
        held({
          configuration: inDist,
          plant: (project) =>
            symlinkSync(join("dist", "index.js"), join(project, "entry.js")),
          typed: "entry.js",
        }),
      ));

    test("a typed path through a directory link to the project: by its text the file is outside the project", () =>
      scoped(
        Effect.gen(function* () {
          const elsewhere = yield* temporaryDirectory("deploy-link");
          yield* held(
            {
              configuration: inDist,
              plant: (project) =>
                symlinkSync(
                  project,
                  join(elsewhere, `to-${basename(project)}`),
                ),
            },
            (project) =>
              join(elsewhere, `to-${basename(project)}`, "dist", "index.js"),
          );
        }),
      ));

    test("a typed path through a directory link inside the project", () =>
      scoped(
        held({
          configuration: inDist,
          plant: (project) =>
            symlinkSync(join(project, "dist"), join(project, "alias")),
          typed: "alias/index.js",
        }),
      ));

    test("`scripts.main` that is a link to a file inside the assets directory, with nothing typed", () =>
      scoped(
        held({
          configuration: inDist.replace(
            '"main": "dist/index.js"',
            '"main": "entry.js"',
          ),
          plant: (project) =>
            symlinkSync(join("dist", "index.js"), join(project, "entry.js")),
        }),
      ));

    // Where the file system keeps cases apart, a path in another case names nothing: the deploy fails for a file that is not there, and there is no guard to hold.
    test.skipIf(!folds)(
      "the project's directory, and the assets directory, typed in another case",
      () =>
        scoped(
          Effect.gen(function* () {
            yield* held({ configuration: inDist }, (project) =>
              join(
                dirname(project),
                basename(project).toUpperCase(),
                "dist",
                "index.js",
              ),
            );
            yield* held({ configuration: inDist, typed: "DIST/INDEX.JS" });
          }),
        ),
    );

    test("the control: a link that leads to a file outside the assets directory is deployed, and a link inside the assets directory's text that leads out of it too", () =>
      scoped(
        Effect.gen(function* () {
          const plant = (project: string) => {
            site()(project);
            mkdirSync(join(project, "src"));
            writeFileSync(join(project, "src", "worker.js"), CODE);
            symlinkSync(join("src", "worker.js"), join(project, "entry.js"));
            symlinkSync(
              join(project, "src", "worker.js"),
              join(project, "public", ".entry.js"),
            );
          };
          for (const typed of ["entry.js", "public/.entry.js"]) {
            const out = yield* run(
              { configuration: withAssets(), plant, typed, loggedIn: false },
              { force: true },
            );
            expect([typed, failed(out.outcome)]).toMatchObject([
              typed,
              { _tag: "NotLoggedIn" },
            ]);
          }
        }),
      ));
  });

  test("a typed file outside the project is compared with nothing: the directory is judged without it", () =>
    scoped(
      Effect.gen(function* () {
        const elsewhere = yield* temporaryDirectory("deploy-outside");
        writeFileSync(join(elsewhere, "index.js"), CODE);
        const out = yield* run(
          {
            configuration: withAssets({ assets: '{ "directory": "dist" }' }),
            loggedIn: false,
          },
          { force: true, file: join(elsewhere, "index.js") },
        );
        expect(failed(out.outcome)).toMatchObject({ _tag: "NotLoggedIn" });
      }),
    ));

  test("the storage address: an override that is not a loopback address, the API elsewhere with no override, and a profile that does not exist", () =>
    scoped(
      Effect.gen(function* () {
        const world = { configuration: withAssets(), plant: site() };
        const override = yield* refusal({
          ...world,
          environment: {
            BUNNYNET_STORAGE_URL:
              "https://user:CANARY-in-the-variable@storage.example/",
          },
        });
        expect(override.presented).toEqual({
          message:
            "BUNNYNET_STORAGE_URL must be http://127.0.0.1:<port> or http://[::1]:<port>, with nothing after the port.",
          hint: "Unset it to use the storage hosts.",
        });
        expect(JSON.stringify(override.stderr)).not.toContain("CANARY");

        const profile = yield* refusal({
          ...world,
          apiUrl: "http://127.0.0.1:1",
        });
        expect(profile.presented).toEqual({
          message:
            "Assets cannot be deployed while the API address is not the default (set by the profile).",
          hint: "Deploy with the default API address.",
        });
        const variable = yield* refusal({
          ...world,
          apiUrl: "http://127.0.0.1:1",
          environment: { BUNNYNET_API_URL: "http://127.0.0.1:1" },
        });
        expect(variable.presented.message).toBe(
          "Assets cannot be deployed while the API address is not the default (set by BUNNYNET_API_URL).",
        );

        const missing = yield* refusal({ ...world, profileMissing: "ghost" });
        expect(missing.presented).toEqual({
          message: 'Profile "ghost" not found.',
          hint: 'Run "bunny config profile list" to see your profiles.',
        });
      }),
    ));

  test("a file that cannot take a pull zone's id: unwritable, or a comment where the entry would go; nothing was created", () =>
    scoped(
      Effect.gen(function* () {
        // Not with a script to create: that one is refused first for its id, which goes to the same file.
        const unwritable = yield* run(
          {
            configuration: withAssets(),
            plant: site(),
            unwritable: "EACCES",
            loggedIn: false,
          },
          { force: true },
        );
        expect(unwritable.timeline).toEqual([]);
        expect(present(failed(unwritable.outcome))).toEqual({
          message:
            "bunny.jsonc cannot take a pull zone's id (EACCES); nothing was created.",
          hint: "Make the file writable, or list a pull zone by its id in scripts.pullZones.",
        });

        const commented = yield* run(
          {
            configuration: withAssets().replace(
              '{ "directory": "public" }',
              '{ "directory": "public" } // what is served',
            ),
            plant: site(),
            loggedIn: false,
          },
          { force: true },
        );
        expect(present(failed(commented.outcome))).toEqual({
          message:
            "bunny.jsonc cannot take a pull zone's id (a comment is where it would go); nothing was created.",
          hint: "Move the comment that follows the last key of the scripts section, or list a pull zone by its id in scripts.pullZones.",
        });

        const named = yield* run(
          {
            configuration: withAssets({
              pullZones: '[{ "name": "second" }]',
            }),
            plant: site(),
            unwritable: "EROFS",
            loggedIn: false,
          },
          { force: true },
        );
        expect(failed(named.outcome)).toMatchObject({
          _tag: "PullZoneNotRecordable",
          path: "bunny.jsonc",
          reason: { kind: "unavailable", code: "EROFS" },
        });

        // The same comment in a run that creates the script refuses nothing: the zone there is the script's linked one, which the deploy does not create, and its failure is kept for a warning.
        const creating = yield* run(
          {
            configuration: withAssets({
              script: '"name": "my-script"',
            }).replace(
              '{ "directory": "public" }',
              '{ "directory": "public" } // what is served',
            ),
            plant: site(),
            loggedIn: false,
          },
          { force: true },
        );
        expect(failed(creating.outcome)).toMatchObject({ _tag: "NotLoggedIn" });
      }),
    ));

  test("a file whose every zone has an id needs no write, and is not asked writable", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: withAssets({
              pullZones: `[{ "id": ${IDS.alphaZone} }]`,
            }),
            plant: site(),
            unwritable: "EACCES",
            loggedIn: false,
          },
          { force: true },
        );
        expect(failed(ran.outcome)).toMatchObject({ _tag: "NotLoggedIn" });
      }),
    ));
});

describe("the line that says where storage requests go", () => {
  const world = { configuration: withAssets(), plant: site() };

  test("with the override in effect: once, before the login, as the parsed origin and never the variable's text", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            ...world,
            loggedIn: false,
            environment: { BUNNYNET_STORAGE_URL: "HTTP://127.0.0.1:8787" },
          },
          { force: true, output: "json" },
        );
        expect(failed(ran.outcome)).toMatchObject({ _tag: "NotLoggedIn" });
        expect(ran.stderr).toEqual([
          "info: Storage requests go to http://127.0.0.1:8787 (BUNNYNET_STORAGE_URL).",
        ]);
      }),
    ));

  test("without it, or with it empty: no such line", () =>
    scoped(
      Effect.gen(function* () {
        for (const environment of [{}, { BUNNYNET_STORAGE_URL: "" }]) {
          const ran = yield* run({ ...world, environment }, { force: true });
          expect(Either.isRight(ran.outcome)).toBe(true);
          expect(
            ran.stderr.filter((line) => line.includes("Storage requests")),
          ).toEqual([]);
        }
      }),
    ));

  test("a deploy without assets prints none, whatever the variable holds", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: CONFIGURED,
            environment: { BUNNYNET_STORAGE_URL: "http://127.0.0.1:8787" },
          },
          {},
        );
        expect(Either.isRight(ran.outcome)).toBe(true);
        expect(ran.stderr.join("\n")).not.toContain("Storage requests");
      }),
    ));
});

describe("a deploy with assets: the reads, and what each failure of them says", () => {
  test("the script the file names does not exist: said with the file that names it, before anything of the assets is read", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: withAssets({ script: `"id": ${IDS.missing}` }),
            plant: site(),
          },
          { force: true },
        );
        expect(failed(ran.outcome)).toMatchObject({
          _tag: "ConfiguredScriptNotFound",
          path: "bunny.jsonc",
        });
        expect(ran.timeline).toEqual([]);
      }),
    ));

  test("an entry whose zone is gone: the entry is named, with what to do, and the API's status is kept", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: withAssets({
              pullZones: `[{ "id": ${IDS.alphaZone} }, { "id": 2999 }]`,
            }),
            plant: site(),
          },
          { force: true },
        );
        const failure = failed(ran.outcome);
        expect(failure).toMatchObject({
          _tag: "EntryFailed",
          index: Option.some(1),
        });
        expect(present(failure)).toEqual({
          message:
            "Pull zone 2999 (scripts.pullZones[1] in bunny.jsonc) was not found.",
          hint: "Remove the entry, or correct its id.",
          status: 404,
        });
        expect(writes(ran.timeline)).toEqual([]);
      }),
    ));

  test("an entry's name beside its id is a label: not sent, not compared, and said when the API's name differs", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: withAssets({
              pullZones: `[{ "id": ${IDS.alphaZone}, "name": "my label" }, { "id": ${IDS.strayZone}, "name": "stray-zone" }]`,
            }),
            plant: site(),
          },
          { force: true },
        );
        const result = Either.getOrThrow(ran.outcome);
        expect(result.pullZones?.map((zone) => zone.name)).toEqual([
          "alpha-zone",
          "stray-zone",
        ]);
        expect(ran.stderr.filter((line) => line.startsWith("warn: "))).toEqual([
          `warn: scripts.pullZones[0] names pull zone ${IDS.alphaZone} "my label"; the API calls it "alpha-zone".`,
        ]);
        expect(
          ran.timeline.filter((line) => line.startsWith("pull-zone find")),
        ).toEqual([]);
      }),
    ));

  test("a zone marked for another script is refused with --force too, before anything of it is listed; so is a marker that cannot be read", () =>
    scoped(
      Effect.gen(function* () {
        const marked = (marker: number | string) =>
          run(
            {
              configuration: withAssets({ assets: BOUND_ASSETS }),
              plant: site(),
              storage: storageWith(BOUND, { "theirs.txt": "x\n" }, marker),
            },
            { force: true },
          );
        const another = yield* marked(IDS.beta);
        expect(present(failed(another.outcome))).toEqual({
          message: `Storage zone "${BOUND}" holds the assets of another script.`,
          hint: "Set scripts.assets.binding in bunny.jsonc to another name. If the zone is meant for this script, delete .bunny/assets.json from it.",
        });
        // With another script's id typed, the sentence says the zone is marked for a script that is not the typed one, and no more: it is true of a zone marked for the file's script and of one marked for a third, and the hint does not offer to delete the marker.
        const typedSentence = {
          message: `Storage zone "${BOUND}" is marked for a script other than ${IDS.gamma}, the id given.`,
          hint: "Deploy without that id: the storage zone a project names serves one script.",
        };
        const typed = yield* run(
          {
            configuration: withAssets({ assets: BOUND_ASSETS }),
            plant: site(),
            storage: storageWith(BOUND, { "theirs.txt": "x\n" }, IDS.alpha),
          },
          { force: true, id: IDS.gamma },
        );
        expect(present(failed(typed.outcome))).toEqual(typedSentence);
        const third = yield* run(
          {
            configuration: withAssets({ assets: BOUND_ASSETS }),
            plant: site(),
            storage: storageWith(BOUND, { "theirs.txt": "x\n" }, IDS.beta),
          },
          { force: true, id: IDS.gamma },
        );
        expect(present(failed(third.outcome))).toEqual(typedSentence);
        // The control: the zone marked for the typed script is the typed script's, and is synced.
        const theirs = yield* run(
          {
            configuration: withAssets({
              assets: BOUND_ASSETS,
              pullZones: `[{ "id": ${IDS.alphaZone} }]`,
            }),
            plant: site(),
            storage: storageWith(BOUND, { "theirs.txt": "x\n" }, IDS.gamma),
          },
          { force: true, id: IDS.gamma },
        );
        expect(Either.getOrThrow(theirs.outcome).assets).toMatchObject({
          synced: true,
          uploaded: 10,
          removed: 1,
        });
        // The file's own id typed: the script is the project's, and the zone is another script's as with nothing typed.
        const own = yield* run(
          {
            configuration: withAssets({ assets: BOUND_ASSETS }),
            plant: site(),
            storage: storageWith(BOUND, { "theirs.txt": "x\n" }, IDS.beta),
          },
          { force: true, id: IDS.alpha },
        );
        expect(present(failed(own.outcome))).toEqual(
          present(failed(another.outcome)),
        );
        const unreadable = yield* marked("{}\n");
        expect(present(failed(unreadable.outcome))).toEqual({
          message: `Storage zone "${BOUND}" has a marker (.bunny/assets.json) that could not be read.`,
          hint: "If the zone is meant for this script, delete that file from it.",
        });
        for (const ran of [another, typed, third, own, unreadable]) {
          expect(ran.timeline).not.toContain("storage list");
          expect(writes(ran.timeline)).toEqual([]);
        }
      }),
    ));

  test("a typed id with `binding` set: the project's zone is marked for the project's script, and the deploy is refused", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: withAssets({ assets: BOUND_ASSETS }),
            plant: site(),
            storage: storageWith(BOUND, {}, IDS.alpha),
          },
          { force: true, id: IDS.gamma },
        );
        const failure = failed(ran.outcome);
        expect(failure).toMatchObject({
          _tag: "AssetsPlanFailed",
          typedId: Option.some(IDS.gamma),
          cause: { _tag: "ZoneMarkedForAnother" },
        });
        expect(present(failure).message).toBe(
          `Storage zone "${BOUND}" is marked for a script other than ${IDS.gamma}, the id given.`,
        );
      }),
    ));

  test("a typed id with `binding` left out: a zone derived from the typed script's name, and the listed zones are made to run the typed script", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: withAssets({
              pullZones: `[{ "id": ${IDS.alphaZone} }]`,
            }),
            plant: site(),
          },
          { force: true, id: IDS.gamma },
        );
        const result = Either.getOrThrow(ran.outcome);
        expect(result.storageZone?.name).toBe(`sz-${ACCOUNT}-gamma-bare`);
        expect(ran.stderr).toContain(
          `success: Pull zone ${IDS.alphaZone}: rule 404 added (script ${IDS.gamma}).`,
        );
      }),
    ));

  test("a script's name that gives no zone name: the key to set is named", () => {
    expect(
      present({
        _tag: "AssetsNameNotDerived",
        what: "storage zone",
        script: "日本語",
        path: "bunny.jsonc",
      }),
    ).toEqual({
      message:
        'No storage zone name can be made from the script\'s name "日本語".',
      hint: "Set scripts.assets.binding in bunny.jsonc.",
    });
    expect(
      present({
        _tag: "AssetsNameNotDerived",
        what: "pull zone",
        script: "日本語",
        path: "bunny.jsonc",
      }),
    ).toEqual({
      message:
        'No pull zone name can be made from the script\'s name "日本語".',
      hint: "Add an entry with a name to scripts.pullZones in bunny.jsonc.",
    });
  });
});

describe("a deploy with assets: a storage zone this deploy created, while storage refuses its password", () => {
  const CREATED_ZONE = Either.getOrThrow(zoneNameFrom(DERIVED));
  const WAITING_LINE = `info: Storage zone "${DERIVED}" does not accept its password yet. Trying again for up to 31s.`;
  const waitingLabel = (attempt: number) =>
    `Waiting for the storage zone to accept its password (attempt ${attempt}/10)...`;
  /** A first deploy: the storage zone is created by the run. */
  const FIRST: World = { configuration: withAssets(), plant: site() };
  const refusal = new ZonePasswordRefused({ zone: CREATED_ZONE });

  type Ran = Effect.Effect.Success<ReturnType<typeof run>>;

  /** Under the test clock: time moves only when the test moves it. */
  const clocked = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
    scoped(Effect.provide(effect, TestContext.TestContext));

  /** How a run ended, in a few words, for a failure of the helper below. */
  const endingOf = (exit: Exit.Exit<Ran, unknown>): string => {
    if (Exit.isFailure(exit)) return Cause.pretty(exit.cause);
    return Either.match(exit.value.outcome, {
      onLeft: (failure) => `it failed: ${present(failure).message}`,
      onRight: () => "it succeeded",
    });
  };

  /** How many steps of a real 1 ms timer the helper below takes at most: far more than a deploy in memory needs to reach its first wait. */
  const STEPS = 2000;

  /**
   * Wait until the run is asleep on the test clock, or has ended. The
   * deploy reads files with real promises before it sleeps, and
   * `TestClock.adjust` does not wait for those: so this steps with a real
   * timer, which lets them settle, and its bound is counted in steps,
   * since a timeout never fires under the test clock.
   */
  const settled = (fiber: Fiber.RuntimeFiber<Ran, unknown>) =>
    Effect.gen(function* () {
      for (let step = 0; step < STEPS; step += 1) {
        if (Option.isSome(yield* Fiber.poll(fiber))) return "ended" as const;
        if (Chunk.isNonEmpty(yield* TestClock.sleeps())) {
          return "asleep" as const;
        }
        yield* Effect.promise(
          () => new Promise<void>((resolve) => setTimeout(resolve, 1)),
        );
      }
      return yield* Effect.dieMessage(
        `the deploy neither slept nor ended within ${STEPS} steps`,
      );
    });

  /** Wait until the run is asleep on the test clock; a run that ends first fails the test, saying how it ended. */
  const asleep = (fiber: Fiber.RuntimeFiber<Ran, unknown>) =>
    Effect.gen(function* () {
      if ((yield* settled(fiber)) === "asleep") return;
      const exit = yield* Fiber.await(fiber);
      return yield* Effect.dieMessage(
        `the deploy ended without waiting: ${endingOf(exit)}`,
      );
    });

  /** Wait until the run has ended, and give what it gave; a run that sleeps first fails the test. */
  const ended = (fiber: Fiber.RuntimeFiber<Ran, unknown>) =>
    Effect.gen(function* () {
      if ((yield* settled(fiber)) === "asleep") {
        return yield* Effect.dieMessage("the deploy waited");
      }
      return yield* Fiber.join(fiber);
    });

  const markerReads = (timeline: ReadonlyArray<string>) =>
    timeline.filter((line) => line === "marker read").length;

  /** The steps that started and did not end. */
  const stillRunning = (
    events: ReadonlyArray<{ readonly event: string }>,
  ): number =>
    events.filter((step) => step.event === "started").length -
    events.filter((step) => step.event === "ended").length;

  for (const format of ["text", "json"] as const) {
    test(
      `a storage zone this deploy created refuses its password once, then accepts it (${format}): the step of the reading ends, the line is printed with no step running, a step of waiting holds until the plan is made, and the deploy is otherwise the one with no refusal`,
      () =>
        clocked(
          Effect.gen(function* () {
            const fiber = yield* Effect.fork(
              run(
                {
                  ...FIRST,
                  arrange: ({ stored }) => {
                    stored.faults.push({
                      operation: "readMarker",
                      failure: refusal,
                      times: 1,
                    });
                  },
                },
                { force: true, output: format },
              ),
            );
            yield* asleep(fiber);
            yield* TestClock.adjust("1 second");
            const ran = yield* ended(fiber);
            const control = yield* ended(
              yield* Effect.fork(run(FIRST, { force: true, output: format })),
            );
            expect(Either.isRight(ran.outcome)).toBe(true);
            expect(ran.outcome).toEqual(control.outcome);
            // The line on stderr once, and stdout as with no refusal: under JSON the document alone, which the bridge prints from the outcome.
            expect(ran.stderr.filter((line) => line === WAITING_LINE)).toEqual([
              WAITING_LINE,
            ]);
            expect(ran.stderr.filter((line) => line !== WAITING_LINE)).toEqual([
              ...control.stderr,
            ]);
            expect(ran.stdout).toEqual([...control.stdout]);
            expect(markerReads(ran.timeline)).toBe(2);
            // From the reading to the upload: no step runs when the line is printed, and the step of waiting ends before the upload's starts.
            const from = ran.sequence.indexOf("started Reading assets...");
            const to = ran.sequence.indexOf("started Uploading assets...");
            expect(ran.sequence.slice(from, to + 1)).toEqual([
              "started Reading assets...",
              "ended Reading assets...",
              WAITING_LINE,
              `started ${waitingLabel(2)}`,
              `ended ${waitingLabel(2)}`,
              "started Uploading assets...",
            ]);
            // And the whole run is the control's, with the wait in its place.
            const reading = control.sequence.indexOf("ended Reading assets...");
            expect(ran.sequence).toEqual([
              ...control.sequence.slice(0, reading + 1),
              WAITING_LINE,
              `started ${waitingLabel(2)}`,
              `ended ${waitingLabel(2)}`,
              ...control.sequence.slice(reading + 1),
            ]);
            expect(stillRunning(ran.steps)).toBe(0);
          }),
        ),
      20_000,
    );
  }

  test(
    "refused at every attempt: ten reads over nine waits, the line once, then the refusal with the hint to deploy again; nothing uploaded and no pull zone or code touched",
    () =>
      clocked(
        Effect.gen(function* () {
          const fiber = yield* Effect.fork(
            run(
              {
                ...FIRST,
                arrange: ({ stored }) => {
                  stored.faults.push({
                    operation: "readMarker",
                    failure: refusal,
                  });
                },
              },
              { force: true },
            ),
          );
          for (const seconds of [1, 2, 4, 4, 4, 4, 4, 4, 4]) {
            yield* asleep(fiber);
            yield* TestClock.adjust(`${seconds} seconds`);
          }
          const ran = yield* ended(fiber);
          const failure = failed(ran.outcome);
          expect(present(failure)).toEqual({
            message: `Storage zone "${DERIVED}" refused its password.`,
            hint: "Deploy again: a zone of that name is found and used.",
          });
          expect(ran.stderr.filter((line) => line === WAITING_LINE)).toEqual([
            WAITING_LINE,
          ]);
          expect(markerReads(ran.timeline)).toBe(10);
          expect(writes(ran.timeline)).toEqual([`storage-zone add ${DERIVED}`]);
          expect(ran.uploads).toEqual([]);
          expect(ran.published).toEqual([]);
          // One step of waiting, started at the first wait and relabelled at each later one.
          expect(
            ran.steps
              .filter(
                (step) =>
                  step.event !== "ended" && step.label.startsWith("Waiting "),
              )
              .map((step) => `${step.event} ${step.label}`),
          ).toEqual([
            `started ${waitingLabel(2)}`,
            ...[3, 4, 5, 6, 7, 8, 9, 10].map(
              (attempt) => `relabelled ${waitingLabel(attempt)}`,
            ),
          ]);
          expect(stillRunning(ran.steps)).toBe(0);
        }),
      ),
    20_000,
  );

  test(
    "a zone that existed before the run and refuses its password fails at once: one read, no line of waiting, and no hint",
    () =>
      clocked(
        Effect.gen(function* () {
          const ran = yield* ended(
            yield* Effect.fork(
              run(
                {
                  configuration: withAssets({ assets: BOUND_ASSETS }),
                  plant: site(),
                  storage: storageWith(BOUND, {}, IDS.alpha),
                  arrange: ({ stored }) => {
                    stored.faults.push({
                      operation: "readMarker",
                      failure: new ZonePasswordRefused({
                        zone: Either.getOrThrow(zoneNameFrom(BOUND)),
                      }),
                    });
                  },
                },
                { force: true },
              ),
            ),
          );
          expect(present(failed(ran.outcome))).toEqual({
            message: `Storage zone "${BOUND}" refused its password.`,
          });
          expect(markerReads(ran.timeline)).toBe(1);
          expect(ran.stderr.join("\n")).not.toContain("does not accept");
          expect(ran.steps.map((step) => step.label)).not.toContain(
            waitingLabel(2),
          );
        }),
      ),
    20_000,
  );

  test(
    "a 500 on the marker's read of a zone this run created fails at once, with the hint to deploy again",
    () =>
      clocked(
        Effect.gen(function* () {
          const ran = yield* ended(
            yield* Effect.fork(
              run(
                {
                  ...FIRST,
                  arrange: ({ stored }) => {
                    stored.faults.push({
                      operation: "readMarker",
                      failure: new StorageRefused({ status: 500 }),
                    });
                  },
                },
                { force: true },
              ),
            ),
          );
          expect(present(failed(ran.outcome))).toEqual({
            message: `Storage answered 500 for zone "${DERIVED}".`,
            hint: "Deploy again: a zone of that name is found and used.",
          });
          expect(markerReads(ran.timeline)).toBe(1);
          expect(ran.stderr).not.toContain(WAITING_LINE);
          expect(stillRunning(ran.steps)).toBe(0);
        }),
      ),
    20_000,
  );

  test("an interrupt while the reading step is being started still ends that step: the step's scope is a child of the plan's, not one of its own", () =>
    scoped(
      Effect.gen(function* () {
        const base = recordingProgress();
        const started = yield* Deferred.make<void>();
        // The reading step is registered, then its start never returns: the run is held before anything else can end the step.
        const recording: RecordingProgress = {
          ...base,
          progress: {
            start: (label) =>
              label === "Reading assets..."
                ? Effect.zipLeft(
                    base.progress.start(label),
                    Effect.zipRight(
                      Deferred.succeed(started, undefined),
                      Effect.never,
                    ),
                  )
                : base.progress.start(label),
          },
        };
        const fiber = yield* Effect.fork(
          run({ ...FIRST, recording }, { force: true }),
        );
        yield* Deferred.await(started);
        const exit = yield* Fiber.interrupt(fiber);
        expect(Exit.isFailure(exit) && Cause.isInterrupted(exit.cause)).toBe(
          true,
        );
        expect(base.running()).toBe(0);
        expect(base.events().slice(-2)).toEqual([
          { event: "started", label: "Reading assets..." },
          { event: "ended", label: "Reading assets..." },
        ]);
      }),
    ));

  test(
    "interrupted during the third wait: the run ends interrupted, and nothing more is read or written, nor any step left running, however long after",
    () =>
      clocked(
        Effect.gen(function* () {
          const recording = recordingProgress();
          let timeline: ReadonlyArray<string> = [];
          const fiber = yield* Effect.fork(
            run(
              {
                ...FIRST,
                recording,
                arrange: (ports) => {
                  timeline = ports.timeline;
                  ports.stored.faults.push({
                    operation: "readMarker",
                    failure: refusal,
                  });
                },
              },
              { force: true },
            ),
          );
          yield* asleep(fiber);
          yield* TestClock.adjust("1 second");
          yield* asleep(fiber);
          yield* TestClock.adjust("2 seconds");
          yield* asleep(fiber);
          expect(markerReads(timeline)).toBe(3);
          const exit = yield* Fiber.interrupt(fiber);
          expect(Exit.isFailure(exit) && Cause.isInterrupted(exit.cause)).toBe(
            true,
          );
          yield* TestClock.adjust("1 minute");
          expect(markerReads(timeline)).toBe(3);
          expect(timeline).not.toContain("marker write");
          expect(writes(timeline)).toEqual([`storage-zone add ${DERIVED}`]);
          expect(recording.running()).toBe(0);
          expect(recording.events().at(-1)).toEqual({
            event: "ended",
            label: waitingLabel(4),
          });
        }),
      ),
    20_000,
  );
});

describe("how the failures of a deploy with assets read: the rows no run above reaches", () => {
  const zone = Either.getOrThrow(zoneNameFrom("my-assets"));
  const path = Either.getOrThrow(assetPathFrom("img/logo.svg"));
  /** `created` is whether the run created the zone: given every time, since the hint of a storage failure turns on it. */
  const planFailed = (cause: unknown, created: boolean) =>
    present({
      _tag: "AssetsPlanFailed",
      directory: "public",
      zone,
      path: "bunny.jsonc",
      typedId: Option.none(),
      created,
      cause,
    });
  const FOUND_AGAIN = "Deploy again: a zone of that name is found and used.";

  test("a sync that stopped on a stored name it cannot handle keeps the hint of its cause, after its own", () => {
    expect(
      present({
        _tag: "AssetsSyncFailed",
        zone,
        cause: {
          _tag: "SyncStopped",
          accepted: [],
          cause: new StoredNameRefused({
            directory: Option.none(),
            name: shownName("a\\b"),
          }),
        },
      }),
    ).toEqual({
      message:
        'The assets were not synced: Storage zone "my-assets" holds a name the sync cannot handle, in its root: "a\\\\b".',
      hint: "Deploy again: only what differs is uploaded. Remove it from the zone.",
    });
  });

  test("a sync no longer consented to: each reason has its words, and two are joined", () => {
    const notConsented = (reasons: ReadonlyArray<string>) =>
      present({
        _tag: "AssetsSyncFailed",
        zone,
        cause: { _tag: "SyncNotConsented", reasons },
      });
    expect(notConsented(["removes-everything"])).toEqual({
      message:
        'Storage zone "my-assets" is not as it was when the deploy was confirmed: the sync would remove every file and upload none.',
      hint: "Deploy again.",
    });
    expect(
      notConsented(["unmarked-zone-with-files", "removes-everything"]).message,
    ).toBe(
      'Storage zone "my-assets" is not as it was when the deploy was confirmed: it is not marked for this script and holds files; the sync would remove every file and upload none.',
    );
  });

  test("a count agrees with what it counts: one file is not uploaded, two files are", () => {
    const notUploaded = (failed: number, planned: number) =>
      present({ _tag: "AssetsNotUploaded", failed, planned }).message;
    expect(notUploaded(1, 1)).toBe(
      "1 of 1 file was not uploaded; nothing was removed.",
    );
    expect(notUploaded(1, 5)).toBe(
      "1 of 5 files was not uploaded; nothing was removed.",
    );
    expect(notUploaded(2, 5)).toBe(
      "2 of 5 files were not uploaded; nothing was removed.",
    );
    const notVerified = (count: number) =>
      present({ _tag: "AssetsNotVerified", zone, count }).message;
    expect(notVerified(1)).toBe(
      '1 uploaded file is not in storage zone "my-assets" as sent; nothing was removed.',
    );
    expect(notVerified(3)).toBe(
      '3 uploaded files are not in storage zone "my-assets" as sent; nothing was removed.',
    );
  });

  test("a storage zone the API answered that cannot be used", () => {
    const unusable = (missing: string) =>
      present({
        _tag: "StorageZoneUnusable",
        zone,
        missing,
        path: "../bunny.jsonc",
      });
    expect(unusable("password")).toEqual({
      message:
        'Storage zone "my-assets" could not be used: the API answered it without its password.',
      hint: "Set scripts.assets.binding in ../bunny.jsonc to another name.",
    });
    expect(unusable("deleted").message).toBe(
      'Storage zone "my-assets" is deleted.',
    );
  });

  test("each failure of the walk names the directory and the shown path", () => {
    expect(planFailed(new AssetsTooMany(), false).message).toBe(
      "public holds more than 10000 files.",
    );
    expect(
      planFailed(new AssetLinkRefused({ path: Option.some(path) }), false),
    ).toEqual({
      message: '"public/img/logo.svg" is a symbolic link.',
      hint: "Assets are not followed through links.",
    });
    expect(
      planFailed(new AssetLinkRefused({ path: Option.none() }), false).message,
    ).toBe("public is a symbolic link.");
    expect(planFailed(new AssetNotAFile({ path }), false).message).toBe(
      '"public/img/logo.svg" is not a file.',
    );
    expect(
      planFailed(
        new AssetsUnreadable({ path: Option.some(path), code: "EACCES" }),
        false,
      ).message,
    ).toBe('"public/img/logo.svg" could not be read (EACCES).');
    expect(
      planFailed(
        new AssetNameRefused({
          directory: Option.none(),
          name: shownName("a\u{202e}b"),
        }),
        false,
      ).message,
    ).toBe('"a\\u{202e}b" in public has a name storage cannot hold.');
  });

  test("on a zone this run created, a failure of the walk or of the marker reads as on any zone: deploying again meets the same directory and the same marker", () => {
    expect(
      planFailed(new AssetLinkRefused({ path: Option.some(path) }), true),
    ).toEqual({
      message: '"public/img/logo.svg" is a symbolic link.',
      hint: "Assets are not followed through links.",
    });
    expect(planFailed(new ZoneMarkerUnreadable({ zone }), true)).toEqual({
      message:
        'Storage zone "my-assets" has a marker (.bunny/assets.json) that could not be read.',
      hint: "If the zone is meant for this script, delete that file from it.",
    });
    expect(planFailed(new ZoneMarkedForAnother({ zone }), true)).toEqual({
      message: 'Storage zone "my-assets" holds the assets of another script.',
      hint: "Set scripts.assets.binding in bunny.jsonc to another name. If the zone is meant for this script, delete .bunny/assets.json from it.",
    });
  });

  test("each failure of storage names the zone and says no more than its own fields; on a zone this run created, the four that deploying again gets past add that hint, and the others read as on any zone", () => {
    type Presented = { readonly message: string; readonly hint?: string };
    /** A cause, how it reads on a zone that existed, and how on a zone this run created. */
    const rows: ReadonlyArray<readonly [unknown, Presented, Presented]> = [
      [
        new ZonePasswordRefused({ zone }),
        { message: 'Storage zone "my-assets" refused its password.' },
        {
          message: 'Storage zone "my-assets" refused its password.',
          hint: FOUND_AGAIN,
        },
      ],
      [
        new StorageRefused({ status: 502 }),
        { message: 'Storage answered 502 for zone "my-assets".' },
        {
          message: 'Storage answered 502 for zone "my-assets".',
          hint: FOUND_AGAIN,
        },
      ],
      [
        new StorageUnreachable({ code: "ECONNREFUSED" }),
        {
          message:
            'Storage could not be reached for zone "my-assets" (ECONNREFUSED).',
        },
        {
          message:
            'Storage could not be reached for zone "my-assets" (ECONNREFUSED).',
          hint: FOUND_AGAIN,
        },
      ],
      [
        new StorageAnswerUnread(),
        {
          message: 'Storage\'s answer for zone "my-assets" could not be read.',
        },
        {
          message: 'Storage\'s answer for zone "my-assets" could not be read.',
          hint: FOUND_AGAIN,
        },
      ],
      // Deploying again meets the same zone and the same failure.
      ...[
        [
          new StorageRegionUnsupported({
            region: Option.getOrThrow(regionCodeFrom("zz")),
          }),
          {
            message:
              'Storage zone "my-assets" is in a region this version cannot reach (zz).',
          },
        ] as const,
        [
          new StoredListingTooLarge(),
          {
            message:
              'Storage zone "my-assets" holds more files or directories than a sync can list.',
          },
        ] as const,
        // Their own remedy, whoever created the zone.
        [
          new StoredNameRefused({
            directory: Option.none(),
            name: shownName("a\\b"),
          }),
          {
            message:
              'Storage zone "my-assets" holds a name the sync cannot handle, in its root: "a\\\\b".',
            hint: "Remove it from the zone.",
          },
        ] as const,
        [
          new StoredNameRefused({
            directory: Option.some(path),
            name: shownName("x"),
          }),
          {
            message:
              'Storage zone "my-assets" holds a name the sync cannot handle, in "img/logo.svg": "x".',
            hint: "Remove it from the zone.",
          },
        ] as const,
        [
          new StorageEndpointRefused({ reason: { kind: "override-refused" } }),
          {
            message:
              "BUNNYNET_STORAGE_URL must be http://127.0.0.1:<port> or http://[::1]:<port>, with nothing after the port.",
            hint: "Unset it to use the storage hosts.",
          },
        ] as const,
      ].map(([cause, same]) => [cause, same, same] as const),
    ];
    for (const [cause, existed, created] of rows) {
      expect(planFailed(cause, false)).toEqual(existed);
      expect(planFailed(cause, true)).toEqual(created);
    }
  });

  test("a listed zone that cannot be set up: each reason has its words, and a failure of the API keeps its presentation", () => {
    const entry = (cause: unknown, index: Option.Option<number>) =>
      present({
        _tag: "EntryFailed",
        index,
        id: 4242,
        path: "bunny.jsonc",
        cause,
      });
    const named = "Pull zone 4242 (scripts.pullZones[0] in bunny.jsonc)";
    expect(
      entry(new PullZoneUnread({ missing: "hostname" }), Option.some(0)),
    ).toEqual({
      message: `${named} could not be set up: its hostname is missing.`,
    });
    expect(entry(new RuleUnreadable({ kind: "404" }), Option.some(0))).toEqual({
      message: `${named} could not be set up: one of its edge rules could not be read.`,
    });
    expect(entry(new RuleReadOnly({ kind: "POST" }), Option.some(0))).toEqual({
      message: `${named} could not be set up: an edge rule that would change is read-only.`,
    });
    expect(
      entry(
        new ApiRejected({
          operation: "x",
          status: 401,
          message: "Unauthorized.",
        }),
        Option.some(0),
      ),
    ).toEqual({
      message: `${named} could not be read: Unauthorized.`,
      status: 401,
    });
    expect(
      entry(new PullZoneUnread({ missing: "name" }), Option.none()).message,
    ).toBe(
      "Pull zone 4242 (linked to the new script) could not be set up: its name is missing.",
    );
  });

  test("a storage zone created and not read: each form of it", () => {
    const unread = (id: Option.Option<number>, cause: Option.Option<unknown>) =>
      present({ _tag: "StorageZoneCreatedUnread", zone, id, cause });
    const again = "Deploy again: a zone of that name is found and used.";
    expect(unread(Option.none(), Option.none())).toEqual({
      message:
        'Storage zone "my-assets" was created, and the API\'s answer did not say which zone it is.',
      hint: again,
    });
    // The context's own failure has its own sentence, and no status.
    expect(
      unread(
        Option.some(7),
        Option.some(
          new StorageZoneUnread({ zone: Option.some(zone), missing: "region" }),
        ),
      ),
    ).toEqual({
      message:
        'Storage zone "my-assets" was created, and could not be read afterwards: the API answered it without its region.',
      hint: again,
    });
    expect(
      unread(
        Option.some(7),
        Option.some(
          new ApiRejected({ operation: "x", status: 403, message: "No." }),
        ),
      ),
    ).toEqual({
      message:
        'Storage zone "my-assets" was created, and could not be read afterwards: No.',
      hint: again,
      status: 403,
    });
  });

  test("a pull zone created and read as one this context cannot use: the context's own words, and no status", () => {
    const stopped = (cause: unknown) =>
      present({
        _tag: "AssetsStopped",
        zonesDone: [],
        zone: { id: Option.none(), name: "second" },
        path: "bunny.jsonc",
        cause,
      });
    const hint =
      "Find it on the dashboard and add its id to scripts.pullZones in bunny.jsonc.";
    expect(
      stopped(
        new PullZoneCreatedUnread({
          zone: Option.getOrThrow(pullZoneNameFrom("second")),
          cause: Option.some(new PullZoneUnread({ missing: "hostname" })),
        }),
      ),
    ).toEqual({
      message:
        'Pull zone "second" was created, and could not be read afterwards: its hostname is missing.',
      hint,
    });
    expect(
      stopped(
        new PullZoneCreatedUnread({
          zone: Option.getOrThrow(pullZoneNameFrom("second")),
          cause: Option.some(new RuleUnreadable({ kind: "POST" })),
        }),
      ).message,
    ).toBe(
      'Pull zone "second" was created, and could not be read afterwards: one of its edge rules could not be read.',
    );
    expect(
      stopped(
        new PullZoneCreatedUnread({
          zone: Option.getOrThrow(pullZoneNameFrom("second")),
          cause: Option.some(
            new ApiRejected({ operation: "x", status: 500, message: "Oops." }),
          ),
        }),
      ),
    ).toEqual({
      message:
        'Pull zone "second" was created, and could not be read afterwards: Oops.',
      hint,
      status: 500,
    });
    // Nothing was sent: no name is to blame, and no hint says so.
    expect(stopped(new NotLoggedIn())).toEqual({
      message: 'Pull zone "second" was not created: Not logged in.',
      hint: 'Run "bunny login" to authenticate.',
    });
    expect(stopped(new RuleReadOnly({ kind: "404" })).message).toBe(
      'Pull zone "second" could not be set up: an edge rule that would change is read-only.',
    );
  });

  test("why an upload failed, in a few words and without the zone's name", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            configuration: withAssets({
              assets: BOUND_ASSETS,
              pullZones: `[{ "id": ${IDS.alphaZone} }]`,
            }),
            plant: site({ "a.txt": "a\n", "b.txt": "b\n", "c.txt": "c\n" }),
            storage: storageWith(BOUND, {}, IDS.alpha),
            arrange: ({ stored }) => {
              const failures = {
                "a.txt": new StorageAnswerUnread(),
                "b.txt": new StoredListingTooLarge(),
              };
              for (const [at, failure] of Object.entries(failures)) {
                stored.faults.push({ operation: "upload", path: at, failure });
              }
            },
          },
          { force: true },
        );
        expect(ran.stderr.filter((line) => line.startsWith("dim: "))).toEqual([
          'dim: "a.txt": storage\'s answer could not be read',
          'dim: "b.txt": the zone holds more than a sync can list',
        ]);
        expect(
          ran.stderr.filter((line) => line.startsWith("dim: ")).join("\n"),
        ).not.toContain(BOUND);
      }),
    ));

  test("why an upload failed, for a file that went away or may no longer be read after the directory was walked", () =>
    scoped(
      Effect.gen(function* () {
        const project = inMemory({ "a.txt": "a\n", "b.txt": "b\n" });
        const ran = yield* run(
          {
            configuration: withAssets({
              assets: BOUND_ASSETS,
              pullZones: `[{ "id": ${IDS.alphaZone} }]`,
            }),
            localAssets: project.localAssets,
            storage: storageWith(BOUND, {}, IDS.alpha),
            arrange: ({ stored }) => {
              // Once an upload has begun and before its file is read.
              stored.hold = (request) =>
                Effect.sync(() => {
                  if (request.operation !== "upload") return;
                  if (request.path === "a.txt") project.remove("a.txt");
                  if (request.path === "b.txt") project.forbid("b.txt");
                });
            },
          },
          { force: true },
        );
        expect(present(failed(ran.outcome)).message).toBe(
          "2 of 2 files were not uploaded; nothing was removed.",
        );
        expect(ran.stderr.filter((line) => line.startsWith("dim: "))).toEqual([
          'dim: "a.txt": no longer there',
          'dim: "b.txt": could not be read (EACCES)',
        ]);
      }),
    ));
});

describe("a deploy with assets: what the sync warns of once the files are up", () => {
  const LISTED_ONE = {
    configuration: withAssets({
      assets: BOUND_ASSETS,
      pullZones: `[{ "id": ${IDS.alphaZone} }]`,
    }),
  };
  const warnings = (stderr: ReadonlyArray<string>) =>
    stderr.filter((line) => line.startsWith("warn: "));

  test("two files that differ only by case: both are uploaded, and one line names the group", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            ...LISTED_ONE,
            // The tree in memory keeps cases apart, whatever the disk of this machine does.
            localAssets: inMemory({
              "A.txt": "upper\n",
              "a.txt": "lower\n",
              "index.html": "<p>a page</p>\n",
            }).localAssets,
            storage: storageWith(BOUND, {}, IDS.alpha),
            arrange: settle(IDS.alphaZone, ALPHA_SCRIPT),
          },
          {},
        );
        expect(Either.getOrThrow(ran.outcome).assets).toMatchObject({
          synced: true,
          uploaded: 3,
        });
        const warning =
          'warn: These files differ only by case or Unicode form, and storage may keep only one of each group: "A.txt" and "a.txt" (1 group).';
        expect(warnings(ran.stderr)).toEqual([warning]);
        // After the files are up, before the line that counts them.
        expect(ran.stderr.slice(0, 2)).toEqual([
          warning,
          "success: Assets: 3 uploaded, 0 removed, 0 unchanged.",
        ]);
      }),
    ));

  test("two groups, one of them by Unicode form: each group is named, and the count says two", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            ...LISTED_ONE,
            localAssets: inMemory({
              "A.txt": "upper\n",
              "a.txt": "lower\n",
              "caf\u00e9.txt": "composed\n",
              "cafe\u0301.txt": "decomposed\n",
            }).localAssets,
            storage: storageWith(BOUND, {}, IDS.alpha),
            arrange: settle(IDS.alphaZone, ALPHA_SCRIPT),
          },
          {},
        );
        expect(Either.isRight(ran.outcome)).toBe(true);
        const [line = "", ...others] = warnings(ran.stderr);
        expect(others).toEqual([]);
        // The line whole, the second group as the first: each path quoted as every path of the zone is. The two spellings are written as escapes, since they read the same.
        expect(line).toBe(
          'warn: These files differ only by case or Unicode form, and storage may keep only one of each group: "A.txt" and "a.txt"; "cafe\u0301.txt" and "caf\u00e9.txt" (2 groups).',
        );
      }),
    ));

  test("a stored file kept since a folding server would take it for one just uploaded, and one kept since its name is a directory of uploaded files: a line each, with the path and the count", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            ...LISTED_ONE,
            plant: site({ "Index.html": "new\n", "css/site.css": "body {}\n" }),
            storage: storageWith(
              BOUND,
              { "index.html": "old\n", css: "a file\n" },
              IDS.alpha,
            ),
            arrange: settle(IDS.alphaZone, ALPHA_SCRIPT),
          },
          {},
        );
        expect(Either.getOrThrow(ran.outcome).assets).toMatchObject({
          synced: true,
          uploaded: 2,
          removed: 0,
        });
        expect(warnings(ran.stderr)).toEqual([
          `warn: Kept in storage zone "${BOUND}", since each differs from an uploaded file only by case or Unicode form and removing it could remove that file: "index.html" (1 file).`,
          `warn: Kept in storage zone "${BOUND}", since each is now the name of a directory of uploaded files: "css" (1 file).`,
        ]);
      }),
    ));
});

/**
 * **Nothing of a whole-zone answer is in what the command prints.** The
 * adapters' own tests search each failure as a value; here the same
 * marked answers, under the same failures, are answered to the command
 * itself, run under `--verbose` on the real adapters over the fake API,
 * and the search is over what a person or a log then holds: every line of
 * stdout and of stderr, the failure as the command words it (the error
 * line, its hint, the `--verbose` detail, and so the JSON error
 * document), the result document, and every event `--verbose` traces.
 */
describe("the canaries, as the command prints them", () => {
  const { canaries, CANARY } = MARKED_STORAGE_ZONE;

  /** Everything a run printed or would print, as one text. */
  const printed = (
    ran: {
      readonly outcome: Either.Either<unknown, unknown>;
      readonly stdout: ReadonlyArray<string>;
      readonly stderr: ReadonlyArray<string>;
    },
    events: ReadonlyArray<unknown>,
  ): string =>
    [
      ...ran.stdout,
      ...ran.stderr,
      Either.match(ran.outcome, {
        onLeft: (failure) => JSON.stringify(present(failure)),
        onRight: (result) => JSON.stringify(result),
      }),
      JSON.stringify(events),
    ].join("\n");

  /** Whether the fake was sent a request of this route: the answer under test was the one the command read. */
  const sent = (
    log: ReadonlyArray<{ readonly method: string; readonly path: string }>,
    route: { readonly method: string; readonly path: string | RegExp },
  ) =>
    log.some(
      (request) =>
        request.method === route.method &&
        (typeof route.path === "string"
          ? request.path === route.path
          : route.path.test(request.path)),
    );

  describe("a storage zone's answer", () => {
    const { ROUTE, FAILURES, MARKED_NAME } = MARKED_STORAGE_ZONE;
    // Which zone the configuration names, so that the answer under test is the one read: the marked name for the list, a seeded zone for the read of the zone found, a name no zone has for the add.
    const BINDING = { list: MARKED_NAME, read: "assets", add: "fresh-zone" };

    for (const answer of ["list", "read", "add"] as const) {
      for (const { what, fault } of FAILURES) {
        test(`the ${answer}, ${what}: no canary in anything printed`, () =>
          scoped(
            Effect.gen(function* () {
              const over = yield* storageZonesOverFake("in memory");
              over.fake.faults.push({ ...ROUTE[answer], ...fault(answer) });
              const ran = yield* run(
                {
                  configuration: withAssets({
                    assets: `{ "directory": "public", "binding": "${BINDING[answer]}" }`,
                  }),
                  plant: site(),
                  adapters: { storageZones: over.zones },
                },
                { force: true, verbose: true },
              );
              expect(sent(over.fake.log, ROUTE[answer])).toBe(true);
              expect(canaries(printed(ran, over.events))).toBe(0);
              // A failure, in the channel a table words: nothing that holds an answer is died with.
              expect(Either.isLeft(ran.outcome)).toBe(true);
            }),
          ));
      }
    }

    test("control: a zone's name the API answers is printed, so a canary there is found by the same search", () =>
      scoped(
        Effect.gen(function* () {
          const over = yield* storageZonesOverFake("in memory");
          const ran = yield* run(
            {
              configuration: withAssets({
                assets: `{ "directory": "public", "binding": "${CANARY}-in-a-name" }`,
              }),
              plant: site(),
              adapters: { storageZones: over.zones },
            },
            { verbose: true },
          );
          expect(canaries(printed(ran, over.events))).toBeGreaterThan(0);
        }),
      ));

    test("were a failure that holds a marked answer died with, the defect's description would print it: the adapter's failure holds none, and the command's is in the failure channel", () =>
      scoped(
        Effect.gen(function* () {
          // The answer under a success status the spec does not declare: the kit's description of that failure quotes how the body starts.
          const failing = FAILURES.find(({ what }) =>
            what.includes("does not declare"),
          );
          if (failing === undefined) throw new Error("no such failure");
          const over = yield* storageZonesOverFake("in memory");
          over.fake.faults.push({ ...ROUTE.list, ...failing.fault("list") });
          // The generated client with nothing around it: what a failure holds when no adapter took the answer out of it.
          const api = yield* over.bare;
          const bare = yield* Effect.flip(
            withApiFailures(api.listZones({ query: { search: MARKED_NAME } })),
          );
          // A defect is described without strictness, which is how the bridge prints one.
          expect(canaries(describeCause(bare))).toBeGreaterThan(0);
          const adapted = yield* Effect.flip(over.zones.byName(MARKED_NAME));
          expect(canaries(describeCause(adapted))).toBe(0);
          expect(canaries(Bun.inspect(adapted, { depth: 50 }))).toBe(0);
        }),
      ));
  });

  describe("a pull zone's answer", () => {
    const { ROUTE, FAILURES, MARKED_NAME, markedZone, ANSWERS } =
      MARKED_PULL_ZONE;
    // Which zones the configuration lists, so that the answer under test is the one read: a zone by its id for the read and for the update of its origin, a zone by name alone for the list that follows its creation.
    const LISTED = {
      read: `[{ "id": ${IDS.alphaZone} }]`,
      list: `[{ "name": "${MARKED_NAME}" }]`,
      update: `[{ "id": ${IDS.alphaZone} }]`,
    };
    /** The storage side in memory, with the zone under the id the fake API's own storage zone has: a pull zone added through the fake is pointed at one it knows. */
    const world = (answer: (typeof ANSWERS)[number]) => ({
      configuration: withAssets({
        assets: BOUND_ASSETS,
        pullZones: LISTED[answer],
      }),
      plant: site(),
      storage: storageWith(BOUND, {}, IDS.alpha, IDS.storageZone),
    });

    for (const answer of ANSWERS) {
      for (const { what, fault } of FAILURES) {
        test(`the ${answer}, ${what}: no canary in anything printed`, () =>
          scoped(
            Effect.gen(function* () {
              const over = yield* pullZonesOverFake("in memory");
              over.fake.faults.push({ ...ROUTE[answer], ...fault(answer) });
              const ran = yield* run(
                { ...world(answer), adapters: { zones: over.zones } },
                { force: true, verbose: true },
              );
              expect(sent(over.fake.log, ROUTE[answer])).toBe(true);
              expect(canaries(printed(ran, over.events))).toBe(0);
            }),
          ));
      }

      test(`the ${answer}, read as it is: no canary in anything printed`, () =>
        scoped(
          Effect.gen(function* () {
            const over = yield* pullZonesOverFake("in memory");
            over.fake.faults.push({
              ...ROUTE[answer],
              status: 200,
              body: MARKED_PULL_ZONE.bodyOf(answer, markedZone()),
            });
            const ran = yield* run(
              { ...world(answer), adapters: { zones: over.zones } },
              { force: true, verbose: true },
            );
            expect(sent(over.fake.log, ROUTE[answer])).toBe(true);
            expect(canaries(printed(ran, over.events))).toBe(0);
          }),
        ));
    }

    test("control: a zone's name the API answers is printed, so a canary there is found by the same search", () =>
      scoped(
        Effect.gen(function* () {
          const over = yield* pullZonesOverFake("in memory");
          over.fake.faults.push({
            ...ROUTE.read,
            status: 200,
            body: { ...markedZone(), Name: `${CANARY}-in-a-name` },
          });
          const ran = yield* run(
            { ...world("read"), adapters: { zones: over.zones } },
            { verbose: true },
          );
          expect(canaries(printed(ran, over.events))).toBeGreaterThan(0);
        }),
      ));
  });

  describe("the answer that says whose key it is", () => {
    const user = () => ({
      AccountId: "an-account",
      Email: `${CANARY}-user-Email`,
      FirstName: `${CANARY}-user-FirstName`,
      BillingEmail: `${CANARY}-user-BillingEmail`,
      Roles: [`${CANARY}-user-Role`],
    });
    const rows: ReadonlyArray<
      readonly [string, { status: number; body: unknown; contentType?: string }]
    > = [
      [
        "a neighbouring field of the wrong type",
        { status: 200, body: { ...user(), Balance: "a great deal" } },
      ],
      ["the wrong shape whole", { status: 200, body: [user()] }],
      [
        "the id itself of the wrong kind",
        {
          status: 200,
          body: {
            ...user(),
            AccountId: [`${CANARY}-user-AccountId-in-a-list`],
          },
        },
      ],
      [
        "under a success status the operation does not declare",
        { status: 202, body: user() },
      ],
      [
        "cut short and sent as text/plain",
        {
          status: 200,
          body: JSON.stringify(user()).slice(0, 90),
          contentType: "text/plain",
        },
      ],
    ];
    test.each(rows)("%s: no canary in anything printed", (_, fault) =>
      scoped(
        Effect.gen(function* () {
          const over = yield* accountOverFake("in memory");
          over.fake.faults.push({ method: "GET", path: "/user", ...fault });
          const ran = yield* run(
            {
              configuration: withAssets(),
              plant: site(),
              adapters: { account: over.account },
            },
            { force: true, verbose: true },
          );
          expect(sent(over.fake.log, { method: "GET", path: "/user" })).toBe(
            true,
          );
          expect(canaries(printed(ran, over.events))).toBe(0);
        }),
      ));
  });
});

describe("deploy, for a run given its file", () => {
  /** A path a shell would split: its remedies quote it. */
  const SHOWN = "apps/my api/x.jsonc";
  const APPS_ONLY = `{\n  ${VERSION},\n  "apps": {}\n}\n`;

  test("bound, a named file with no section: without --id ConfigNamesNoScript with pass --id; with --id and no file DeployFileNotGiven naming the path", () =>
    scoped(
      Effect.gen(function* () {
        const world: World = {
          bound: { path: SHOWN, text: APPS_ONLY },
          // A link in the working directory names a script: it is not read.
          link: `{"id":${IDS.alpha}}`,
        };
        const bare = failed((yield* run(world)).outcome);
        expect(bare).toMatchObject({
          _tag: "ConfigNamesNoScript",
          path: SHOWN,
          argument: "deploy",
        });
        expect(configFlagErrors.ConfigNamesNoScript(Object(bare))).toEqual({
          message: `${SHOWN} names no script.`,
          hint: "Run `bunny scripts link --config 'apps/my api/x.jsonc'`, or pass --id; `bunny scripts list` shows the ids.",
        });
        const typed = failed((yield* run(world, { id: IDS.alpha })).outcome);
        expect(typed).toMatchObject({ _tag: "DeployFileNotGiven" });
        expect(present(typed)).toEqual({
          message: "No file to deploy.",
          hint: `Pass the built file, or name it as scripts.main in ${SHOWN}.`,
        });
      }),
    ));

  test("bound: Created.ConfigFile holds the true path, a zero-width character included, not printablePath's form", () =>
    scoped(
      Effect.gen(function* () {
        const hidden = "a\u200bpi.jsonc";
        const ran = yield* run(
          { bound: { path: hidden, text: NAMED } },
          { force: true },
        );
        const result = Either.getOrThrow(ran.outcome);
        expect(result.created?.configFile).toBe(hidden);
        expect(
          ran.staged.configurations.get(join(ran.staged.project, hidden))?.text,
        ).toBe(recordedWithZone(Number(result.id)));
      }),
    ));

  test("bound: an id written into the named file while the script was being created: the remedy deletes the other id with --config", () =>
    scoped(
      Effect.gen(function* () {
        const ran = yield* run(
          {
            bound: { path: SHOWN, text: NAMED },
            // `main` is relative to the named file.
            plant: (project) => {
              mkdirSync(join(project, "apps/my api/dist"), { recursive: true });
              writeFileSync(join(project, "apps/my api/dist/index.js"), CODE);
            },
            create: (real, staged) => (script) =>
              Effect.tap(real(script), () =>
                Effect.sync(() => {
                  staged.configurations.set(join(staged.project, SHOWN), {
                    text: recordedIn(4242),
                  });
                }),
              ),
          },
          { force: true },
        );
        const failure = failed(ran.outcome);
        expect(failure).toMatchObject({
          _tag: "ScriptCreatedNotRecorded",
          path: SHOWN,
          reason: { kind: "has-id", found: 4242 },
        });
        expect(present(failure).hint).toBe(
          "Two scripts may exist. Keep the id you want in apps/my api/x.jsonc; `bunny scripts delete <other id> --config 'apps/my api/x.jsonc'` removes the other script; look for its pull zone too.",
        );
      }),
    ));

  test("bound: a named file the id cannot be put in: the remedy creates the script unrecorded, with --no-link, and names the file to set the id in", () =>
    scoped(
      Effect.gen(function* () {
        const failure = failed(
          (yield* run(
            {
              // `main` is relative to the named file.
              plant: (project) => {
                mkdirSync(join(project, "apps/my api/dist"), {
                  recursive: true,
                });
                writeFileSync(join(project, "apps/my api/dist/index.js"), CODE);
              },
              bound: {
                path: SHOWN,
                text: `{\n  ${VERSION},\n  "scripts": { /* opens\n  closes */\n    "name": "my-script",\n    "main": "dist/index.js"\n  }\n}\n`,
              },
            },
            { force: true },
          )).outcome,
        );
        expect(failure).toMatchObject({ _tag: "ScriptIdNotRecordable" });
        expect(present(failure)).toEqual({
          message: `Could not work out where to add scripts.id in ${SHOWN}, so nothing was created.`,
          hint: 'Put the opening brace of "scripts" on a line with no comment that continues below it, or create the script with `bunny scripts create --no-link` and set scripts.id in apps/my api/x.jsonc by hand.',
        });
      }),
    ));

  test("bound: a path given with a character that is not seen is escaped in the sentences of a main that is not there", () =>
    scoped(
      Effect.gen(function* () {
        const hidden = "apps/a\u200bb/x.jsonc";
        const failure = failed(
          (yield* run({
            bound: {
              path: hidden,
              text: `{ ${VERSION}, "scripts": { "id": ${IDS.alpha}, "main": "dist/index.js" } }`,
            },
          })).outcome,
        );
        expect(failure).toMatchObject({ _tag: "DeployFileMissing" });
        expect(present(failure)).toEqual({
          message: 'File not found: "apps/a\\u{200b}b/dist/index.js"',
          hint: 'Named by scripts.main in "apps/a\\u{200b}b/x.jsonc".',
        });
      }),
    ));

  test("bound: a refused main names the file given", () =>
    scoped(
      Effect.gen(function* () {
        const failure = failed(
          (yield* run({
            bound: {
              path: SHOWN,
              text: `{ ${VERSION}, "scripts": { "id": ${IDS.alpha}, "main": "/abs.js" } }`,
            },
          })).outcome,
        );
        expect(present(failure).hint).toBe(
          `- scripts.main: the path is relative to ${SHOWN}; it may not start with /`,
        );
      }),
    ));

  test("bound: a section with a name and no id, without --force: ScriptCreationNeedsForce escapes a path given with a character that is not seen", () =>
    scoped(
      Effect.gen(function* () {
        const failure = failed(
          (yield* run({
            bound: {
              path: "apps/a\u200bb/x.jsonc",
              text: `{ ${VERSION}, "scripts": { "name": "my-script", "main": "dist/index.js" } }`,
            },
            plant: (project) => {
              mkdirSync(join(project, "apps/a\u200bb/dist"), {
                recursive: true,
              });
              writeFileSync(join(project, "apps/a\u200bb/dist/index.js"), CODE);
            },
          })).outcome,
        );
        expect(failure).toMatchObject({ _tag: "ScriptCreationNeedsForce" });
        expect(present(failure).message).toBe(
          '"apps/a\\u{200b}b/x.jsonc" names script "my-script", which has no id: deploying would create a new standalone script and a pull zone.',
        );
      }),
    ));

  test("bound: the script the file names does not exist: ConfiguredScriptNotFound carries the path as its hint names it, escaped", () =>
    scoped(
      Effect.gen(function* () {
        const failure = failed(
          (yield* run({
            bound: {
              path: "apps/a\u200bb/x.jsonc",
              text: `{ ${VERSION}, "scripts": { "id": ${IDS.missing}, "main": "dist/index.js" } }`,
            },
            plant: (project) => {
              mkdirSync(join(project, "apps/a\u200bb/dist"), {
                recursive: true,
              });
              writeFileSync(join(project, "apps/a\u200bb/dist/index.js"), CODE);
            },
          })).outcome,
        );
        // The family's table words it (`<path> names it as scripts.id. …`); `show/config-flag-unseen-character-not-found-json` holds the sentence whole.
        expect(failure).toMatchObject({
          _tag: "ConfiguredScriptNotFound",
          path: '"apps/a\\u{200b}b/x.jsonc"',
        });
      }),
    ));
});

describe("deploy, for a run given its file: no character of the path given that is not seen, or that changes how a line reads, is printed raw", () => {
  /** A directory named with an escape sequence, a right-to-left override and a zero-width space: what a cloned repository can name a directory. */
  const DIR = "apps/d\u001b[31m\u202e\u200b";
  const FILE = `${DIR}/x.jsonc`;
  /** The three characters the directory's name holds. */
  const RAW: ReadonlySet<string> = new Set(["\u001b", "\u202e", "\u200b"]);
  const rawIn = (text: string): number =>
    [...text].filter((character) => RAW.has(character)).length;
  /** Everything a run printed, and its failure as the command's table words it, as one text: never through `JSON.stringify`, which would escape what is counted. */
  const printedBy = (ran: {
    readonly outcome: Either.Either<unknown, unknown>;
    readonly stdout: ReadonlyArray<string>;
    readonly stderr: ReadonlyArray<string>;
  }): string => {
    const lines = [...ran.stdout, ...ran.stderr];
    if (Either.isLeft(ran.outcome)) {
      const failure = ran.outcome.left;
      if (failure instanceof ConfiguredScriptNotFound) {
        // Worded by the family's table, whose hint is `<path> names it as scripts.id. …`.
        lines.push(failure.path);
      } else {
        const presented =
          failure instanceof ConfigNamesNoScript
            ? configFlagErrors.ConfigNamesNoScript(failure)
            : present(failure);
        lines.push(presented.message, presented.hint ?? "");
      }
    }
    return lines.join("\n");
  };
  /** The deployed file, and an assets directory beside it, in the named file's directory. */
  const plantBeside = (project: string) => {
    mkdirSync(join(project, DIR, "dist"), { recursive: true });
    writeFileSync(join(project, DIR, "dist/index.js"), CODE);
    mkdirSync(join(project, DIR, "public"), { recursive: true });
    writeFileSync(join(project, DIR, "public/index.html"), "<p>hi</p>\n");
  };
  const section = (keys: string) =>
    `{\n  ${VERSION},\n  "scripts": {\n    ${keys}\n  }\n}\n`;
  const MAIN = '"main": "dist/index.js"';
  /** The directory as an escaped path starts: what every sentence that names the file, or a file in its directory, holds. */
  const ESCAPED = printablePath(DIR).slice(0, -1);
  const ID = `"id": ${IDS.alpha}`;

  test("the counter sees what it counts: three in the path, none in the path as printablePath writes it", () => {
    expect(rawIn(FILE)).toBe(3);
    expect(rawIn(printablePath(FILE))).toBe(0);
  });

  /** The lines of a run's text that hold a raw character of the three: none, when every sentence escapes the path. */
  const rawLines = (printed: string): ReadonlyArray<string> =>
    printed.split("\n").filter((line) => rawIn(line) > 0);

  /** Each failure a bound run reaches before the API, by the file it is given and the flags. */
  const beforeTheApi: ReadonlyArray<{
    readonly label: string;
    /** The failure the run ends on. */
    readonly tag: string;
    readonly text: string;
    readonly args?: DeployArgs;
    readonly localAssets?: World["localAssets"];
  }> = [
    {
      label: "ScriptCreationNeedsForce",
      tag: "ScriptCreationNeedsForce",
      text: section(`"name": "my-script",\n    ${MAIN}`),
    },
    {
      label: "ScriptIdNotRecordable",
      tag: "ScriptIdNotRecordable",
      text: `{\n  ${VERSION},\n  "scripts": { /* opens\n  closes */\n    "name": "my-script",\n    ${MAIN}\n  }\n}\n`,
      args: { force: true },
    },
    {
      label: "ScriptsMainMissing",
      tag: "ScriptsMainMissing",
      text: section(ID),
    },
    {
      label: "DeployFileMissing",
      tag: "DeployFileMissing",
      text: section(`${ID},\n    "main": "dist/none.js"`),
    },
    {
      label: "ScriptsMainNotAFile",
      tag: "ScriptsMainNotAFile",
      text: section(`${ID},\n    "main": "dist"`),
    },
    {
      label: "ScriptsConfigInvalid, a refused main",
      tag: "ScriptsConfigInvalid",
      text: section(`${ID},\n    "main": "/abs.js"`),
    },
    {
      label: "ScriptsConfigInvalid, not JSON",
      tag: "ScriptsConfigInvalid",
      text: "{ not json",
    },
    {
      label: "DeployFileNotGiven",
      tag: "DeployFileNotGiven",
      text: `{\n  ${VERSION},\n  "apps": {}\n}\n`,
      args: { id: IDS.alpha },
    },
    {
      label: "ConfigNamesNoScript",
      tag: "ConfigNamesNoScript",
      text: `{\n  ${VERSION},\n  "apps": {}\n}\n`,
    },
    {
      label: "AssetsDirectoryUnusable, grammar",
      tag: "AssetsDirectoryUnusable",
      text: section(
        `${ID},\n    ${MAIN},\n    "assets": { "directory": "../.." }`,
      ),
    },
    {
      label: "AssetsDirectoryUnusable, absent",
      tag: "AssetsDirectoryUnusable",
      text: section(
        `${ID},\n    ${MAIN},\n    "assets": { "directory": "nope" }`,
      ),
    },
    {
      label: "AssetsDirectoryUnusable, holds the deployed file",
      tag: "AssetsDirectoryUnusable",
      text: section(
        `${ID},\n    ${MAIN},\n    "assets": { "directory": "dist" }`,
      ),
    },
    {
      label: "AssetsDirectoryUnusable, unreadable",
      tag: "AssetsDirectoryUnusable",
      text: section(
        `${ID},\n    ${MAIN},\n    "assets": { "directory": "public" }`,
      ),
      // The directory cannot be looked at: the walk is never reached.
      localAssets: () => ({
        ...memoryLocalAssets(new MemoryAssetTree()),
        inspect: () =>
          Effect.fail(
            new AssetsUnreadable({ path: Option.none(), code: "EACCES" }),
          ),
      }),
    },
  ];

  for (const row of beforeTheApi) {
    test(`before the API, ${row.label}: the path is named escaped, and nothing raw is printed`, () =>
      scoped(
        Effect.gen(function* () {
          const ran = yield* run(
            {
              bound: { path: FILE, text: row.text },
              plant: plantBeside,
              loggedIn: false,
              ...(row.localAssets === undefined
                ? {}
                : { localAssets: row.localAssets }),
            },
            { verbose: true, ...row.args },
          );
          expect(failed(ran.outcome)).toMatchObject({ _tag: row.tag });
          const printed = printedBy(ran);
          expect(printed).toContain(ESCAPED);
          expect(rawLines(printed)).toEqual([]);
          expect(rawIn(printed)).toBe(0);
        }),
      ));
  }

  /** Runs that reach the API, which is the in-memory one: what a creation, a zone and the assets' question print. */
  const onTheApi: ReadonlyArray<{
    readonly label: string;
    readonly text: string;
    /** What the run prints that names the file: each is printed, so that the count is of the sentences meant. */
    readonly holds: ReadonlyArray<string>;
  }> = [
    {
      label:
        "a script created with its assets: the creation's lines, the zone written, the question",
      text: section(
        `"name": "my-script",\n    ${MAIN},\n    "assets": { "directory": "public" }`,
      ),
      holds: [
        `Using ${ESCAPED}/x.jsonc"`,
        `Configuration: ${ESCAPED}/x.jsonc"`,
        `Wrote scripts.id to ${ESCAPED}/x.jsonc".`,
        `Wrote pull zone 9002 to scripts.pullZones in ${ESCAPED}/x.jsonc".`,
        `This deploy, from ${ESCAPED}/x.jsonc":`,
      ],
    },
    {
      label:
        "a script created, the file unable to take its zone: the zone's warning",
      text: section(
        `"name": "my-script",\n    ${MAIN},\n    "assets": { "directory": "public" } // what is served`,
      ),
      holds: [`its id was not written to ${ESCAPED}/x.jsonc" (a comment`],
    },
    {
      label: "a zone listed by name, created and written",
      text: section(
        `${ID},\n    ${MAIN},\n    "assets": { "directory": "public" },\n    "pullZones": [{ "name": "my-zone" }]`,
      ),
      holds: [
        `creates pull zone "my-zone" and writes its id to ${ESCAPED}/x.jsonc"`,
        `Wrote pull zone 9001 to scripts.pullZones in ${ESCAPED}/x.jsonc".`,
      ],
    },
    {
      label: "the script the file names does not exist",
      text: section(`"id": ${IDS.missing},\n    ${MAIN}`),
      holds: [`${ESCAPED}/x.jsonc"`],
    },
  ];

  for (const row of onTheApi) {
    test(`on the API, ${row.label}: the path is named escaped, and nothing raw is printed`, () =>
      scoped(
        Effect.gen(function* () {
          const ran = yield* run(
            { bound: { path: FILE, text: row.text }, plant: plantBeside },
            { force: true, verbose: true },
          );
          const printed = printedBy(ran);
          for (const line of row.holds) expect(printed).toContain(line);
          expect(rawLines(printed)).toEqual([]);
          expect(rawIn(printed)).toBe(0);
        }),
      ));
  }
});
