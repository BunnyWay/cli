import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodeScriptsConfig } from "@bunny.net/config";
import {
  ProcessNotStarted,
  ProcessRunner,
  Progress,
  ProjectConfig,
  type ProjectConfigService,
  ProjectDirectory,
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
  effectTest,
  type MemoryConfigRefusals,
  type MemoryDirectoryRefusals,
  MemoryFiles,
  memoryProcessRunner,
  memoryProjectConfigOn,
  memoryProjectDirectory,
  type ProcessScript,
  recordingProgress,
} from "@bunny.net/effect-kit/testing";
import {
  type CreatableKind,
  DirectoryExists,
  type NewScriptNotRecorded,
  type PackageManager,
  PackageManagers,
  ProjectFiles,
  type ProjectRecordHow,
  projectLayer,
  ScriptCreationUnread,
  ScriptRepository,
  type ScriptRepositoryService,
  TemplateConflict,
  TemplateFetchFailed,
  TemplateNotFound,
  TemplateSource,
  type TemplateSourceService,
} from "@bunny.net/scripting";
import { PullZoneHostnames } from "@bunny.net/scripting/pullzone";
import {
  type MemoryFault,
  memoryPackageManagers,
  memoryProjectFiles,
  memoryPullZones,
  memoryScriptRepository,
  memoryStore,
  memoryTemplateSource,
  seededAccount,
  seededPullZones,
} from "@bunny.net/scripting/testing";
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Redacted,
} from "effect";
import { Browser } from "@/core/effect/browser.ts";
import { ApiCredential } from "@/core/effect/credential.ts";
import { DnsResolver } from "@/core/effect/dns-resolver.ts";
import { liveProjectConfig } from "@/core/effect/host/project-config.ts";
import { liveProjectDirectory } from "@/core/effect/host/project-directory.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { Output, type OutputService } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { capturedOutput } from "@/core/effect/testing/captured-output.ts";
import {
  CANCEL,
  type ScriptedAnswer,
  scriptedPrompt,
} from "@/core/effect/testing/scripted-prompt.ts";
import { temporaryDirectory } from "@/core/effect/testing/temporary-directory.ts";
import { TlsProbe } from "@/core/effect/tls-probe.ts";
import { runCreate } from "./create.ts";
import {
  BunnyDns,
  BunnyDnsFailed,
  BunnyDnsUnavailable,
  type FoundDnsZone,
} from "./domains/bunny-dns.ts";
import {
  type CreationStepFailure,
  creationStepOutcome,
  DirectoryNameRequired,
  type InitArgs,
  InitRefused,
  InitTypeRequired,
  initErrors,
  installQuestion,
  ProjectDirectoryTaken,
  runInit,
} from "./init.ts";
import { type ConfigUnusable, projectRecordHow } from "./project-text.ts";

/**
 * `scripts init` as a whole, on in-memory ports and scripted services. The
 * snapshots hold the same command from outside, on a real `git` and stub
 * package managers.
 */

const CWD = "/work";
const PROJECT = `${CWD}/my-script`;
const LINK = `${PROJECT}/.bunny/script.json`;
const EMPTY_REPOSITORY = "https://github.com/BunnyWay/es-empty-script";
const JSON_REPOSITORY = "https://github.com/BunnyWay/es-return-json";
const CUSTOM_REPOSITORY = "https://github.com/example-org/custom";
const CONFIG = `${PROJECT}/bunny.jsonc`;
const MADE = 9001;
const SCHEMA = "./node_modules/@bunny.net/config/generated/schema.json";

/** The file `init` makes in a project whose template ships none. */
const madeFile = (type: "standalone" | "middleware" = "standalone") =>
  `{\n  "$schema": "${SCHEMA}",\n  "version": "2026-05-11",\n  "scripts": {\n    "name": "my-script",\n    "type": "${type}"\n  }\n}\n`;

/** The same once step 9 has recorded the script it created, and its zone. */
const RECORDED = `{\n  "$schema": "${SCHEMA}",\n  "version": "2026-05-11",\n  "scripts": {\n    "id": 9001,\n    "name": "my-script",\n    "type": "standalone",\n    "pullZones": [{ "id": 9002, "name": "my-script-zone" }]\n  }\n}\n`;
const OWN = "https://my-script-zone.bunny-run.test";

const TEMPLATE_FILES = {
  "package.json": "{}",
  ".changeset/config.json": "{}",
  ".github/workflows/deploy.yml": "on: push",
  ".gitignore": "node_modules\n",
  "src/main.ts": "export default {};\n",
};

interface Options {
  /** Who is there: both ends, stdout alone (a question cannot be answered), or nobody. */
  readonly terminal?: "both" | "stdout" | "none";
  /** What Bunny DNS says of the custom domain; left out, it finds no zone. */
  readonly bunnyDns?: {
    readonly zone: Option.Option<FoundDnsZone> | BunnyDnsUnavailable;
    readonly record?: "created" | BunnyDnsFailed;
  };
  readonly faults?: ReadonlyArray<MemoryFault>;
  readonly answers?: ReadonlyArray<ScriptedAnswer>;
  readonly installed?: ReadonlyArray<PackageManager>;
  /** What a process does when started: the install and `git init`. */
  readonly script?: ProcessScript;
  /** Files the templates hold, in place of the usual ones. */
  readonly templateFiles?: Readonly<Record<string, string>>;
  /** Done to the project's files right after the fetch, as a template's own content would be there. */
  readonly afterFetch?: (files: MemoryFiles) => void;
  /** The fetch finds the directory there, though the command's own check did not. */
  readonly directoryAppears?: boolean;
  readonly loggedIn?: boolean;
  readonly creation?:
    | "unread"
    | "refused"
    | "dies"
    | "hangs"
    | "with an empty address";
  /** Done to the files right after the script is created, before it is recorded. */
  readonly afterCreation?: (files: MemoryFiles) => void;
  /** Done to the files when the install runs, as a template's install scripts would. */
  readonly onInstall?: (files: MemoryFiles) => void;
  /** Done to the files when `git init` runs, between step 7 and step 9. */
  readonly onGit?: (files: MemoryFiles) => void;
  /** What the system refuses of `bunny.jsonc`; the test may change it as it goes. */
  readonly configRefusals?: MemoryConfigRefusals;
  /** What the system refuses of the link file and its directory. */
  readonly directoryRefusals?: MemoryDirectoryRefusals;
  /** The configuration service as the command gets it: a test wraps it to count or to change the store before delegating. */
  readonly config?: (
    service: ProjectConfigService,
    files: MemoryFiles,
  ) => ProjectConfigService;
  /** A creation that waits for this before it is made. */
  readonly gate?: Deferred.Deferred<void>;
  /** The output as the command gets it: a test wraps it to hold a line. */
  readonly output?: (captured: OutputService) => OutputService;
}

const world = (options: Options = {}) => {
  const files = new MemoryFiles(CWD);
  const held = options.templateFiles ?? TEMPLATE_FILES;
  const source = memoryTemplateSource(files, {
    [EMPTY_REPOSITORY]: held,
    [JSON_REPOSITORY]: held,
    [CUSTOM_REPOSITORY]: held,
  });
  const fetched: string[] = [];
  const templates: TemplateSourceService = {
    fetch: (template, directory) =>
      Effect.tap(
        options.directoryAppears
          ? Effect.fail(new DirectoryExists({ directory }))
          : source.fetch(template, directory),
        () =>
          Effect.sync(() => {
            fetched.push(template.repository);
            options.afterFetch?.(files);
          }),
      ),
  };
  const processes = memoryProcessRunner((command, given) => {
    if (command[0] === "git" && command[1] === "init") options.onGit?.(files);
    if (command[1] === "install") options.onInstall?.(files);
    return (options.script ?? (() => ({ exitCode: 0, stderr: "" })))(
      command,
      given,
    );
  });
  const store = memoryStore(seededAccount(), seededPullZones());
  const repository = memoryScriptRepository(store);
  const created: unknown[] = [];
  /** Done when a creation that hangs has been reached. */
  const creating = Effect.runSync(Deferred.make<void>());
  const scripts: ScriptRepositoryService = {
    ...repository,
    create: (script) =>
      Effect.suspend(() => {
        created.push(script);
        if (options.gate !== undefined) {
          return Effect.zipRight(
            Effect.zipRight(
              Deferred.succeed(creating, undefined),
              Deferred.await(options.gate),
            ),
            Effect.tap(repository.create(script), () =>
              Effect.sync(() => options.afterCreation?.(files)),
            ),
          );
        }
        if (options.creation === "hangs") {
          return Effect.zipRight(
            Deferred.succeed(creating, undefined),
            Effect.never,
          );
        }
        if (options.creation === "dies") {
          return Effect.dieMessage("a bug inside the creation");
        }
        if (options.creation === "unread") {
          return Effect.fail(new ScriptCreationUnread({ name: script.name }));
        }
        if (options.creation === "refused") {
          return Effect.fail(
            new ApiRejected({
              operation: "createScript",
              status: 400,
              message: "The script name is not valid.",
            }),
          );
        }
        return Effect.tap(
          options.creation === "with an empty address"
            ? Effect.map(repository.create(script), (made) => ({
                ...made,
                pullZones: made.pullZones.map((zone) => ({
                  ...zone,
                  hostname: "",
                })),
              }))
            : repository.create(script),
          () => Effect.sync(() => options.afterCreation?.(files)),
        );
      }),
  };
  const zones = memoryPullZones(store);
  zones.faults.push(...(options.faults ?? []));
  const dnsCalls: string[] = [];
  const captured = capturedOutput();
  const progress = recordingProgress();
  const scripted = scriptedPrompt(options.answers ?? []);
  const terminal = options.terminal ?? "none";
  const opened: string[] = [];
  /** How many steps were running each time a question opened. */
  const runningAtQuestions: number[] = [];
  const watched = new Proxy(scripted.prompt, {
    get: (target, property: keyof typeof scripted.prompt) => {
      const method = target[property] as (...given: unknown[]) => unknown;
      return (...given: unknown[]) => {
        runningAtQuestions.push(progress.running());
        return method(...given);
      };
    },
  });
  const layer = Layer.mergeAll(
    Layer.succeed(TemplateSource, templates),
    Layer.succeed(ProjectFiles, memoryProjectFiles(files)),
    Layer.succeed(
      PackageManagers,
      memoryPackageManagers(files, () => options.installed ?? ["bun"]),
    ),
    Layer.succeed(ProcessRunner, processes.runner),
    Layer.succeed(ScriptRepository, scripts),
    Layer.succeed(PullZoneHostnames, zones.hostnames),
    Layer.succeed(
      ProjectDirectory,
      memoryProjectDirectory(files, options.directoryRefusals),
    ),
    Layer.succeed(
      ProjectConfig,
      (options.config ?? ((service) => service))(
        memoryProjectConfigOn(files, CWD, options.configRefusals),
        files,
      ),
    ),
    Layer.succeed(Progress, progress.progress),
    Layer.succeed(
      Output,
      (options.output ?? ((given) => given))(captured.output),
    ),
    Layer.succeed(Prompt, watched),
    Layer.succeed(Interactivity, {
      canPrompt: (output) =>
        Effect.succeed(terminal === "both" && output !== "json"),
      stdoutIsTerminal: (output) =>
        Effect.succeed(terminal !== "none" && output !== "json"),
      stdinIsTerminal: () => Effect.succeed(terminal === "both"),
    }),
    Layer.succeed(ApiCredential, {
      account: Effect.succeed({
        credential:
          options.loggedIn === false
            ? Option.none()
            : Option.some(Redacted.make("a-test-key")),
        apiUrl: Option.none(),
        profile: "default",
      }),
    }),
    Layer.succeed(Browser, {
      open: (url) => Effect.sync(() => void opened.push(url)),
    }),
    Layer.succeed(TlsProbe, { probe: () => Effect.succeed("ok" as const) }),
    Layer.succeed(DnsResolver, { pointsAt: () => Effect.succeed(false) }),
    Layer.succeed(BunnyDns, {
      findZone: (hostname) =>
        Effect.suspend(() => {
          dnsCalls.push(`findZone ${hostname}`);
          const zone = options.bunnyDns?.zone ?? Option.none();
          return zone instanceof BunnyDnsUnavailable
            ? Effect.fail(zone)
            : Effect.succeed(zone);
        }),
      findDelegatedCandidate: () => Effect.succeed(Option.none()),
      offerZone: () => Effect.dieMessage("no zone is offered in these cases"),
      offerRecord: ({ hostname, pullZone }) =>
        Effect.suspend(() => {
          dnsCalls.push(`offerRecord ${hostname} to ${pullZone}`);
          const record = options.bunnyDns?.record;
          if (record === undefined) {
            return Effect.dieMessage("the record offer was not scripted");
          }
          return typeof record === "string"
            ? Effect.succeed(record)
            : Effect.fail(record);
        }),
      linkDirectory: () =>
        Effect.dieMessage("init never links the directory to a DNS zone"),
    }),
  );
  return {
    files,
    processes,
    captured,
    progress,
    scripted,
    created,
    creating,
    dnsCalls,
    fetched,
    opened,
    runningAtQuestions,
    layer,
  };
};

type World = ReturnType<typeof world>;

const args = (
  given: InitArgs & { output?: "text" | "json"; verbose?: boolean } = {},
) => ({
  name: "my-script",
  type: "standalone",
  output: "text" as const,
  verbose: false,
  ...given,
});

/** How the command ended. A defect fails the test that got it, unless the test expects one. */
const ending = (
  given: Parameters<typeof args>[0],
  w: World,
  defectExpected = false,
) =>
  Effect.gen(function* () {
    const exit = yield* Effect.provide(
      Effect.exit(runInit(args(given), CWD)),
      w.layer,
    );
    if (!defectExpected && Exit.isFailure(exit) && Cause.isDie(exit.cause)) {
      return yield* Effect.failCause(exit.cause);
    }
    // Every scripted answer was asked for: a question that did not open is a finding.
    expect(w.scripted.unused()).toEqual([]);
    return exit;
  });

const failureOf = <A, E>(exit: Exit.Exit<A, E>): E | undefined =>
  Exit.isFailure(exit) && exit.cause._tag === "Fail"
    ? exit.cause.error
    : undefined;

const documentOf = <A extends { document: unknown }, E>(
  exit: Exit.Exit<A, E>,
): unknown => (Exit.isSuccess(exit) ? exit.value.document : undefined);

const texts = (w: World) => w.captured.lines().map((line) => line.text);
const commands = (w: World) =>
  w.processes
    .started()
    .map((run) => `${run.command.join(" ")} in ${run.cwd ?? "the caller's"}`);
const questions = (w: World) =>
  w.scripted.asked().map((asked) => asked.message);

const INSTALL = `bun install in ${PROJECT}`;
const GIT_INIT = `git init in ${PROJECT}`;

describe("scripts init: a scripted run", () => {
  effectTest(
    "with a name and a type nothing is asked: the Empty template, its CI and history removed, installed, the project recorded in bunny.jsonc and no link file, git initialised",
    () =>
      Effect.gen(function* () {
        const w = world();
        const exit = yield* ending({ output: "json" }, w);
        expect(documentOf(exit)).toEqual({
          directory: "my-script",
          type: "standalone",
          template: "Empty",
          githubActions: false,
          dependenciesInstalled: true,
        });
        expect(w.fetched).toEqual([EMPTY_REPOSITORY]);
        expect(questions(w)).toEqual([]);
        expect(commands(w)).toEqual([INSTALL, GIT_INIT]);
        for (const gone of [".git", ".changeset", ".github"]) {
          expect([gone, w.files.exists(`${PROJECT}/${gone}`)]).toEqual([
            gone,
            false,
          ]);
        }
        expect(w.files.exists(LINK)).toBe(false);
        // A file made new is silent: no line says it was written.
        expect(w.files.read(CONFIG)?.content).toBe(madeFile());
        expect(w.files.read(`${PROJECT}/.gitignore`)?.content).toBe(
          "node_modules\n.bunny/\n",
        );
        expect(w.created).toEqual([]);
        expect(texts(w)).toEqual([
          'Created project from "Empty" template.',
          "Dependencies installed.",
          "Initialized git repository.",
          "",
          "Project created in my-script",
          "  cd my-script",
        ]);
      }),
  );

  effectTest(
    "the middleware kind is recorded as scripts.type, and a template is found by name without regard to case",
    () =>
      Effect.gen(function* () {
        const w = world();
        const exit = yield* ending(
          { type: "middleware", template: "empty", "skip-install": true },
          w,
        );
        expect(documentOf(exit)).toMatchObject({
          type: "middleware",
          template: "Empty",
          dependenciesInstalled: false,
        });
        expect(w.files.read(CONFIG)?.content).toBe(madeFile("middleware"));
        expect(commands(w)).toEqual([GIT_INIT]);
      }),
  );

  effectTest(
    "--github-actions keeps the workflow; --skip-git starts no git and leaves .gitignore as the template shipped it",
    () =>
      Effect.gen(function* () {
        const w = world();
        const exit = yield* ending(
          { "github-actions": true, "skip-git": true, "skip-install": true },
          w,
        );
        expect(documentOf(exit)).toMatchObject({ githubActions: true });
        expect(
          w.files.read(`${PROJECT}/.github/workflows/deploy.yml`)?.content,
        ).toBe("on: push");
        expect(commands(w)).toEqual([]);
        expect(w.files.read(`${PROJECT}/.gitignore`)?.content).toBe(
          "node_modules\n",
        );
      }),
  );

  effectTest(
    "the steps shown, in order, each closed; and git init's exit code is not looked at",
    () =>
      Effect.gen(function* () {
        const w = world({
          script: ([executable]) => ({
            exitCode: executable === "git" ? 128 : 0,
            stderr: "",
          }),
        });
        yield* ending({}, w);
        expect(w.progress.events()).toEqual([
          { event: "started", label: 'Cloning template "Empty"...' },
          { event: "ended", label: 'Cloning template "Empty"...' },
          { event: "started", label: "Installing dependencies (bun)..." },
          { event: "ended", label: "Installing dependencies (bun)..." },
        ]);
        expect(w.progress.running()).toBe(0);
        expect(texts(w)).toContain("Initialized git repository.");
      }),
  );
});

describe("scripts init: what is refused before anything is fetched", () => {
  const refused = (
    name: string,
    given: Parameters<typeof args>[0],
    expected: Record<string, unknown>,
    options: Options = {},
  ) =>
    effectTest(name, () =>
      Effect.gen(function* () {
        const w = world(options);
        expect(failureOf(yield* ending(given, w))).toMatchObject(expected);
        expect(w.fetched).toEqual([]);
        expect(commands(w)).toEqual([]);
        expect(w.files.exists(PROJECT)).toBe(false);
      }),
    );

  refused(
    "--install with --skip-install",
    { install: true, "skip-install": true },
    { _tag: "InstallFlagsConflict" },
  );
  refused(
    "a type given twice, which named no kind and let a repository's default through in silence",
    {
      type: ["middleware", "middleware"],
      "template-repo": "example-org/custom",
    },
    { _tag: "FlagGivenTwice", flag: "type" },
  );
  refused(
    "a name given twice",
    { name: ["a", "b"] },
    { _tag: "FlagGivenTwice", flag: "name" },
  );
  refused(
    "a template given twice",
    { template: ["Empty", "Empty"] },
    { _tag: "FlagGivenTwice", flag: "template" },
  );
  refused(
    "--template with --template-repo",
    { template: "Empty", "template-repo": "example-org/custom" },
    { _tag: "TemplateConflict" },
  );
  refused(
    "a template the kind does not have, with the kind's templates",
    { template: "Simple Middleware" },
    {
      _tag: "TemplateNotFound",
      name: "Simple Middleware",
      available: ["Empty", "Return JSON"],
    },
  );
  refused(
    "no name under JSON: nothing is asked, and the failure says the flag is to be named",
    { name: undefined, output: "json" },
    { _tag: "DirectoryNameRequired", json: true },
  );
  refused(
    "no type under JSON: nothing is asked, and the failure says the flag is to be named",
    { type: undefined, output: "json" },
    { _tag: "InitTypeRequired", json: true },
  );
  refused(
    "a cancelled name",
    { name: undefined },
    { _tag: "DirectoryNameRequired", json: false },
    { answers: [CANCEL] },
  );
  refused(
    "a cancelled type question",
    { type: undefined },
    { _tag: "InitTypeRequired", json: false },
    { answers: [CANCEL] },
  );
  refused(
    "a cancelled template question, in the wizard",
    { name: undefined },
    { _tag: "TemplateSelectionRequired" },
    { answers: ["my-script", CANCEL] },
  );

  effectTest(
    "a repository given twice is refused by name; --no-name is no name, so the name is asked",
    () =>
      Effect.gen(function* () {
        const twice = world();
        expect(
          failureOf(yield* ending({ "template-repo": ["a/b", "c/d"] }, twice)),
        ).toMatchObject({ _tag: "FlagGivenTwice", flag: "template-repo" });
        const negated = world({ answers: [CANCEL] });
        expect(
          failureOf(yield* ending({ name: false }, negated)),
        ).toMatchObject({ _tag: "DirectoryNameRequired" });
        expect(questions(negated)).toEqual(["Project directory name:"]);
      }),
  );

  effectTest(
    "--install with --skip-install is refused first of all: before the name is asked",
    () =>
      Effect.gen(function* () {
        // No name and no scripted answer: a name question that opened would end the test as a defect.
        const w = world();
        expect(
          failureOf(
            yield* ending(
              { name: undefined, install: true, "skip-install": true },
              w,
            ),
          ),
        ).toMatchObject({ _tag: "InstallFlagsConflict" });
        expect(questions(w)).toEqual([]);
      }),
  );

  effectTest(
    "an empty --template or --template-repo is no flag: the default template, of the catalogue, and no conflict between the two",
    () =>
      Effect.gen(function* () {
        const template = world();
        expect(
          documentOf(
            yield* ending({ template: "", "skip-install": true }, template),
          ),
        ).toMatchObject({ template: "Empty" });
        const repository = world();
        expect(
          documentOf(
            yield* ending(
              {
                "template-repo": "",
                template: "Return JSON",
                "skip-install": true,
              },
              repository,
            ),
          ),
        ).toMatchObject({ template: "Return JSON" });
        expect(repository.fetched).toEqual([JSON_REPOSITORY]);
      }),
  );

  effectTest(
    "a directory that appears between the command's check and the fetch is refused by the name given, as the one that was there before",
    () =>
      Effect.gen(function* () {
        const w = world({ directoryAppears: true });
        expect(failureOf(yield* ending({}, w))).toMatchObject({
          _tag: "ProjectDirectoryTaken",
          name: "my-script",
        });
      }),
  );

  effectTest(
    "an empty --name is no name: the wizard asks for it; and a directory that is there is refused before the type is asked",
    () =>
      Effect.gen(function* () {
        const empty = world({ answers: [CANCEL] });
        expect(failureOf(yield* ending({ name: "" }, empty))).toMatchObject({
          _tag: "DirectoryNameRequired",
          json: false,
        });
        expect(questions(empty)).toEqual(["Project directory name:"]);

        // No type and no scripted answer: a type question that opened would end the test as a defect.
        const taken = world();
        taken.files.write(`${PROJECT}/mine`, "kept");
        expect(
          failureOf(yield* ending({ type: undefined }, taken)),
        ).toMatchObject({ _tag: "ProjectDirectoryTaken", name: "my-script" });
        expect(questions(taken)).toEqual([]);
      }),
  );

  effectTest(
    "a directory that is already there is refused by the name given, and left as it was",
    () =>
      Effect.gen(function* () {
        const w = world();
        w.files.write(`${PROJECT}/mine`, "kept");
        expect(failureOf(yield* ending({}, w))).toMatchObject({
          _tag: "ProjectDirectoryTaken",
          name: "my-script",
        });
        expect(w.fetched).toEqual([]);
        expect(w.files.read(`${PROJECT}/mine`)?.content).toBe("kept");
      }),
  );

  test("the sentences, and the hint that only a run under --output json gets", () => {
    expect(initErrors.InstallFlagsConflict).toEqual({
      message: "Cannot use both --install and --skip-install.",
    });
    expect(
      initErrors.DirectoryNameRequired(
        new DirectoryNameRequired({ json: false }),
      ),
    ).toEqual({
      message: "Directory name is required.",
    });
    expect(
      initErrors.DirectoryNameRequired(
        new DirectoryNameRequired({ json: true }),
      ),
    ).toEqual({
      message: "Directory name is required.",
      hint: "Pass --name <directory>.",
    });
    expect(
      initErrors.InitTypeRequired(new InitTypeRequired({ json: false })),
    ).toEqual({
      message: "Script type is required.",
    });
    expect(
      initErrors.InitTypeRequired(new InitTypeRequired({ json: true })),
    ).toEqual({
      message: "Script type is required.",
      hint: "Pass --type standalone or --type middleware.",
    });
    expect(
      initErrors.ProjectDirectoryTaken(
        new ProjectDirectoryTaken({ name: "taken" }),
      ),
    ).toEqual({ message: 'Directory "taken" already exists.' });
    expect(initErrors.TemplateConflict(new TemplateConflict())).toEqual({
      message: "Cannot use both --template and --template-repo.",
    });
    expect(
      initErrors.TemplateNotFound(
        new TemplateNotFound({
          name: "Nope",
          available: ["Empty", "Return JSON"],
        }),
      ),
    ).toEqual({
      message: 'Template "Nope" not found.',
      hint: "Available templates: Empty, Return JSON",
    });
    expect(initErrors.TemplateSelectionRequired).toEqual({
      message: "Template selection is required.",
    });
    expect(
      initErrors.TemplateFetchFailed(
        new TemplateFetchFailed({ words: "fatal: no" }),
      ),
    ).toEqual({ message: "Could not clone template.", hint: "fatal: no" });
    expect(
      initErrors.TemplateFetchFailed(new TemplateFetchFailed({ words: "" })),
    ).toEqual({
      message: "Could not clone template.",
      hint: "Make sure git is installed.",
    });
    expect(
      initErrors.ProcessNotStarted(
        new ProcessNotStarted({ executable: "git" }),
      ),
    ).toEqual({
      message: "Could not clone template.",
      hint: "Make sure git is installed.",
    });
  });
});

describe("scripts init: the wizard", () => {
  effectTest(
    "without a name every choice is asked, in order, with no step running while a question is open; each answer does what it says",
    () =>
      Effect.gen(function* () {
        const w = world({
          terminal: "both",
          answers: [
            "my-script",
            "standalone",
            "Return JSON",
            false,
            true,
            true,
            false,
          ],
        });
        const exit = yield* ending({ name: undefined, type: undefined }, w);
        expect(w.scripted.asked()).toEqual([
          { operation: "text", message: "Project directory name:" },
          {
            operation: "select",
            message: "Script type:",
            choices: [
              "Standalone — handles requests independently",
              "Middleware — processes requests before/after origin",
            ],
          },
          {
            operation: "select",
            message: "Select a template:",
            choices: [
              "Empty — An empty Edge Script project",
              "Return JSON — A script that returns JSON responses",
            ],
          },
          {
            operation: "offer",
            message: "Enable continuous integration with GitHub Actions?",
          },
          { operation: "offer", message: "Install dependencies?" },
          { operation: "offer", message: "Initialize git repository?" },
          { operation: "offer", message: "Create script on bunny.net?" },
        ]);
        expect(w.fetched).toEqual([JSON_REPOSITORY]);
        expect(commands(w)).toEqual([INSTALL, GIT_INIT]);
        expect(w.runningAtQuestions).toEqual([0, 0, 0, 0, 0, 0, 0]);
        expect(documentOf(exit)).toMatchObject({
          template: "Return JSON",
          githubActions: false,
          dependenciesInstalled: true,
        });
      }),
  );

  effectTest(
    "everything declined: no install, no git, no script; CI accepted implies git without the question",
    () =>
      Effect.gen(function* () {
        const declined = world({
          terminal: "both",
          answers: [
            "my-script",
            "standalone",
            "Empty",
            false,
            false,
            false,
            false,
          ],
        });
        yield* ending({ name: undefined, type: undefined }, declined);
        expect(commands(declined)).toEqual([]);
        expect(declined.created).toEqual([]);

        const ci = world({
          terminal: "both",
          answers: ["my-script", "standalone", "Empty", true, false, false],
        });
        yield* ending({ name: undefined, type: undefined }, ci);
        expect(questions(ci)).not.toContain("Initialize git repository?");
        expect(commands(ci)).toEqual([GIT_INIT]);
      }),
  );

  effectTest(
    "a flag answers its question: none of the flagged choices is asked",
    () =>
      Effect.gen(function* () {
        const w = world({ terminal: "both", answers: ["my-script"] });
        yield* ending(
          {
            name: undefined,
            template: "Empty",
            "github-actions": false,
            "skip-install": true,
            "skip-git": true,
            deploy: false,
          },
          w,
        );
        expect(questions(w)).toEqual(["Project directory name:"]);
      }),
  );
});

describe("scripts init: consent to install", () => {
  test("the question: --install installs unasked; a custom repository is asked about, and under JSON skipped; a catalogue template is asked about in the wizard only", () => {
    // All sixteen rows, written out: i = --install, c = custom repository, w = wizard, j = JSON.
    const TABLE: ReadonlyArray<
      readonly [string, ReturnType<typeof installQuestion>]
    > = [
      ["icwj", "install"],
      ["icw-", "install"],
      ["ic-j", "install"],
      ["ic--", "install"],
      ["i-wj", "install"],
      ["i-w-", "install"],
      ["i--j", "install"],
      ["i---", "install"],
      ["-cwj", "skip"],
      ["-cw-", "ask"],
      ["-c-j", "skip"],
      ["-c--", "ask"],
      ["--wj", "install"],
      ["--w-", "ask"],
      ["---j", "install"],
      ["----", "install"],
    ];
    expect(new Set(TABLE.map(([row]) => row)).size).toBe(16);
    for (const [row, expected] of TABLE) {
      expect([
        row,
        installQuestion({
          installFlag: row[0] === "i",
          custom: row[1] === "c",
          wizard: row[2] === "w",
          json: row[3] === "j",
        }),
      ]).toEqual([row, expected]);
    }
    // The rows the rule exists for, spelled out.
    expect(
      installQuestion({
        installFlag: false,
        custom: true,
        wizard: false,
        json: true,
      }),
    ).toBe("skip");
    expect(
      installQuestion({
        installFlag: false,
        custom: true,
        wizard: false,
        json: false,
      }),
    ).toBe("ask");
    expect(
      installQuestion({
        installFlag: false,
        custom: false,
        wizard: false,
        json: false,
      }),
    ).toBe("install");
    expect(
      installQuestion({
        installFlag: true,
        custom: true,
        wizard: false,
        json: true,
      }),
    ).toBe("install");
  });

  const CUSTOM = { "template-repo": "example-org/custom", type: undefined };

  effectTest(
    "a custom repository is installed only on a yes: declined, nothing is run in the project but git init",
    () =>
      Effect.gen(function* () {
        const declined = world({ answers: [false] });
        const exit = yield* ending(CUSTOM, declined);
        expect(questions(declined)).toEqual(["Install dependencies?"]);
        expect(commands(declined)).toEqual([GIT_INIT]);
        expect(documentOf(exit)).toMatchObject({
          template: "Custom",
          type: "standalone",
          dependenciesInstalled: false,
        });

        const accepted = world({ answers: [true] });
        expect(documentOf(yield* ending(CUSTOM, accepted))).toMatchObject({
          dependenciesInstalled: true,
        });
        expect(commands(accepted)).toEqual([INSTALL, GIT_INIT]);
        expect(accepted.fetched).toEqual([CUSTOM_REPOSITORY]);
      }),
  );

  effectTest(
    "under JSON a custom repository is neither asked about nor installed; --install installs it, asking nothing",
    () =>
      Effect.gen(function* () {
        const json = world();
        const exit = yield* ending({ ...CUSTOM, output: "json" }, json);
        expect(questions(json)).toEqual([]);
        expect(commands(json)).toEqual([GIT_INIT]);
        expect(documentOf(exit)).toMatchObject({
          dependenciesInstalled: false,
        });

        for (const output of ["json", "text"] as const) {
          const flagged = world();
          expect(
            documentOf(
              yield* ending({ ...CUSTOM, install: true, output }, flagged),
            ),
          ).toMatchObject({ dependenciesInstalled: true });
          expect(questions(flagged)).toEqual([]);
          expect(commands(flagged)).toEqual([INSTALL, GIT_INIT]);
        }
      }),
  );

  effectTest(
    "--no-install is --skip-install, for a catalogue template too; with no package.json nothing is asked and nothing installed, --install or not",
    () =>
      Effect.gen(function* () {
        for (const given of [{ install: false }, { "skip-install": true }]) {
          const w = world();
          expect(documentOf(yield* ending(given, w))).toMatchObject({
            dependenciesInstalled: false,
          });
          expect(commands(w)).toEqual([GIT_INIT]);
        }
        const bare = world({ templateFiles: { "src/main.ts": "" } });
        expect(
          documentOf(yield* ending({ ...CUSTOM, install: true }, bare)),
        ).toMatchObject({ dependenciesInstalled: false });
        expect(questions(bare)).toEqual([]);
        expect(commands(bare)).toEqual([GIT_INIT]);
      }),
  );

  effectTest(
    "an install that fails, no package manager, and a lockfile of a manager that is not installed are warnings: the command goes on",
    () =>
      Effect.gen(function* () {
        const failing = world({
          script: ([, verb]) => ({
            exitCode: verb === "install" ? 1 : 0,
            stderr: "",
          }),
        });
        expect(documentOf(yield* ending({}, failing))).toMatchObject({
          dependenciesInstalled: false,
        });
        expect(texts(failing)).toContain(
          "Failed to install dependencies. Run `bun install` manually.",
        );
        expect(texts(failing)).toContain("Initialized git repository.");
        expect(failing.progress.running()).toBe(0);

        const none = world({ installed: [] });
        expect(documentOf(yield* ending({}, none))).toMatchObject({
          dependenciesInstalled: false,
        });
        expect(texts(none)).toContain(
          "No package manager found on PATH. Install bun, npm, pnpm, or yarn, then install dependencies in the new project.",
        );
        expect(commands(none)).toEqual([GIT_INIT]);

        const lockfile = world({
          installed: ["npm"],
          templateFiles: { ...TEMPLATE_FILES, "pnpm-lock.yaml": "" },
        });
        expect(documentOf(yield* ending({}, lockfile))).toMatchObject({
          dependenciesInstalled: true,
        });
        expect(texts(lockfile)).toContain(
          "Template ships a pnpm lockfile but pnpm isn't installed — using npm. Lockfile will be regenerated.",
        );
        expect(commands(lockfile)).toEqual([
          `npm install in ${PROJECT}`,
          GIT_INIT,
        ]);
      }),
  );
});

describe("scripts init: a template that reaches out of the project", () => {
  effectTest(
    "a .bunny the template ships as a link out of the project is removed as a link with the template's history: what it points at stays, and the command goes on",
    () =>
      Effect.gen(function* () {
        const w = world({
          afterFetch: (files) => {
            files.write("/elsewhere/script.json", '{"id":4242}');
            files.link(`${PROJECT}/.bunny`, "/elsewhere");
          },
        });
        const exit = yield* ending({ "skip-install": true }, w);
        expect(Exit.isSuccess(exit)).toBe(true);
        expect(w.files.exists(`${PROJECT}/.bunny`)).toBe(false);
        expect(w.files.read("/elsewhere/script.json")?.content).toBe(
          '{"id":4242}',
        );
        expect(w.files.read(CONFIG)?.content).toBe(madeFile());
        expect(commands(w)).toEqual([GIT_INIT]);
      }),
  );

  effectTest(
    "a .gitignore that leads out fails the command after git init: nothing is written outside",
    () =>
      Effect.gen(function* () {
        const w = world({
          afterFetch: (files) => {
            files.removeTree(`${PROJECT}/.gitignore`);
            files.link(`${PROJECT}/.gitignore`, "/elsewhere/ignored");
          },
        });
        expect(
          failureOf(yield* ending({ "skip-install": true }, w)),
        ).toMatchObject({
          _tag: "UnsafeProjectPath",
          path: `${PROJECT}/.gitignore`,
        });
        expect(w.files.read("/elsewhere/ignored")).toBeUndefined();
        expect(commands(w)).toEqual([GIT_INIT]);
      }),
  );

  effectTest(
    "an id a template ships in its own link file does not survive: .bunny is removed with the template's history, and bunny.jsonc records the project",
    () =>
      Effect.gen(function* () {
        const w = world({
          templateFiles: {
            ...TEMPLATE_FILES,
            ".bunny/script.json": '{"id":4242,"name":"someone-elses"}',
          },
        });
        yield* ending({ "skip-install": true }, w);
        expect(w.files.exists(`${PROJECT}/.bunny`)).toBe(false);
        expect(w.files.read(CONFIG)?.content).toBe(madeFile());
      }),
  );
});

describe("scripts init: creating the script", () => {
  const DEPLOY = { deploy: true, "skip-install": true };

  effectTest(
    "--deploy creates the script named after the directory, with a pull zone, records it in the project's bunny.jsonc and reports it",
    () =>
      Effect.gen(function* () {
        const w = world();
        const exit = yield* ending({ ...DEPLOY, output: "json" }, w);
        expect(w.created).toEqual([
          {
            name: "my-script",
            kind: "standalone",
            pullZone: Option.some({ name: Option.none() }),
          },
        ]);
        expect(documentOf(exit)).toEqual({
          directory: "my-script",
          type: "standalone",
          template: "Empty",
          githubActions: false,
          dependenciesInstalled: false,
          script: { id: MADE, name: "my-script", hostname: OWN },
        });
        expect(w.files.read(CONFIG)?.content).toBe(RECORDED);
        expect(w.files.exists(LINK)).toBe(false);
        expect(texts(w)).toEqual([
          'Created project from "Empty" template.',
          "Initialized git repository.",
          'Created script "my-script" (ID: 9001).',
          "Wrote the scripts section of my-script/bunny.jsonc (script 9001). Commit it: without it, deploy --force creates another script.",
          `  URL: ${OWN}`,
          "",
          "Project created in my-script",
          "  cd my-script",
        ]);
        // Nobody reads: no question, no browser.
        expect(questions(w)).toEqual([]);
        expect(w.opened).toEqual([]);
      }),
  );

  effectTest(
    "an address the API sends empty is printed as sent in the document, and is no address for a person: no URL line, no browser",
    () =>
      Effect.gen(function* () {
        const json = world({ creation: "with an empty address" });
        expect(
          documentOf(yield* ending({ ...DEPLOY, output: "json" }, json)),
        ).toMatchObject({
          script: { id: MADE, name: "my-script", hostname: "" },
        });
        const read = world({
          terminal: "both",
          creation: "with an empty address",
          answers: [""],
        });
        yield* ending(DEPLOY, read);
        expect(texts(read).join("\n")).not.toContain("URL:");
        expect(questions(read)).toEqual([
          "Custom domain (leave blank to skip):",
        ]);
        expect(read.opened).toEqual([]);
      }),
  );

  effectTest(
    "an interrupt during the creation waits for it and for the write: the script is recorded and said, then the command ends as interrupted, with no warning and nothing after",
    () =>
      Effect.gen(function* () {
        const gate = yield* Deferred.make<void>();
        const w = world({ gate });
        const fiber = yield* Effect.fork(
          Effect.provide(Effect.exit(runInit(args(DEPLOY), CWD)), w.layer),
        );
        yield* Deferred.await(w.creating);
        expect(w.progress.running()).toBe(1);
        // The interrupt is sent while the creation waits; it is let through only once the region ends.
        const interrupting = yield* Effect.fork(Fiber.interrupt(fiber));
        yield* Deferred.succeed(gate, undefined);
        const ended = yield* Fiber.join(interrupting);
        expect(Exit.isInterrupted(ended)).toBe(true);
        expect(w.progress.running()).toBe(0);
        expect(w.files.read(CONFIG)?.content).toBe(RECORDED);
        const said = texts(w).join("\n");
        expect(said).toContain('Created script "my-script" (ID: 9001).');
        expect(said).toContain(
          "Wrote the scripts section of my-script/bunny.jsonc (script 9001).",
        );
        expect(said).not.toContain("Could not create script");
        expect(said).not.toContain("Project created");
      }),
  );

  effectTest(
    "with CI kept, the secret to add is said after the script's address",
    () =>
      Effect.gen(function* () {
        const w = world();
        yield* ending({ ...DEPLOY, "github-actions": true }, w);
        expect(texts(w).slice(4, 8)).toEqual([
          `  URL: ${OWN}`,
          "",
          "Before pushing to GitHub, add this secret to your repo:",
          "  SCRIPT_ID = 9001",
        ]);
      }),
  );

  effectTest(
    "with someone reading, the custom domain is asked, then the browser offered; a blank domain and a cancelled one are no domain",
    () =>
      Effect.gen(function* () {
        for (const domain of ["", CANCEL]) {
          const w = world({ terminal: "both", answers: [domain, true] });
          yield* ending(DEPLOY, w);
          expect(questions(w)).toEqual([
            "Custom domain (leave blank to skip):",
            "Open script in browser?",
          ]);
          expect(w.opened).toEqual([OWN]);
          expect(w.runningAtQuestions).toEqual([0, 0]);
        }
      }),
  );

  effectTest(
    "a custom domain is set up with hints that name the script by --id, since the caller is outside the project",
    () =>
      Effect.gen(function* () {
        const w = world({
          terminal: "both",
          answers: ["shop.example.net", false, true],
        });
        yield* ending(DEPLOY, w);
        // No certificate yet: the browser is offered the script's own address, not the domain.
        expect(w.opened).toEqual([OWN]);
        const said = texts(w);
        expect(said).toContain("Added shop.example.net to pull zone 9002.");
        expect(said).toContain(
          "  bunny scripts domains ssl shop.example.net --id 9001",
        );
        expect(questions(w)).toEqual([
          "Custom domain (leave blank to skip):",
          "Wait for DNS and enable HTTPS now?",
          "Open script in browser?",
        ]);
      }),
  );

  const ZONE: FoundDnsZone = {
    id: 77,
    domain: "example.net",
    delegated: true,
    nameservers: ["kiki.bunny.net", "coco.bunny.net"],
  };

  effectTest(
    "a domain whose record Bunny DNS sets gets its certificate at once: the browser is offered the domain, and the working directory is never linked to the DNS zone",
    () =>
      Effect.gen(function* () {
        const w = world({
          terminal: "both",
          answers: ["shop.example.net", true],
          bunnyDns: { zone: Option.some(ZONE), record: "created" },
        });
        yield* ending(DEPLOY, w);
        expect(w.opened).toEqual(["https://shop.example.net"]);
        // `linkDirectory` dies in this world: the caller is outside the project, so its DNS zone is not linked from here.
        expect(w.dnsCalls).toEqual([
          "findZone shop.example.net",
          "offerRecord shop.example.net to 9002",
        ]);
        expect(questions(w)).toEqual([
          "Custom domain (leave blank to skip):",
          "Open script in browser?",
        ]);
      }),
  );

  effectTest(
    "a setup that cannot be finished is a warning with how to retry later, naming the script; the command goes on and offers the script's own address",
    () =>
      Effect.gen(function* () {
        const w = world({
          terminal: "both",
          answers: ["shop.example.net", true],
          bunnyDns: {
            zone: Option.some(ZONE),
            record: new BunnyDnsFailed({ code: "ECONNRESET" }),
          },
        });
        const exit = yield* ending(DEPLOY, w);
        expect(Exit.isSuccess(exit)).toBe(true);
        const said = texts(w);
        const at = said.indexOf(
          "Couldn't finish setting up shop.example.net: The Bunny DNS request could not be completed (ECONNRESET).",
        );
        expect(at).toBeGreaterThan(-1);
        expect(said.slice(at + 1, at + 3)).toEqual([
          "  Retry later: bunny scripts domains add shop.example.net --id 9001 --wait",
          "",
        ]);
        expect(w.opened).toEqual([OWN]);
      }),
  );

  effectTest(
    "a domain that cannot be added is a warning with the command to run again, naming the script",
    () =>
      Effect.gen(function* () {
        const w = world({
          terminal: "both",
          answers: ["shop.example.net", false],
          faults: [
            {
              operation: "add",
              failure: new ApiRejected({
                operation: "pullZonePublicAddHostname",
                status: 400,
                message: "The hostname is already registered.",
              }),
            },
          ],
        });
        yield* ending(DEPLOY, w);
        const said = texts(w);
        const at = said.indexOf(
          "Couldn't add shop.example.net: The hostname is already registered.",
        );
        expect(at).toBeGreaterThan(-1);
        expect(said[at + 1]).toBe(
          "  Retry: bunny scripts domains add shop.example.net --id 9001",
        );
        expect(w.dnsCalls).toEqual([]);
      }),
  );

  effectTest(
    "--verbose reaches the setup: a skipped Bunny DNS check is said under it, and only under it",
    () =>
      Effect.gen(function* () {
        const bunnyDns = {
          zone: new BunnyDnsUnavailable({ reason: "ENOTFOUND" }),
        };
        const SAID = "  Bunny DNS check skipped: ENOTFOUND";
        const loud = world({
          terminal: "both",
          answers: ["shop.example.net", false, false],
          bunnyDns,
        });
        yield* ending({ ...DEPLOY, verbose: true }, loud);
        expect(texts(loud)).toContain(SAID);
        const quiet = world({
          terminal: "both",
          answers: ["shop.example.net", false, false],
          bunnyDns,
        });
        yield* ending(DEPLOY, quiet);
        expect(texts(quiet)).not.toContain(SAID);
      }),
  );

  effectTest(
    "with stdout a terminal and stdin not, the creation step still asks: it decides on who reads; an unanswered domain question is a blank domain, and a browser offer answered no opens nothing",
    () =>
      Effect.gen(function* () {
        const w = world({ terminal: "stdout", answers: [CANCEL, false] });
        const exit = yield* ending(DEPLOY, w);
        expect(Exit.isSuccess(exit)).toBe(true);
        expect(questions(w)).toEqual([
          "Custom domain (leave blank to skip):",
          "Open script in browser?",
        ]);
        // Someone reads: no `URL:` line, which is for a run nobody watches.
        expect(texts(w).join("\n")).not.toContain("URL:");
        expect(w.opened).toEqual([]);
      }),
  );

  effectTest(
    "not logged in, and a creation the API refuses: a warning with the hint to retry, the project made, exit 0, no script in the document",
    () =>
      Effect.gen(function* () {
        const loggedOut = world({ loggedIn: false });
        const exit = yield* ending({ ...DEPLOY, output: "json" }, loggedOut);
        expect(Exit.isSuccess(exit)).toBe(true);
        expect(documentOf(exit)).not.toHaveProperty("script");
        expect(loggedOut.created).toEqual([]);
        expect(texts(loggedOut).slice(2)).toEqual([
          "Could not create script on bunny.net: Not logged in.",
          "  Run `bunny scripts create` from the project directory to retry.",
          "",
          "Project created in my-script",
          "  cd my-script",
        ]);
        // No step is shown for a creation that is not sent.
        expect(
          loggedOut.progress.events().map((event) => event.label),
        ).not.toContain('Creating script "my-script"...');

        const refused = world({ creation: "refused" });
        expect(Exit.isSuccess(yield* ending(DEPLOY, refused))).toBe(true);
        expect(texts(refused)).toContain(
          "Could not create script on bunny.net: The script name is not valid.",
        );
        expect(refused.progress.running()).toBe(0);
        // The section as step 7 wrote it: no id.
        expect(refused.files.read(CONFIG)?.content).toBe(madeFile());
      }),
  );

  effectTest(
    "a creation answered in a form that cannot be read: the warning says the script may exist, and the hint is to look, not to create again",
    () =>
      Effect.gen(function* () {
        const w = world({ creation: "unread" });
        const exit = yield* ending(DEPLOY, w);
        expect(Exit.isSuccess(exit)).toBe(true);
        expect(texts(w).slice(2, 4)).toEqual([
          'Could not confirm the script on bunny.net: bunny.net answered the creation of "my-script" with success, in a form this version of the CLI cannot read: the script may exist.',
          "  Run `bunny scripts list` before creating it again: a second script of that name may be made.",
        ]);
        expect(texts(w).join("\n")).not.toContain("bunny scripts create");
        expect(texts(w).join("\n")).not.toContain("Could not create script");
      }),
  );

  effectTest(
    "a script created and not recorded fails the command, exit 1: create's warning, then create's error, with the path as the person reads it; nothing more is asked, and no project line",
    () =>
      Effect.gen(function* () {
        // Someone is reading: were the step to go on, the custom-domain question would open with no answer scripted.
        const w = world({
          terminal: "both",
          afterCreation: (files) => files.removeTree(CONFIG),
        });
        const failure = failureOf(yield* ending(DEPLOY, w));
        expect(failure).toMatchObject({
          _tag: "NewScriptNotRecorded",
          id: MADE,
          path: "my-script/bunny.jsonc",
          reason: { kind: "gone" },
        });
        expect(
          failure?._tag === "NewScriptNotRecorded" &&
            initErrors.NewScriptNotRecorded(failure),
        ).toEqual({
          message:
            'Created script "my-script" (9001), but could not record it in my-script/bunny.jsonc.',
          hint: "The script exists: do not create it again.",
        });
        expect(texts(w).slice(3)).toEqual([
          'Script "my-script" (9001) was created, and my-script/bunny.jsonc was not written (the file is no longer there). Put my-script/bunny.jsonc back with "id": 9001, "pullZones": [{ "id": 9002, "name": "my-script-zone" }] in its scripts section.',
        ]);
        expect(texts(w).join("\n")).not.toContain("to retry");
        expect(questions(w)).toEqual([]);
      }),
  );

  effectTest(
    "a bug inside the creation step ends the command as a bug: it is not turned into the warning",
    () =>
      Effect.gen(function* () {
        const w = world({ creation: "dies" });
        const exit = yield* ending(DEPLOY, w, true);
        expect(Exit.isFailure(exit) && Cause.isDie(exit.cause)).toBe(true);
        expect(texts(w).join("\n")).not.toContain("Could not create script");
        expect(w.progress.running()).toBe(0);
      }),
  );
});

/** A `bunny.jsonc` with this CLI's version and the given `scripts` section, as text. */
const sectionFile = (scripts: string): string =>
  `{\n  "version": "2026-05-11",\n  "scripts": ${scripts}\n}\n`;

/** A template's section holding the three keys of the account and a name that is not the project's. */
const RECORDS =
  '{\n    "id": 4101,\n    "name": "template-script",\n    "type": "standalone",\n    "pullZones": [{ "id": 4102 }],\n    "assets": { "directory": "public", "binding": "template-assets" }\n  }';

/** The same, with a comment beside the id: the records cannot be taken out. */
const recordsCommented = (type: string) =>
  `{\n    "id": 4101, // the template's\n    "name": "template-script",${type}\n    "pullZones": [{ "id": 4102 }],\n    "assets": { "directory": "public", "binding": "template-assets" }\n  }`;

/** What the template's records read as. */
const HELD = 'script 4101, 1 pull zone and storage zone "template-assets"';
const HELD_KEYS =
  "scripts.id, scripts.pullZones and scripts.assets.binding (the template's)";

/** A template that ships `bunny.jsonc` with `text`, and nothing to install. */
const shipping = (text: string): Options => ({
  templateFiles: { "src/main.ts": "", "bunny.jsonc": text },
});

const REMOVED_LINES = [
  "Removed scripts.id (4101) from my-script/bunny.jsonc: it named the template's script.",
  "Removed scripts.pullZones from my-script/bunny.jsonc: it listed 1 pull zone of the template's.",
  "Removed scripts.assets.binding (\"template-assets\") from my-script/bunny.jsonc: it named the template's storage zone; `bunny scripts deploy` derives one from the script's name.",
];

const NOT_INITIALIZED = "Git was not initialized in my-script.";

/** The refusal the command ended with, as a person reads it; nothing when it ended otherwise. */
const refusalSaid = <A, E extends { readonly _tag: string }>(
  exit: Exit.Exit<A, E | InitRefused>,
) => {
  const failure = failureOf(exit);
  return failure !== undefined && failure instanceof InitRefused
    ? initErrors.InitRefused(failure)
    : undefined;
};

/** The decoded section of the project's file: what any later command reads. */
const sectionOf = (w: World) => {
  const decoded = decodeScriptsConfig(w.files.read(CONFIG)?.content ?? "");
  return decoded.kind === "config" ? decoded.value : decoded.kind;
};

/** The configuration service, counting the rewrites it is asked for. */
const counting =
  (count: { rewrites: number; creates: number }) =>
  (service: ProjectConfigService): ProjectConfigService => ({
    ...service,
    rewrite: (file, change) => {
      count.rewrites += 1;
      return service.rewrite(file, change);
    },
    createIn: (directory, text) => {
      count.creates += 1;
      return service.createIn(directory, text);
    },
  });

describe("scripts init: the record in bunny.jsonc (step 7)", () => {
  effectTest(
    "a template's id, zones and binding are removed and its name replaced, each with a warning, in one write; git runs after",
    () =>
      Effect.gen(function* () {
        const count = { rewrites: 0, creates: 0 };
        const w = world({
          ...shipping(sectionFile(RECORDS)),
          config: counting(count),
        });
        const exit = yield* ending({}, w);
        expect(Exit.isSuccess(exit)).toBe(true);
        expect(w.captured.stderr()).toEqual([
          'success: Created project from "Empty" template.',
          ...REMOVED_LINES.map((line) => `warn: ${line}`),
          'warn: Replaced scripts.name in my-script/bunny.jsonc with "my-script" (the template\'s was "template-script").',
          "success: Initialized git repository.",
          "success: Project created in my-script",
          "dim:   cd my-script",
        ]);
        expect(count).toEqual({ rewrites: 1, creates: 0 });
        expect(sectionOf(w)).toEqual({
          name: "my-script",
          type: "standalone",
          assets: { directory: "public" },
        });
        expect(commands(w)).toEqual([GIT_INIT]);
      }),
  );

  effectTest(
    "an id or a binding that cannot be printed: the line names the key alone, with nothing in brackets",
    () =>
      Effect.gen(function* () {
        const rows: ReadonlyArray<readonly [string, string]> = [
          ["1.5", "7"],
          ['"5"', "null"],
          ["9007199254740993", '{ "zone": 1 }'],
        ];
        for (const [id, binding] of rows) {
          const w = world(
            shipping(
              sectionFile(
                `{\n    "id": ${id},\n    "name": "my-script",\n    "type": "standalone",\n    "assets": { "directory": "public", "binding": ${binding} }\n  }`,
              ),
            ),
          );
          const exit = yield* ending({}, w);
          expect(Exit.isSuccess(exit)).toBe(true);
          expect([id, texts(w).slice(1, 3)]).toEqual([
            id,
            [
              "Removed scripts.id from my-script/bunny.jsonc: it named the template's script.",
              "Removed scripts.assets.binding from my-script/bunny.jsonc: it named the template's storage zone; `bunny scripts deploy` derives one from the script's name.",
            ],
          ]);
          expect(sectionOf(w)).toEqual({
            name: "my-script",
            type: "standalone",
            assets: { directory: "public" },
          });
        }
      }),
  );

  effectTest(
    "a name equal to the directory's, a type and no record: nothing is written and nothing said",
    () =>
      Effect.gen(function* () {
        const text = sectionFile(
          '{ "name": "my-script", "type": "standalone" }',
        );
        const count = { rewrites: 0, creates: 0 };
        const w = world({ ...shipping(text), config: counting(count) });
        yield* ending({}, w);
        expect(count).toEqual({ rewrites: 0, creates: 0 });
        expect(w.files.read(CONFIG)?.content).toBe(text);
        expect(texts(w)).toEqual([
          'Created project from "Empty" template.',
          "Initialized git repository.",
          "",
          "Project created in my-script",
          "  cd my-script",
        ]);
      }),
  );

  effectTest(
    "an empty pullZones names no zone of the template's: it is removed with the rest, and no line says it listed 0 pull zones",
    () =>
      Effect.gen(function* () {
        const w = world(
          shipping(
            sectionFile(
              '{\n    "name": "my-script",\n    "type": "standalone",\n    "pullZones": []\n  }',
            ),
          ),
        );
        yield* ending({}, w);
        expect(sectionOf(w)).toEqual({ name: "my-script", type: "standalone" });
        expect(texts(w).join("\n")).not.toContain("pullZones");
      }),
  );

  effectTest(
    "a bunny.jsonc above a project made with no file of its own: the project's file is made, and one line says the one above is no longer used in it",
    () =>
      Effect.gen(function* () {
        const w = world({
          afterFetch: (files) =>
            files.write(
              `${CWD}/bunny.jsonc`,
              sectionFile('{ "name": "outer" }'),
            ),
        });
        yield* ending({ "skip-install": true }, w);
        expect(w.captured.stderr()).toContain(
          "warn: bunny.jsonc is not used in my-script: my-script now has its own bunny.jsonc.",
        );
        expect(w.files.read(CONFIG)?.content).toBe(madeFile());
      }),
  );

  effectTest(
    "a directory's name the section cannot hold: the template's name is removed, with the line that says so, and none written",
    () =>
      Effect.gen(function* () {
        const w = world(
          shipping(
            sectionFile('{ "name": "template-script", "type": "standalone" }'),
          ),
        );
        const exit = yield* ending({ name: "my​script" }, w);
        expect(Exit.isSuccess(exit)).toBe(true);
        expect(texts(w)).toContain(
          'Removed scripts.name ("template-script") from my​script/bunny.jsonc: the directory\'s name ("my\\u{200b}script") is not one bunny.jsonc can hold; left there, the template\'s would name the script.',
        );
        const decoded = decodeScriptsConfig(
          w.files.read(`${CWD}/my​script/bunny.jsonc`)?.content ?? "",
        );
        expect(decoded.kind === "config" && decoded.value).toEqual({
          type: "standalone",
        });
      }),
  );

  effectTest(
    "a template's type that is not the kind asked for is kept, and said once, after step 9, in its two forms",
    () =>
      Effect.gen(function* () {
        const text = sectionFile(
          '{ "name": "my-script", "type": "middleware" }',
        );
        const plain = world(shipping(text));
        const exit = yield* ending({}, plain);
        expect(documentOf(exit)).toMatchObject({ type: "standalone" });
        const line =
          'my-script/bunny.jsonc keeps "type": "middleware" from the template: `bunny scripts create` and `bunny scripts deploy --force` create a middleware script from it. Set "type": "standalone" there to create a standalone one.';
        expect(texts(plain).filter((said) => said === line)).toHaveLength(1);
        expect(texts(plain).slice(-4)).toEqual([
          line,
          "",
          "Project created in my-script",
          "  cd my-script",
        ]);

        const deployed = world(shipping(text));
        yield* ending({ deploy: true }, deployed);
        expect(deployed.created).toMatchObject([{ kind: "standalone" }]);
        const said = texts(deployed);
        expect(said.slice(-4)).toEqual([
          'my-script/bunny.jsonc keeps "type": "middleware" from the template, though script 9001 was created as standalone. Set "type": "standalone" there so that the file says what the script is.',
          "",
          "Project created in my-script",
          "  cd my-script",
        ]);
        // `create`'s own lines of a kept type are not `init`'s.
        expect(said.join("\n")).not.toContain("the script was created as");
      }),
  );

  effectTest(
    "a custom repository without --type takes the section's type: the document, the creation and the file agree, and nothing is said of the type",
    () =>
      Effect.gen(function* () {
        const w = world(
          shipping(
            sectionFile('{ "name": "my-script", "type": "middleware" }'),
          ),
        );
        const exit = yield* ending(
          {
            "template-repo": "example-org/custom",
            type: undefined,
            deploy: true,
          },
          w,
        );
        expect(documentOf(exit)).toMatchObject({ type: "middleware" });
        expect(w.created).toMatchObject([{ kind: "middleware" }]);
        expect(texts(w).join("\n")).not.toContain('keeps "type"');
      }),
  );

  effectTest(
    "a type-only link the install wrote is removed once the project is recorded, with its line; one that cannot be removed is create's warning, exit 0",
    () =>
      Effect.gen(function* () {
        const writeLink = (files: MemoryFiles) =>
          files.write(LINK, '{\n  "scriptType": 1\n}\n');
        const w = world({ onInstall: writeLink });
        yield* ending({}, w);
        expect(w.files.exists(LINK)).toBe(false);
        expect(w.captured.stderr()).toContain(
          "success: Removed my-script/.bunny/script.json: it named no script, and my-script/bunny.jsonc now records the project.",
        );

        const kept = world({
          onInstall: writeLink,
          directoryRefusals: { remove: "EACCES" },
        });
        const exit = yield* ending({}, kept);
        expect(Exit.isSuccess(exit)).toBe(true);
        expect(kept.captured.stderr()).toContain(
          "warn: Could not remove my-script/.bunny/script.json (EACCES). It is no longer read: remove it.",
        );
      }),
  );

  effectTest(
    "the same link beside a template's file that needs no change: no rewrite, and still the link removed and its line",
    () =>
      Effect.gen(function* () {
        const count = { rewrites: 0, creates: 0 };
        const w = world({
          templateFiles: {
            ...TEMPLATE_FILES,
            "bunny.jsonc": sectionFile(
              '{ "name": "my-script", "type": "standalone" }',
            ),
          },
          onInstall: (files) => files.write(LINK, '{"scriptType":1}'),
          config: counting(count),
        });
        yield* ending({}, w);
        expect(count.rewrites).toBe(0);
        expect(w.files.exists(LINK)).toBe(false);
        expect(texts(w)).toContain(
          "Removed my-script/.bunny/script.json: it named no script, and my-script/bunny.jsonc now records the project.",
        );
      }),
  );

  effectTest(
    "the record's region: an interrupt that arrives while its first line is printed waits for the rest of its lines; the file is written",
    () =>
      Effect.gen(function* () {
        const reached = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        let held = false;
        const w = world({
          ...shipping(sectionFile(RECORDS)),
          output: (given) => ({
            ...given,
            warn: (text) =>
              held
                ? given.warn(text)
                : Effect.zipRight(
                    Effect.zipRight(
                      Effect.sync(() => {
                        held = true;
                      }),
                      Effect.zipRight(
                        Deferred.succeed(reached, undefined),
                        Deferred.await(release),
                      ),
                    ),
                    given.warn(text),
                  ),
          }),
        });
        const fiber = yield* Effect.fork(
          Effect.provide(Effect.exit(runInit(args(), CWD)), w.layer),
        );
        yield* Deferred.await(reached);
        const interrupting = yield* Effect.fork(Fiber.interrupt(fiber));
        yield* Deferred.succeed(release, undefined);
        expect(Exit.isInterrupted(yield* Fiber.join(interrupting))).toBe(true);
        expect(texts(w).slice(1)).toEqual([
          ...REMOVED_LINES,
          'Replaced scripts.name in my-script/bunny.jsonc with "my-script" (the template\'s was "template-script").',
        ]);
        expect(sectionOf(w)).toMatchObject({ name: "my-script" });
        expect(commands(w)).toEqual([]);
      }),
  );

  effectTest(
    "a template's name that already is the directory's, with a comment beside it: recorded, exit 0, the comment kept",
    () =>
      Effect.gen(function* () {
        const text = sectionFile(
          '{\n    "id": 4101,\n    "name": "my-script", // the project\n    "type": "standalone"\n  }',
        );
        const w = world(shipping(text));
        const exit = yield* ending({}, w);
        expect(Exit.isSuccess(exit)).toBe(true);
        expect(w.files.read(CONFIG)?.content).toContain(
          '"name": "my-script", // the project',
        );
        expect(sectionOf(w)).toEqual({ name: "my-script", type: "standalone" });
        expect(commands(w)).toContain(GIT_INIT);
      }),
  );

  effectTest(
    "the record's region, refused: an interrupt that arrives while the first removal line of a refusal is printed waits for the rest of its lines; the removals stay written",
    () =>
      Effect.gen(function* () {
        const reached = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        let held = false;
        const w = world({
          templateFiles: {
            ...TEMPLATE_FILES,
            "bunny.jsonc": sectionFile(RECORDS),
          },
          onInstall: (files) => files.write(LINK, '{"id":77}'),
          output: (given) => ({
            ...given,
            warn: (text) =>
              held || !text.startsWith("Removed scripts.id")
                ? given.warn(text)
                : Effect.zipRight(
                    Effect.zipRight(
                      Effect.sync(() => {
                        held = true;
                      }),
                      Effect.zipRight(
                        Deferred.succeed(reached, undefined),
                        Deferred.await(release),
                      ),
                    ),
                    given.warn(text),
                  ),
          }),
        });
        const fiber = yield* Effect.fork(
          Effect.provide(Effect.exit(runInit(args(), CWD)), w.layer),
        );
        yield* Deferred.await(reached);
        const interrupting = yield* Effect.fork(Fiber.interrupt(fiber));
        yield* Deferred.succeed(release, undefined);
        expect(Exit.isInterrupted(yield* Fiber.join(interrupting))).toBe(true);
        expect(texts(w).slice(-5)).toEqual([
          ...REMOVED_LINES,
          'Removed scripts.name ("template-script") from my-script/bunny.jsonc: left there, the template\'s would name the script.',
          NOT_INITIALIZED,
        ]);
        expect(sectionOf(w)).toEqual({
          type: "standalone",
          assets: { directory: "public" },
        });
        expect(commands(w)).not.toContain(GIT_INIT);
      }),
  );

  effectTest(
    "an Output that dies on the first line of the record: the line is dropped, the record stands, and init goes on to exit 0",
    () =>
      Effect.gen(function* () {
        let died = false;
        const w = world({
          ...shipping(sectionFile(RECORDS)),
          output: (given) => ({
            ...given,
            warn: (text) =>
              died
                ? given.warn(text)
                : Effect.zipRight(
                    Effect.sync(() => {
                      died = true;
                    }),
                    Effect.die(new Error("the output broke")),
                  ),
          }),
        });
        const exit = yield* ending({}, w);
        expect(died).toBe(true);
        expect(Exit.isSuccess(exit)).toBe(true);
        expect(sectionOf(w)).toMatchObject({ name: "my-script" });
        expect(sectionOf(w)).not.toHaveProperty("id");
        expect(commands(w)).toContain(GIT_INIT);
      }),
  );

  effectTest(
    "an Output that dies on the first line of a refusal: the line is dropped, and the refusal is still the command's, exit 1 and no defect",
    () =>
      Effect.gen(function* () {
        let died = false;
        const text = sectionFile(recordsCommented(""));
        const w = world({
          ...shipping(text),
          output: (given) => ({
            ...given,
            warn: (line) =>
              died
                ? given.warn(line)
                : Effect.zipRight(
                    Effect.sync(() => {
                      died = true;
                    }),
                    Effect.die(new Error("the output broke")),
                  ),
          }),
        });
        const exit = yield* ending({}, w);
        expect(died).toBe(true);
        expect(failureOf(exit)).toMatchObject({ _tag: "InitRefused" });
        expect(Exit.isFailure(exit) && Cause.isDie(exit.cause)).toBe(false);
        expect(w.files.read(CONFIG)?.content).toBe(text);
      }),
  );

  effectTest(
    "the text at the write is the one taken out of, and its lines say what it held then",
    () =>
      Effect.gen(function* () {
        const w = world({
          ...shipping(sectionFile(RECORDS)),
          config: (service, files) => ({
            ...service,
            rewrite: (file, change) =>
              Effect.zipRight(
                Effect.sync(() =>
                  files.write(
                    CONFIG,
                    (files.read(CONFIG)?.content ?? "").replace("4101", "4106"),
                  ),
                ),
                service.rewrite(file, change),
              ),
          }),
        });
        yield* ending({}, w);
        expect(texts(w)).toContain(
          "Removed scripts.id (4106) from my-script/bunny.jsonc: it named the template's script.",
        );
        expect(sectionOf(w)).not.toHaveProperty("id");
      }),
  );

  effectTest(
    "a file gone, or a link put at its name, between the gather and the write is `changed`, exit 1, with the suffix that names the template's records; nothing is written through the link",
    () =>
      Effect.gen(function* () {
        const swaps: ReadonlyArray<
          readonly [string, (files: MemoryFiles) => void]
        > = [
          ["gone", (files) => files.removeTree(CONFIG)],
          [
            "a link",
            (files) => {
              files.write("/elsewhere/bunny.jsonc", sectionFile(RECORDS));
              files.removeTree(CONFIG);
              files.link(CONFIG, "/elsewhere/bunny.jsonc");
            },
          ],
        ];
        for (const [name, swap] of swaps) {
          const w = world({
            ...shipping(sectionFile(RECORDS)),
            config: (service, files) => ({
              ...service,
              rewrite: (file, change) =>
                Effect.zipRight(
                  Effect.sync(() => swap(files)),
                  service.rewrite(file, change),
                ),
            }),
          });
          const exit = yield* ending({}, w);
          expect([name, refusalSaid(exit)]).toEqual([
            name,
            {
              message: `my-script/bunny.jsonc changed while init was recording in it. It names ${HELD} of the template's.`,
              hint: `Check it, remove every ${HELD_KEYS} and set scripts.name to "my-script", then run \`bunny scripts create\` in my-script.`,
            },
          ]);
          expect(commands(w)).toEqual([]);
          expect(
            w.files.read("/elsewhere/bunny.jsonc")?.content ?? "",
          ).not.toContain("my-script");
        }
      }),
  );
});

describe("scripts init: a record refused at step 7", () => {
  /** A refusal's run: exit 1, the project kept, git not run, the line saying so before the error. */
  const refusedRun = (
    options: Options,
    given: Parameters<typeof args>[0] = {},
  ) =>
    Effect.gen(function* () {
      const w = world(options);
      const exit = yield* ending(given, w);
      expect(failureOf(exit)).toMatchObject({ _tag: "InitRefused" });
      expect(commands(w).filter((run) => run === GIT_INIT)).toEqual([]);
      expect(w.files.exists(`${PROJECT}/src/main.ts`)).toBe(true);
      expect(texts(w).join("\n")).not.toContain("Project created");
      return { w, said: refusalSaid(exit) };
    });

  effectTest(
    "a comment beside an account key: records-held, nothing written, no suffix, and the run hint's --type by the section's type: differing, absent and equal",
    () =>
      Effect.gen(function* () {
        const rows: ReadonlyArray<
          readonly [string, string, CreatableKind, string]
        > = [
          [
            "differs",
            '\n    "type": "middleware",',
            "standalone",
            "bunny scripts create --type standalone",
          ],
          [
            "absent",
            "",
            "middleware",
            "bunny scripts create --type middleware",
          ],
          [
            "equal",
            '\n    "type": "standalone",',
            "standalone",
            "bunny scripts create",
          ],
        ];
        for (const [name, type, kind, command] of rows) {
          const text = sectionFile(recordsCommented(type));
          const { w, said } = yield* refusedRun(shipping(text), { type: kind });
          expect([name, said]).toEqual([
            name,
            {
              message: `my-script/bunny.jsonc names ${HELD} of the template's, which cannot be taken out (a comment is beside a key to remove).`,
              hint: `Remove every ${HELD_KEYS} and set scripts.name to "my-script", then run \`${command}\` in my-script.`,
            },
          ]);
          expect(w.files.read(CONFIG)?.content).toBe(text);
          expect(texts(w).slice(1)).toEqual([NOT_INITIALIZED]);
        }
      }),
  );

  effectTest(
    "a file with no section and no version: the hint names the kind, the section having none",
    () =>
      Effect.gen(function* () {
        const { said } = yield* refusedRun(shipping('{ "app": {} }\n'), {
          type: "middleware",
        });
        expect(said).toEqual({
          message:
            "my-script/bunny.jsonc has no version this CLI can add a scripts section under (none).",
          hint: 'Set "version": "2026-05-11" in it, then run `bunny scripts create --type middleware` in my-script.',
        });
      }),
  );

  effectTest(
    "a key written twice beside a name and no account key is the file's invalid sentence, not records-held; its name clause too",
    () =>
      Effect.gen(function* () {
        const { said } = yield* refusedRun(
          shipping(
            sectionFile(
              '{ "name": "template-script", "main": "a.js", "main": "b.js" }',
            ),
          ),
        );
        expect(said).toEqual({
          message:
            "my-script/bunny.jsonc is not a valid scripts configuration (1 issue).",
          hint: '- scripts.main: written more than once\nFix it and set scripts.name to "my-script", then run `bunny scripts create --type standalone` in my-script.',
        });
      }),
  );

  effectTest(
    "read-only: the suffix that names the template's records where the file names a key of the account, with the name clause; with only another name, the name clause alone",
    () =>
      Effect.gen(function* () {
        const { said, w } = yield* refusedRun({
          ...shipping(sectionFile(RECORDS)),
          configRefusals: { write: { [CONFIG]: "EACCES" } },
        });
        expect(said).toEqual({
          message: `my-script/bunny.jsonc cannot take the project's script (the file is read-only). It names ${HELD} of the template's.`,
          hint: `Make the file writable, remove every ${HELD_KEYS} and set scripts.name to "my-script", then run \`bunny scripts create\` in my-script.`,
        });
        expect(w.files.read(CONFIG)?.content).toBe(sectionFile(RECORDS));

        const named = yield* refusedRun({
          ...shipping(
            sectionFile('{ "name": "template-script", "type": "standalone" }'),
          ),
          configRefusals: { write: { [CONFIG]: "EROFS" } },
        });
        expect(named.said).toEqual({
          message:
            "my-script/bunny.jsonc cannot take the project's script (the file is read-only).",
          hint: 'Make the file writable and set scripts.name to "my-script", then run `bunny scripts create` in my-script.',
        });
      }),
  );

  effectTest(
    "no file can be made, and a file that cannot be read: each with its remedy, and the kind named",
    () =>
      Effect.gen(function* () {
        const created = yield* refusedRun({
          configRefusals: { create: { [PROJECT]: "EACCES" } },
        });
        expect(created.said).toEqual({
          message: "bunny.jsonc cannot be created in my-script (EACCES).",
          hint: "Make my-script writable, then run `bunny scripts create --type standalone` in my-script.",
        });
        const unreadable = yield* refusedRun({
          ...shipping(sectionFile(RECORDS)),
          configRefusals: { read: { [CONFIG]: "EACCES" } },
        });
        expect(unreadable.said).toEqual({
          message: "Could not read my-script/bunny.jsonc (EACCES).",
          hint: 'Make my-script/bunny.jsonc readable, remove any scripts.id, scripts.pullZones or scripts.assets.binding of the template\'s and set scripts.name to "my-script" if it has another, then run `bunny scripts create --type standalone` in my-script.',
        });
      }),
  );

  effectTest(
    "a remedy that removes or replaces the file adds no name clause: a file create makes again takes the directory's name (blank, a directory, not an object); a file only fixed keeps it",
    () =>
      Effect.gen(function* () {
        const rows: ReadonlyArray<
          readonly [
            string,
            Options,
            { readonly message: string; readonly hint: string },
          ]
        > = [
          [
            "blank",
            shipping("// nothing yet\n"),
            {
              message: "my-script/bunny.jsonc holds no configuration.",
              hint: "Remove it, then run `bunny scripts create --type standalone` in my-script.",
            },
          ],
          [
            "a directory",
            {
              templateFiles: {
                "src/main.ts": "",
                "bunny.jsonc/keep": "",
              },
            },
            {
              message: "Could not read my-script/bunny.jsonc (EISDIR).",
              hint: "Remove my-script/bunny.jsonc, then run `bunny scripts create --type standalone` in my-script.",
            },
          ],
          [
            "not an object",
            shipping("[]\n"),
            {
              message: "my-script/bunny.jsonc cannot be used (1 issue).",
              hint: "- the file must hold an object\nFix it, then run `bunny scripts create --type standalone` in my-script.",
            },
          ],
          [
            "a syntax error, fixed in place",
            shipping('{ "version": "2026-05-11", '),
            {
              message: "my-script/bunny.jsonc cannot be used (1 issue).",
              hint: '- line 1, column 28: not valid JSONC\nFix it, remove any scripts.id, scripts.pullZones or scripts.assets.binding of the template\'s and set scripts.name to "my-script" if it has another, then run `bunny scripts create --type standalone` in my-script.',
            },
          ],
        ];
        for (const [name, options, expected] of rows) {
          const { said } = yield* refusedRun(options);
          expect([name, said]).toEqual([name, expected]);
        }
      }),
  );

  effectTest(
    "a custom repository without --type whose file is a link: the kind is standalone, not named by any file, so the hint says --type standalone",
    () =>
      Effect.gen(function* () {
        const { said, w } = yield* refusedRun(
          {
            templateFiles: { "src/main.ts": "" },
            afterFetch: (files) => {
              files.write("/elsewhere/base.jsonc", sectionFile(RECORDS));
              files.link(CONFIG, "/elsewhere/base.jsonc");
            },
          },
          { "template-repo": "example-org/custom", type: undefined },
        );
        expect(said).toEqual({
          message:
            "my-script/bunny.jsonc is a symbolic link: init records only in a plain file.",
          hint: 'Remove it, or replace it with a plain file that holds no scripts.id, scripts.pullZones or scripts.assets.binding of the template\'s and whose scripts.name, if it has one, is "my-script", then run `bunny scripts create --type standalone` in my-script.',
        });
        expect(w.files.read("/elsewhere/base.jsonc")?.content).toBe(
          sectionFile(RECORDS),
        );
      }),
  );

  effectTest(
    "a link the install wrote: one that cannot be read, and one that names a script, write the removals first, then refuse",
    () =>
      Effect.gen(function* () {
        const withRecords = {
          templateFiles: {
            ...TEMPLATE_FILES,
            "bunny.jsonc": sectionFile(RECORDS),
          },
        };
        const unusable = yield* refusedRun({
          ...withRecords,
          onInstall: (files) => files.write(`${LINK}/inside`, ""),
        });
        expect(unusable.said).toEqual({
          message:
            "my-script/.bunny/script.json cannot be used: it is not a file.",
          hint: "Remove my-script/.bunny/script.json, then run `bunny scripts create` in my-script.",
        });
        expect(texts(unusable.w).slice(2)).toEqual([
          ...REMOVED_LINES,
          'Removed scripts.name ("template-script") from my-script/bunny.jsonc: left there, the template\'s would name the script.',
          NOT_INITIALIZED,
        ]);
        expect(sectionOf(unusable.w)).toEqual({
          type: "standalone",
          assets: { directory: "public" },
        });

        const elsewhere = yield* refusedRun({
          ...withRecords,
          onInstall: (files) => files.write(LINK, '{"id":77}'),
        });
        expect(elsewhere.said).toEqual({
          message:
            "my-script is linked to script 77 (my-script/.bunny/script.json): the next `bunny scripts` command that needs a script writes that id into bunny.jsonc.",
          hint: "Remove my-script/.bunny/script.json, then run `bunny scripts create` in my-script.",
        });
        expect(elsewhere.w.files.read(LINK)?.content).toBe('{"id":77}');
      }),
  );

  effectTest(
    "a failed write of the removals: the refusal keeps its reason, and the suffix says to make the file writable first",
    () =>
      Effect.gen(function* () {
        const { said, w } = yield* refusedRun({
          templateFiles: {
            ...TEMPLATE_FILES,
            "bunny.jsonc": sectionFile(RECORDS),
          },
          onInstall: (files) => files.write(LINK, '{"id":77}'),
          configRefusals: { write: { [CONFIG]: "EACCES" } },
        });
        expect(said).toEqual({
          message: `my-script is linked to script 77 (my-script/.bunny/script.json): the next \`bunny scripts\` command that needs a script writes that id into bunny.jsonc. It names ${HELD} of the template's.`,
          hint: `Make my-script/bunny.jsonc writable (EACCES), remove my-script/.bunny/script.json, remove every ${HELD_KEYS} and set scripts.name to "my-script", then run \`bunny scripts create\` in my-script.`,
        });
        expect(w.files.read(CONFIG)?.content).toBe(sectionFile(RECORDS));
        expect(texts(w).slice(2)).toEqual([NOT_INITIALIZED]);
      }),
  );

  effectTest(
    "--skip-git: no line about git; under JSON the error document replaces init's, the lines on stderr",
    () =>
      Effect.gen(function* () {
        const { w } = yield* refusedRun(
          shipping(sectionFile(recordsCommented(""))),
          { "skip-git": true, output: "json" },
        );
        expect(texts(w).join("\n")).not.toContain("Git was not");
        expect(w.captured.stdout()).toEqual([]);
      }),
  );

  effectTest(
    "a defect of the edit: the hint does not blame the file, and only --verbose names what happened",
    () =>
      Effect.gen(function* () {
        const throwing = (file: string): ProjectRecordHow<ConfigUnusable> => ({
          ...projectRecordHow(file),
          strip: () => {
            throw new TypeError("a bug in the edit");
          },
        });
        const text = sectionFile(
          '{ "name": "my-script", "type": "standalone" }',
        );
        for (const verbose of [false, true]) {
          const w = world(shipping(text));
          const exit = yield* Effect.provide(
            Effect.exit(runInit(args({ verbose }), CWD, throwing)),
            w.layer,
          );
          expect(refusalSaid(exit)).toEqual({
            message: "init could not change my-script/bunny.jsonc.",
            hint: "Run `bunny scripts create` in my-script.",
          });
          const line =
            "debug: init: the edit of my-script/bunny.jsonc threw TypeError";
          expect(w.captured.stderr().includes(line)).toBe(verbose);
        }
        // With an account key held: the keys are named, and the remedy removes them.
        const held = world(shipping(sectionFile(RECORDS)));
        const exit = yield* Effect.provide(
          Effect.exit(runInit(args(), CWD, throwing)),
          held.layer,
        );
        expect(refusalSaid(exit)).toEqual({
          message: `my-script/bunny.jsonc names ${HELD} of the template's, which init could not take out.`,
          hint: `Remove every ${HELD_KEYS} and set scripts.name to "my-script", then run \`bunny scripts create\` in my-script.`,
        });
      }),
  );
});

describe("scripts init: refusals worded from the model's facts alone", () => {
  const refusal = (
    reason: ConstructorParameters<typeof InitRefused>[0]["reason"],
    held: ConstructorParameters<typeof InitRefused>[0]["held"],
  ) =>
    initErrors.InitRefused(
      new InitRefused({
        step: "record",
        directory: "my-script",
        name: Option.some("my-script"),
        reason,
        strip: Option.none(),
        held,
        removed: { kind: "none" },
        projectKind: { chosen: "standalone", names: true },
        nameStays: Option.some(false),
      }),
    );
  const records = {
    section: "object",
    ids: [],
    zoneLists: 0,
    zones: 0,
    bindings: [],
    name: Option.none(),
    blocked: Option.none(),
    nameCommented: false,
  } as const;

  test("a key twice inside a pull zone's entry: the remedy removes the zones, and asks for no key written once", () => {
    expect(
      refusal(
        {
          kind: "records-held",
          cause: {
            kind: "key-twice",
            path: "scripts.pullZones[0].id",
            key: Option.none(),
          },
        },
        Option.some({ ...records, zoneLists: 1, zones: 1 }),
      ),
    ).toEqual({
      message:
        "my-script/bunny.jsonc names 1 pull zone of the template's, which cannot be taken out (scripts.pullZones[0].id: written more than once).",
      hint: "Remove every scripts.pullZones (the template's), then run `bunny scripts create` in my-script.",
    });
  });

  test("records-held where no account key is held, a file changed since the gather: said by its cause alone", () => {
    expect(
      refusal(
        { kind: "records-held", cause: { kind: "comment" } },
        Option.some(records),
      ),
    ).toEqual({
      message:
        "my-script/bunny.jsonc cannot be changed by init (a comment is beside a key to remove).",
      hint: "Check it, then run `bunny scripts create` in my-script.",
    });
  });
});

describe("scripts init: a name the directory cannot give, held by a comment", () => {
  effectTest(
    "the template's name cannot be removed: the hint says to move the comment and remove scripts.name, or the template's would name the script",
    () =>
      Effect.gen(function* () {
        const name = "my\u200bscript";
        const w = world(
          shipping(
            sectionFile(
              '{\n    "name": "template-script", // the template\'s\n    "type": "standalone"\n  }',
            ),
          ),
        );
        const exit = yield* ending({ name }, w);
        expect(refusalSaid(exit)).toEqual({
          message: `scripts.name ("template-script") in ${name}/bunny.jsonc cannot be removed: a comment is beside it.`,
          hint: `Move the comment and remove scripts.name, then run \`bunny scripts create\` in ${name}.`,
        });
      }),
  );
});

describe("scripts init: a template's bunny.jsonc that is a link, in a directory whose name the section cannot hold", () => {
  effectTest(
    "the remedy asks for a plain file with no scripts.name, and adds no name clause",
    () =>
      Effect.gen(function* () {
        const name = "my\u200bscript";
        const w = world({
          templateFiles: { "src/main.ts": "" },
          afterFetch: (files) => {
            files.write("/elsewhere/base.jsonc", sectionFile(RECORDS));
            files.link(`${CWD}/${name}/bunny.jsonc`, "/elsewhere/base.jsonc");
          },
        });
        const exit = yield* ending({ name }, w);
        expect(refusalSaid(exit)).toEqual({
          message: `${name}/bunny.jsonc is a symbolic link: init records only in a plain file.`,
          hint: `Remove it, or replace it with a plain file that holds no scripts.id, scripts.pullZones or scripts.assets.binding of the template's and no scripts.name, then run \`bunny scripts create --type standalone\` in ${name}.`,
        });
      }),
  );
});

describe("scripts init: files below the project that name something of an account", () => {
  const WORKER = sectionFile(
    '{\n    "id": 4101,\n    "pullZones": [{ "id": 4102 }]\n  }',
  );
  const WORKER_LINK =
    '{ "id": 4101, "name": "template-script", "scriptType": 1 }';
  const CONFIG_LINE =
    "my-script/worker/bunny.jsonc names script 4101 and 1 pull zone of the template's, and init did not change it: remove scripts.id and scripts.pullZones from it, and run `bunny scripts` commands from my-script, not from inside my-script/worker.";
  const LINK_LINE =
    "my-script/worker/.bunny/script.json names script 4101 of the template's, and init did not change it: remove it, and run `bunny scripts` commands from my-script, not from inside my-script/worker.";

  effectTest(
    "each one is named in a warning of its own and left as the template wrote it; one that names nothing, and node_modules, are not; exit 0",
    () =>
      Effect.gen(function* () {
        const w = world({
          templateFiles: {
            "src/main.ts": "",
            "bunny.jsonc": sectionFile(
              '{\n    "id": 4101,\n    "name": "template-script"\n  }',
            ),
            "worker/bunny.jsonc": WORKER,
            "worker/.bunny/script.json": WORKER_LINK,
            "worker/node_modules/dep/bunny.jsonc": WORKER,
            "named/bunny.jsonc": sectionFile('{\n    "name": "named"\n  }'),
            "kind-only/.bunny/script.json": '{ "scriptType": 1 }',
          },
        });
        const exit = yield* ending({}, w);
        expect(Exit.isSuccess(exit)).toBe(true);
        const warned = w.captured
          .lines()
          .filter((line) => line.channel === "warn")
          .map((line) => line.text);
        expect(
          warned.filter((line) =>
            line.includes("of the template's, and init did not change it"),
          ),
        ).toEqual([CONFIG_LINE, LINK_LINE]);
        // After step 7's own lines, before git.
        const all = texts(w);
        expect(all.indexOf(CONFIG_LINE)).toBeGreaterThan(
          all.findIndex((line) => line.startsWith("Removed scripts.id (4101)")),
        );
        expect(commands(w)).toContain(GIT_INIT);
        expect(w.files.read(`${PROJECT}/worker/bunny.jsonc`)?.content).toBe(
          WORKER,
        );
        expect(
          w.files.read(`${PROJECT}/worker/.bunny/script.json`)?.content,
        ).toBe(WORKER_LINK);
      }),
  );

  effectTest(
    "they are named on a refusal at step 7 too, before the failure, and the exit stays 1",
    () =>
      Effect.gen(function* () {
        const w = world({
          templateFiles: {
            "src/main.ts": "",
            "bunny.jsonc": "// nothing yet\n",
            "worker/bunny.jsonc": WORKER,
          },
        });
        const exit = yield* ending({}, w);
        expect(failureOf(exit)).toMatchObject({ _tag: "InitRefused" });
        expect(texts(w)).toContain(CONFIG_LINE);
      }),
  );

  effectTest(
    "a directory name of the template's that holds a character not seen is printed escaped",
    () =>
      Effect.gen(function* () {
        const w = world({
          templateFiles: {
            "src/main.ts": "",
            "w\u001b[2Jx/bunny.jsonc": WORKER,
          },
        });
        const exit = yield* ending({}, w);
        expect(Exit.isSuccess(exit)).toBe(true);
        expect(texts(w)).toContain(
          '"my-script/w\\u001b[2Jx/bunny.jsonc" names script 4101 and 1 pull zone of the template\'s, and init did not change it: remove scripts.id and scripts.pullZones from it, and run `bunny scripts` commands from my-script, not from inside "my-script/w\\u001b[2Jx".',
        );
        expect(texts(w).join("\n")).not.toContain("\u001b");
      }),
  );

  effectTest(
    "past 8 MiB read the walk stops: the files read are named, then one line says the rest were not all checked; exit 0",
    () =>
      Effect.gen(function* () {
        // Nine files of 1,000,000 bytes: eight fit in 8 MiB (8,388,608 bytes), the ninth does not.
        const head = sectionFile('{\n    "id": 4101\n  }');
        const big = `${head}//${"x".repeat(1_000_000 - head.length - 3)}\n`;
        expect(new TextEncoder().encode(big).length).toBe(1_000_000);
        const w = world({
          templateFiles: Object.fromEntries([
            ["src/main.ts", ""],
            ...Array.from(
              { length: 9 },
              (_, index) => [`d${index + 1}/bunny.jsonc`, big] as const,
            ),
          ]),
        });
        const exit = yield* ending({ "skip-git": true }, w);
        expect(Exit.isSuccess(exit)).toBe(true);
        const warned = w.captured
          .lines()
          .filter((line) => line.channel === "warn")
          .map((line) => line.text);
        const named = warned.filter((line) =>
          line.includes("and init did not change it"),
        );
        expect(named.map((line) => line.split(" ")[0])).toEqual(
          Array.from(
            { length: 8 },
            (_, index) => `my-script/d${index + 1}/bunny.jsonc`,
          ),
        );
        expect(warned.at(-1)).toBe(
          "Files below my-script were not all checked: init reads at most 8 MiB of them. Before running `bunny scripts` commands from inside a subdirectory, check that its bunny.jsonc and .bunny/script.json name nothing of the template's.",
        );
      }),
  );

  effectTest(
    "under the budget no such line is printed; a file naming exactly ten things lists all ten, and one naming more lists ten and counts the rest",
    () =>
      Effect.gen(function* () {
        const sections = (count: number): string =>
          `{\n  "version": "2026-05-11",\n  ${Array.from(
            { length: count },
            (_, index) => `"scripts": { "id": ${index + 1} }`,
          ).join(",\n  ")}\n}\n`;
        const w = world({
          templateFiles: {
            "src/main.ts": "",
            "many/bunny.jsonc": sections(13),
            "ten/bunny.jsonc": sections(10),
          },
        });
        const exit = yield* ending({ "skip-git": true }, w);
        expect(Exit.isSuccess(exit)).toBe(true);
        expect(texts(w)).toContain(
          "my-script/many/bunny.jsonc names script 1, script 2, script 3, script 4, script 5, script 6, script 7, script 8, script 9, script 10 and 3 more of the template's, and init did not change it: remove scripts.id from it, and run `bunny scripts` commands from my-script, not from inside my-script/many.",
        );
        expect(texts(w)).toContain(
          "my-script/ten/bunny.jsonc names script 1, script 2, script 3, script 4, script 5, script 6, script 7, script 8, script 9 and script 10 of the template's, and init did not change it: remove scripts.id from it, and run `bunny scripts` commands from my-script, not from inside my-script/ten.",
        );
        expect(
          texts(w).filter((line) => line.startsWith("Files below")),
        ).toEqual([]);
      }),
  );
});

describe("scripts init: step 9 in the project", () => {
  const DEPLOY = { deploy: true, "skip-install": true };

  effectTest(
    "every refusal of step 9 is judged before the login, exit 1, nothing created, and worded with the new script and the run hint",
    () =>
      Effect.gen(function* () {
        const rows: ReadonlyArray<
          readonly [
            string,
            (files: MemoryFiles, refusals: MemoryConfigRefusals) => void,
            { readonly message: string; readonly hint: string },
          ]
        > = [
          [
            "names a script",
            (files) =>
              files.write(
                CONFIG,
                sectionFile('{ "id": 4242, "name": "my-script" }'),
              ),
            {
              message:
                "my-script/bunny.jsonc names script 4242 already (scripts.id).",
              hint: "If script 4242 is not the project's, remove scripts.id from my-script/bunny.jsonc, then run `bunny scripts create` in my-script.",
            },
          ],
          [
            "linked elsewhere",
            (files) => files.write(LINK, '{"id":77}'),
            {
              message:
                "my-script is linked to script 77 (my-script/.bunny/script.json): the next `bunny scripts` command that needs a script writes that id into bunny.jsonc.",
              hint: "Remove my-script/.bunny/script.json, then run `bunny scripts create` in my-script.",
            },
          ],
          [
            "read-only",
            (_files, refusals) => {
              refusals.write = { [CONFIG]: "EACCES" };
            },
            {
              message:
                "my-script/bunny.jsonc cannot take the new script (the file is read-only).",
              hint: "Make the file writable, then run `bunny scripts create` in my-script.",
            },
          ],
          [
            "a link",
            (files) => {
              files.removeTree(CONFIG);
              files.link(CONFIG, "/elsewhere/bunny.jsonc");
            },
            {
              message:
                "my-script/bunny.jsonc is a symbolic link: init records only in a plain file.",
              hint: 'Remove it, or replace it with a plain file that holds no scripts.id, scripts.pullZones or scripts.assets.binding of the template\'s and whose scripts.name, if it has one, is "my-script", then run `bunny scripts create` in my-script.',
            },
          ],
          [
            // The file changed after step 7 wrote a section that decoded: nothing of it is known, so the name clause asks.
            "a section that does not decode",
            (files) => files.write(CONFIG, sectionFile('{ "id": "x" }')),
            {
              message:
                "my-script/bunny.jsonc is not a valid scripts configuration (1 issue).",
              hint: '- scripts.id: expected a positive whole number\nFix it, remove any scripts.id, scripts.pullZones or scripts.assets.binding of the template\'s and set scripts.name to "my-script" if it has another, then run `bunny scripts create` in my-script.',
            },
          ],
          [
            "no version",
            (files) => files.write(CONFIG, "{}\n"),
            {
              message:
                "my-script/bunny.jsonc has no version this CLI can add a scripts section under (none).",
              hint: 'Set "version": "2026-05-11" in it, then run `bunny scripts create` in my-script.',
            },
          ],
          [
            "blank",
            (files) => files.write(CONFIG, "// nothing\n"),
            {
              message: "my-script/bunny.jsonc holds no configuration.",
              hint: "Remove it, then run `bunny scripts create` in my-script.",
            },
          ],
          [
            "gone, and none can be made",
            (files, refusals) => {
              files.removeTree(CONFIG);
              refusals.create = { [PROJECT]: "EROFS" };
            },
            {
              message: "bunny.jsonc cannot be created in my-script (EROFS).",
              hint: "Make my-script writable, then run `bunny scripts create` in my-script.",
            },
          ],
        ];
        for (const [name, change, expected] of rows) {
          const refusals: MemoryConfigRefusals = {};
          for (const loggedIn of [true, false]) {
            const w = world({
              configRefusals: refusals,
              onGit: (files) => change(files, refusals),
              loggedIn,
            });
            const exit = yield* ending(DEPLOY, w);
            expect([name, loggedIn, refusalSaid(exit)]).toEqual([
              name,
              loggedIn,
              expected,
            ]);
            expect(w.created).toEqual([]);
            expect(texts(w).join("\n")).not.toContain("Git was not");
            refusals.write = {};
            refusals.create = {};
          }
        }
      }),
  );

  effectTest(
    "a step-9 refusal after step 7 kept a template's type of another kind: the run hint names --type, from the kind the model answered",
    () =>
      Effect.gen(function* () {
        const w = world({
          templateFiles: {
            "src/main.ts": "",
            "bunny.jsonc": sectionFile('{ "type": "middleware" }'),
          },
          onGit: (files) => files.write(LINK, '{"id":77}'),
        });
        const exit = yield* ending({ ...DEPLOY, type: "standalone" }, w);
        expect(refusalSaid(exit)).toEqual({
          message:
            "my-script is linked to script 77 (my-script/.bunny/script.json): the next `bunny scripts` command that needs a script writes that id into bunny.jsonc.",
          hint: "Remove my-script/.bunny/script.json, then run `bunny scripts create --type standalone` in my-script.",
        });
        expect(w.created).toEqual([]);
      }),
  );

  effectTest(
    "a script not recorded because the write is refused: create's warning by its reason, in text and under JSON, exit 1, no document",
    () =>
      Effect.gen(function* () {
        for (const output of ["text", "json"] as const) {
          const refusals: MemoryConfigRefusals = {};
          const w = world({
            configRefusals: refusals,
            afterCreation: () => {
              refusals.write = { [CONFIG]: "EACCES" };
            },
          });
          const exit = yield* ending({ ...DEPLOY, output }, w);
          expect([output, failureOf(exit)]).toMatchObject([
            output,
            {
              _tag: "NewScriptNotRecorded",
              path: "my-script/bunny.jsonc",
              reason: { kind: "unavailable", code: "EACCES" },
            },
          ]);
          expect(documentOf(exit)).toBeUndefined();
          expect(w.captured.stdout()).toEqual([]);
          expect(w.captured.stderr()).toContain(
            'warn: Script "my-script" (9001) was created, and my-script/bunny.jsonc was not written (EACCES). Add to its scripts section: "id": 9001, "pullZones": [{ "id": 9002, "name": "my-script-zone" }]',
          );
          expect(w.files.read(CONFIG)?.content).toBe(madeFile());
        }
      }),
  );

  effectTest(
    "an answer that cannot be read: a warning, exit 0, and the section as step 7 wrote it",
    () =>
      Effect.gen(function* () {
        const w = world({ creation: "unread" });
        const exit = yield* ending(DEPLOY, w);
        expect(Exit.isSuccess(exit)).toBe(true);
        expect(w.files.read(CONFIG)?.content).toBe(madeFile());
      }),
  );

  test("step 9: every failure of the request and of the login is a warning; a refusal and a script not recorded fail the command", () => {
    const warned: Record<
      Exclude<CreationStepFailure, InitRefused | NewScriptNotRecorded>["_tag"],
      CreationStepFailure
    > = {
      NotLoggedIn: new NotLoggedIn(),
      ProfileNotFound: new ProfileNotFound({ profile: "work" }),
      ApiRejected: new ApiRejected({
        operation: "createScript",
        status: 400,
        message: "No.",
      }),
      ApiDrift: new ApiDrift({
        operation: "createScript",
        status: 200,
        cause: "drift",
      }),
      ApiGarbled: new ApiGarbled({
        operation: "createScript",
        status: 200,
        contentType: "application/json",
        excerpt: "{",
      }),
      ApiUnreachable: new ApiUnreachable({
        operation: "createScript",
        code: "ECONNREFUSED",
      }),
      ApiInputRejected: new ApiInputRejected({
        operation: "createScript",
        paths: ["Name"],
      }),
      ScriptCreationUnread: new ScriptCreationUnread({ name: "my-script" }),
    };
    for (const [tag, failure] of Object.entries(warned)) {
      expect([tag, creationStepOutcome(failure).kind]).toEqual([
        tag,
        "warning",
      ]);
    }
    expect(creationStepOutcome(warned.ScriptCreationUnread)).toEqual({
      kind: "warning",
      message:
        'Could not confirm the script on bunny.net: bunny.net answered the creation of "my-script" with success, in a form this version of the CLI cannot read: the script may exist.',
      hint: "  Run `bunny scripts list` before creating it again: a second script of that name may be made.",
    });
    const refused = new InitRefused({
      step: "creation",
      directory: "my-script",
      name: Option.some("my-script"),
      reason: { kind: "changed" },
      strip: Option.none(),
      held: Option.none(),
      removed: { kind: "none" },
      projectKind: { chosen: "standalone", names: true },
      nameStays: Option.some(false),
    });
    expect(creationStepOutcome(refused)).toEqual({
      kind: "fails",
      failure: refused,
    });
  });

  effectTest(
    "init then create, in the project: create names the script after the directory, from the section init wrote",
    () =>
      Effect.gen(function* () {
        const w = world();
        yield* ending({ "skip-install": true }, w);
        const inProject = Layer.merge(
          w.layer,
          Layer.succeed(ProjectConfig, memoryProjectConfigOn(w.files, PROJECT)),
        );
        yield* Effect.provide(
          runCreate({ output: "text", verbose: false }, "my-script"),
          inProject,
        );
        expect(w.created).toMatchObject([
          { name: "my-script", kind: "standalone" },
        ]);
        expect(w.files.read(CONFIG)?.content).toBe(RECORDED);
      }),
  );
});

describe("scripts init: the processes, on the real adapters", () => {
  /** The project ports as the CLI wires them, on a temporary directory and a runner that starts nothing: a scripted clone makes the directory. */
  const onDisk = (
    script: (
      directory: string,
    ) => (
      command: ReadonlyArray<string>,
    ) => { exitCode: number; stderr: string } | undefined,
    userAgent?: string,
  ) =>
    Effect.gen(function* () {
      const cwd = yield* temporaryDirectory("init-processes");
      const runner = memoryProcessRunner(script(cwd));
      const captured = capturedOutput();
      // The in-memory world's services, with the project's ports, the processes, the link file and `bunny.jsonc` replaced by the real ones.
      const layer: World["layer"] = Layer.mergeAll(
        world().layer,
        Layer.provide(
          projectLayer(userAgent),
          Layer.succeed(ProcessRunner, runner.runner),
        ),
        Layer.succeed(ProcessRunner, runner.runner),
        Layer.succeed(
          ProjectDirectory,
          liveProjectDirectory(() => cwd),
        ),
        Layer.succeed(ProjectConfig, liveProjectConfig({ cwd: () => cwd })),
        Layer.succeed(Output, captured.output),
      );
      return { cwd, runner, captured, layer };
    });

  const cloning =
    (files: Readonly<Record<string, string>>) =>
    () =>
    (command: ReadonlyArray<string>) => {
      if (command[0] === "git" && command[1] === "clone") {
        const directory = command[command.length - 1] ?? "";
        mkdirSync(join(directory, ".git"), { recursive: true });
        for (const [path, content] of Object.entries(files)) {
          writeFileSync(join(directory, path), content);
        }
      }
      return { exitCode: 0, stderr: "" };
    };

  const run = (
    given: Parameters<typeof args>[0],
    w: { cwd: string; layer: World["layer"] },
  ) => Effect.provide(runInit(args(given), w.cwd), w.layer);

  effectTest(
    "the whole list, in order, with where each runs: the clone, the probe in the caller's directory, the install and git init in the project",
    () =>
      Effect.gen(function* () {
        const w = yield* onDisk(cloning({ "package.json": "{}" }));
        const project = join(w.cwd, "my-script");
        const result = yield* run({}, w);
        expect(result.document).toMatchObject({ dependenciesInstalled: true });
        expect(w.runner.started()).toEqual([
          {
            command: [
              "git",
              "clone",
              "--depth",
              "1",
              "--",
              EMPTY_REPOSITORY,
              project,
            ],
            cwd: undefined,
          },
          { command: ["bun", "--version"], cwd: undefined },
          { command: ["bun", "install"], cwd: project },
          { command: ["git", "init"], cwd: project },
        ]);
        expect(readFileSync(join(project, ".gitignore"), "utf-8")).toBe(
          ".bunny/\n",
        );
        expect(readFileSync(join(project, "bunny.jsonc"), "utf-8")).toBe(
          madeFile(),
        );
      }),
  );

  effectTest(
    "on disk, the record is written before git init: the order in the runner's list",
    () =>
      Effect.gen(function* () {
        const seen: string[] = [];
        const w = yield* onDisk((cwd) => {
          const clone = cloning({
            "package.json": "{}",
            "bunny.jsonc": sectionFile(RECORDS),
          })();
          return (command) => {
            const project = join(cwd, "my-script");
            if (command[0] === "git" && command[1] === "init") {
              const text = readFileSync(join(project, "bunny.jsonc"), "utf-8");
              seen.push(
                text.includes("4101")
                  ? "git init, records there"
                  : "git init, recorded",
              );
            }
            return clone(command);
          };
        });
        yield* run({}, w);
        expect(seen).toEqual(["git init, recorded"]);
        const decoded = decodeScriptsConfig(
          readFileSync(join(w.cwd, "my-script", "bunny.jsonc"), "utf-8"),
        );
        expect(decoded.kind === "config" && decoded.value).toEqual({
          name: "my-script",
          type: "standalone",
          assets: { directory: "public" },
        });
      }),
  );

  effectTest(
    "before consent nothing is started but the clone: a custom repository with nobody to ask gets no probe and no install",
    () =>
      Effect.gen(function* () {
        const w = yield* onDisk(cloning({ "package.json": "{}" }));
        const project = join(w.cwd, "my-script");
        const result = yield* run(
          {
            "template-repo": "example-org/custom",
            output: "json",
            "skip-git": true,
          },
          w,
        );
        expect(result.document).toMatchObject({ dependenciesInstalled: false });
        expect(w.runner.started().map((ran) => ran.command.join(" "))).toEqual([
          `git clone --depth 1 -- ${CUSTOM_REPOSITORY} ${project}`,
        ]);

        // The control: the same run with consent probes and installs.
        const consenting = yield* onDisk(cloning({ "package.json": "{}" }));
        yield* run(
          {
            "template-repo": "example-org/custom",
            output: "json",
            "skip-git": true,
            install: true,
          },
          consenting,
        );
        expect(
          consenting.runner.started().map((ran) => ran.command[0]),
        ).toEqual(["git", "bun", "bun"]);
      }),
  );

  effectTest(
    "the manager that started the CLI is asked first, and `./tpl` is cloned as the GitHub URL the shorthand makes of it",
    () =>
      Effect.gen(function* () {
        const w = yield* onDisk(
          cloning({ "package.json": "{}" }),
          "pnpm/9.1.0 npm/? node/v22.0.0",
        );
        yield* run(
          { "template-repo": "./tpl", install: true, "skip-git": true },
          w,
        );
        expect(w.runner.started().map((ran) => ran.command.join(" "))).toEqual([
          `git clone --depth 1 -- https://github.com/./tpl ${join(w.cwd, "my-script")}`,
          "pnpm --version",
          "pnpm install",
        ]);
      }),
  );

  effectTest(
    "a clone that fails is the command's failure, with git's words; no git at all is said as that",
    () =>
      Effect.gen(function* () {
        const failing = yield* onDisk(() => () => ({
          exitCode: 128,
          stderr: "fatal: repository not found\n",
        }));
        expect(yield* Effect.flip(run({}, failing))).toMatchObject({
          _tag: "TemplateFetchFailed",
          words: "fatal: repository not found",
        });
        expect(failing.runner.started()).toHaveLength(1);

        const noGit = yield* onDisk(() => () => undefined);
        expect(yield* Effect.flip(run({}, noGit))).toMatchObject({
          _tag: "ProcessNotStarted",
          executable: "git",
        });
      }),
  );
});
