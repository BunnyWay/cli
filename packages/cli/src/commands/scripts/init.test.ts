import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ProcessNotStarted,
  ProcessRunner,
  Progress,
  ProjectDirectory,
} from "@bunny.net/effect-kit";
import { ApiRejected } from "@bunny.net/effect-kit/api";
import {
  effectTest,
  MemoryFiles,
  memoryProcessRunner,
  memoryProjectDirectory,
  type ProcessScript,
  recordingProgress,
} from "@bunny.net/effect-kit/testing";
import {
  DirectoryExists,
  type PackageManager,
  PackageManagers,
  ProjectFiles,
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
import { liveProjectDirectory } from "@/core/effect/host/project-directory.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { capturedOutput } from "@/core/effect/testing/captured-output.ts";
import {
  CANCEL,
  type ScriptedAnswer,
  scriptedPrompt,
} from "@/core/effect/testing/scripted-prompt.ts";
import { temporaryDirectory } from "@/core/effect/testing/temporary-directory.ts";
import { TlsProbe } from "@/core/effect/tls-probe.ts";
import {
  BunnyDns,
  BunnyDnsFailed,
  BunnyDnsUnavailable,
  type FoundDnsZone,
} from "@/core/hostnames/bunny-dns.ts";
import {
  DirectoryNameRequired,
  type InitArgs,
  InitTypeRequired,
  initErrors,
  installQuestion,
  ProjectDirectoryTaken,
  runInit,
} from "./init.ts";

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
const MADE = 9001;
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
  /** Done to the files right after the script is created, before the project is linked to it. */
  readonly afterCreation?: (files: MemoryFiles) => void;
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
  const processes = memoryProcessRunner(
    options.script ?? (() => ({ exitCode: 0, stderr: "" })),
  );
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
    Layer.succeed(ProjectDirectory, memoryProjectDirectory(files)),
    Layer.succeed(Progress, progress.progress),
    Layer.succeed(Output, captured.output),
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
    "with a name and a type nothing is asked: the Empty template, its CI and history removed, installed, the kind remembered, git initialised",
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
        expect(w.files.read(LINK)).toEqual({
          content: '{\n  "scriptType": 1\n}\n',
          mode: 0o600,
        });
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
    "the middleware kind is remembered as the API's number, and a template is found by name without regard to case",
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
        expect(w.files.read(LINK)?.content).toBe('{\n  "scriptType": 2\n}\n');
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
    "a .bunny that leads out fails the command when the kind is remembered: nothing is written outside, and the project stays",
    () =>
      Effect.gen(function* () {
        const w = world({
          afterFetch: (files) => files.link(`${PROJECT}/.bunny`, "/elsewhere"),
        });
        expect(
          failureOf(yield* ending({ "skip-install": true }, w)),
        ).toMatchObject({ _tag: "UnsafeProjectPath", path: LINK });
        expect(w.files.read("/elsewhere/script.json")).toBeUndefined();
        expect(w.files.read(`${PROJECT}/src/main.ts`)).toBeDefined();
        // Git is not reached: the link file comes first.
        expect(commands(w)).toEqual([]);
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
    "an id a template ships in its own link file does not survive: the file is replaced whole",
    () =>
      Effect.gen(function* () {
        const w = world({
          templateFiles: {
            ...TEMPLATE_FILES,
            ".bunny/script.json": '{"id":4242,"name":"someone-elses"}',
          },
        });
        yield* ending({ "skip-install": true }, w);
        expect(w.files.read(LINK)?.content).toBe('{\n  "scriptType": 1\n}\n');
      }),
  );
});

describe("scripts init: creating the script", () => {
  const DEPLOY = { deploy: true, "skip-install": true };

  effectTest(
    "--deploy creates the script named after the directory, with a pull zone, links the project to it and reports it",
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
        expect(w.files.read(LINK)).toEqual({
          content:
            '{\n  "id": 9001,\n  "name": "my-script",\n  "scriptType": 1\n}\n',
          mode: 0o600,
        });
        expect(texts(w)).toEqual([
          'Created project from "Empty" template.',
          "Initialized git repository.",
          'Created script "my-script" (ID: 9001).',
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
    "an interrupt during the creation ends the command as interrupted: no warning, no step left running",
    () =>
      Effect.gen(function* () {
        const w = world({ creation: "hangs" });
        const fiber = yield* Effect.fork(
          Effect.provide(Effect.exit(runInit(args(DEPLOY), CWD)), w.layer),
        );
        yield* Deferred.await(w.creating);
        expect(w.progress.running()).toBe(1);
        // The inner exit is what the command ended with: interrupted, and nothing else.
        const ended = yield* Fiber.interrupt(fiber);
        expect(Exit.isInterrupted(ended)).toBe(true);
        expect(w.progress.running()).toBe(0);
        expect(texts(w).join("\n")).not.toContain("Could not create script");
        expect(texts(w).join("\n")).not.toContain("Project created");
      }),
  );

  effectTest(
    "with CI kept, the secret to add is said after the script's address",
    () =>
      Effect.gen(function* () {
        const w = world();
        yield* ending({ ...DEPLOY, "github-actions": true }, w);
        expect(texts(w).slice(3, 7)).toEqual([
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
        expect(refused.files.read(LINK)?.content).toBe(
          '{\n  "scriptType": 1\n}\n',
        );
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
    "a link file that cannot be written once the script exists: a warning that names the script, never a hint to create it again; the script is still reported, and nothing more is asked",
    () =>
      Effect.gen(function* () {
        // Someone is reading: were the step to go on, the custom-domain question would open with no answer scripted.
        const w = world({
          terminal: "both",
          afterCreation: (files) => {
            files.removeTree(`${PROJECT}/.bunny`);
            files.link(`${PROJECT}/.bunny`, "/elsewhere");
          },
        });
        const exit = yield* ending(DEPLOY, w);
        expect(documentOf(exit)).toMatchObject({
          script: { id: MADE, name: "my-script" },
        });
        expect(texts(w).slice(3, 5)).toEqual([
          `Created script "my-script" (ID: 9001), but could not link the project to it: Refusing to write ${LINK}: it leads outside the project.`,
          "  The script exists: do not create it again. Run `bunny scripts link --id 9001` from the project directory once it can be linked.",
        ]);
        expect(texts(w).join("\n")).not.toContain("to retry");
        expect(w.files.read("/elsewhere/script.json")).toBeUndefined();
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
      // The in-memory world's services, with the project's ports, the processes and the link file replaced by the real ones.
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
        expect(
          readFileSync(join(project, ".bunny", "script.json"), "utf-8"),
        ).toBe('{\n  "scriptType": 1\n}\n');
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
