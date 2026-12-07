import { describe, expect, test } from "bun:test";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { decodeScriptsConfig } from "@bunny.net/config";
import {
  Progress,
  ProjectConfig,
  ProjectDirectory,
} from "@bunny.net/effect-kit";
import { ApiRejected, ApiUnreachable } from "@bunny.net/effect-kit/api";
import {
  effectTest,
  type MemoryConfigFile,
  MemoryFiles,
  memoryProjectConfig,
  memoryProjectDirectory,
  recordingProgress,
} from "@bunny.net/effect-kit/testing";
import {
  ScriptCreationUnread,
  ScriptRepository,
  type ScriptRepositoryService,
} from "@bunny.net/scripting";
import { PullZoneHostnames, PullZoneId } from "@bunny.net/scripting/pullzone";
import {
  type MemoryFault,
  memoryPullZones,
  memoryScriptRepository,
  memoryStore,
  SEEDED,
  seededAccount,
  seededPullZones,
} from "@bunny.net/scripting/testing";
import {
  Cause,
  type Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Redacted,
  TestClock,
} from "effect";
import { Browser } from "@/core/effect/browser.ts";
import { ApiCredential } from "@/core/effect/credential.ts";
import { DnsResolver } from "@/core/effect/dns-resolver.ts";
import { liveProjectConfig } from "@/core/effect/host/project-config.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { LegacyFailure } from "@/core/effect/legacy.ts";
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
import { type CreateArgs, createErrors, runCreate } from "./create.ts";
import {
  BunnyDns,
  BunnyDnsFailed,
  BunnyDnsUnavailable,
  DnsZoneLinkFailed,
  type FoundDnsZone,
} from "./domains/bunny-dns.ts";
import { FlagGivenTwice } from "./text-flag.ts";

/**
 * `scripts create` as a whole, on in-memory ports sharing one store (a
 * script created with a pull zone has a zone the hostnames port reads) and
 * scripted services. The snapshots hold the same command from outside,
 * where no wait can run and both ends of the terminal are one switch.
 */

const ROOT = "/work/project";
const LINK = `${ROOT}/.bunny/script.json`;
const DOMAIN = "shop.example.net";

/** The ids the in-memory creation gives on the seeded account: the script, its zone. */
const MADE = 9001;
const MADE_ZONE = 9002;
const OWN = "https://my-script-zone.bunny-run.test";
const TARGET = "my-script-zone.b-cdn.test";

interface Options {
  /** Who is there: both ends, stdout alone (questions cannot be answered), or nobody. */
  readonly terminal?: "both" | "stdout" | "none";
  readonly answers?: ReadonlyArray<ScriptedAnswer>;
  /** The link file the directory starts with. */
  readonly link?: string;
  /** `.bunny` is a link that leads out of the project. */
  readonly linkLeadsOut?: boolean;
  /** A file stands where the project's state directory should be. */
  readonly stateIsFile?: boolean;
  /** A directory stands where the link file should be. */
  readonly linkIsDirectory?: boolean;
  readonly faults?: ReadonlyArray<MemoryFault>;
  readonly dns?: (looksBefore: number) => boolean;
  /** What the creation gives in place of the repository's own answer. */
  readonly creation?:
    | "unread"
    | "without a zone"
    | "of another kind"
    | "with an empty address"
    | "with two zones";
  readonly loggedIn?: boolean;
  /** The directory the command runs in, on a disk: its `bunny.jsonc` is read and written by the live `ProjectConfig`, for what only a file system has, such as a `bunny.jsonc` that is a symbolic link. The link file stays in memory. */
  readonly configOnDisk?: string;
  /** The `bunny.jsonc` files there are, by absolute path. */
  readonly configs?: Record<string, MemoryConfigFile>;
  /** Run when the creation is asked for: after `create` prepared its writes, before it makes them. */
  readonly whenCreating?: (configs: Map<string, MemoryConfigFile>) => void;
  /** The question on replacing a link is never answered. */
  readonly questionHangs?: boolean;
  readonly bunnyDns?: {
    readonly zone: Option.Option<FoundDnsZone> | BunnyDnsUnavailable;
    readonly record?: "created" | "declined" | LegacyFailure | BunnyDnsFailed;
    readonly link?: DnsZoneLinkFailed;
  };
}

const world = (options: Options = {}) => {
  const store = memoryStore(seededAccount(), seededPullZones());
  const repository = memoryScriptRepository(store);
  const zones = memoryPullZones(store);
  zones.faults.push(...(options.faults ?? []));
  const created: unknown[] = [];
  const configs = new Map(Object.entries(options.configs ?? {}));
  /** What was written, and the reads of a `bunny.jsonc`, in order. */
  const order: string[] = [];
  const scripts: ScriptRepositoryService = {
    ...repository,
    create: (script) =>
      Effect.suspend(() => {
        created.push(script);
        options.whenCreating?.(configs);
        if (options.creation === "unread") {
          return Effect.fail(new ScriptCreationUnread({ name: script.name }));
        }
        if (options.creation === "with two zones") {
          return Effect.map(repository.create(script), (made) => ({
            ...made,
            pullZones: [
              ...made.pullZones,
              ...made.pullZones.map((zone) => ({
                ...zone,
                name: "second",
                hostname: "https://second.bunny-run.test",
              })),
            ],
          }));
        }
        if (options.creation === "with an empty address") {
          return Effect.map(repository.create(script), (made) => ({
            ...made,
            pullZones: made.pullZones.map((zone) => ({
              ...zone,
              hostname: "",
            })),
          }));
        }
        if (options.creation === "of another kind") {
          return Effect.map(repository.create(script), (made) => ({
            ...made,
            kind: "middleware" as const,
          }));
        }
        return options.creation === "without a zone"
          ? Effect.map(repository.create(script), (made) => ({
              ...made,
              pullZones: [],
            }))
          : repository.create(script);
      }),
  };
  const files = new MemoryFiles(ROOT);
  if (options.link !== undefined) files.write(LINK, options.link);
  if (options.linkLeadsOut) files.link(`${ROOT}/.bunny`, "/elsewhere");
  if (options.stateIsFile) files.write(`${ROOT}/.bunny`, "a file");
  if (options.linkIsDirectory) files.write(`${LINK}/inside`, "");
  const captured = capturedOutput();
  const progress = recordingProgress();
  const scripted = scriptedPrompt(options.answers ?? []);
  const terminal = options.terminal ?? "none";
  const opened: string[] = [];
  const dnsCalls: string[] = [];
  const looks: number[] = [];
  const directory = memoryProjectDirectory(files);
  const onDisk = options.configOnDisk;
  const config =
    onDisk === undefined
      ? memoryProjectConfig(configs, ROOT)
      : liveProjectConfig({ cwd: () => onDisk });
  const layer = Layer.mergeAll(
    Layer.succeed(ScriptRepository, scripts),
    Layer.succeed(PullZoneHostnames, zones.hostnames),
    Layer.succeed(ProjectDirectory, {
      ...directory,
      write: (root, name, content) =>
        Effect.suspend(() => {
          order.push(`link ${name}`);
          return directory.write(root, name, content);
        }),
    }),
    Layer.succeed(ProjectConfig, {
      ...config,
      // `create` looks at the working directory's file alone: a search upward is a defect of the test's world.
      read: () => Effect.dieMessage("create searched upward for a bunny.jsonc"),
      readHere: () =>
        Effect.suspend(() => {
          order.push("readHere");
          return config.readHere();
        }),
      rewrite: (file, change) =>
        Effect.suspend(() => {
          order.push("rewrite");
          return config.rewrite(file, change);
        }),
    }),
    Layer.succeed(Progress, progress.progress),
    Layer.succeed(Output, captured.output),
    Layer.succeed(Prompt, {
      ...scripted.prompt,
      ...(options.questionHangs === true ? { offer: () => Effect.never } : {}),
    }),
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
    Layer.succeed(DnsResolver, {
      pointsAt: () =>
        Effect.sync(() => {
          looks.push(looks.length);
          return options.dns?.(looks.length - 1) ?? false;
        }),
    }),
    Layer.succeed(BunnyDns, {
      findZone: (hostname) =>
        Effect.suspend(() => {
          dnsCalls.push(`findZone ${hostname}`);
          const zone = options.bunnyDns?.zone;
          if (zone === undefined) {
            return Effect.dieMessage("Bunny DNS was asked, unscripted");
          }
          return zone instanceof BunnyDnsUnavailable
            ? Effect.fail(zone)
            : Effect.succeed(zone);
        }),
      findDelegatedCandidate: (hostname) =>
        Effect.sync(() => {
          dnsCalls.push(`findDelegatedCandidate ${hostname}`);
          return Option.none();
        }),
      offerZone: () => Effect.dieMessage("no zone is offered in these cases"),
      linkDirectory: (zone) =>
        Effect.suspend(() => {
          dnsCalls.push(`linkDirectory ${zone.domain}`);
          return options.bunnyDns?.link === undefined
            ? Effect.void
            : Effect.fail(options.bunnyDns.link);
        }),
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
    }),
  );
  return {
    store,
    zones,
    files,
    configs,
    order,
    captured,
    progress,
    scripted,
    created,
    opened,
    dnsCalls,
    looks,
    layer,
  };
};

type World = ReturnType<typeof world>;

const args = (
  given: CreateArgs & { output?: "text" | "json"; verbose?: boolean } = {},
) => ({
  name: "my-script",
  type: "standalone",
  output: "text" as const,
  verbose: false,
  ...given,
});

/** Run the command while the clock is moved forward in one step; how it ended. */
const ending = (
  given: Parameters<typeof args>[0],
  w: World,
  within: Duration.DurationInput = "30 minutes",
  defectExpected = false,
) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.fork(
      Effect.provide(
        Effect.exit(runCreate(args(given), "dir-named-script")),
        w.layer,
      ),
    );
    yield* TestClock.adjust(within);
    const polled = yield* Fiber.poll(fiber);
    if (Option.isNone(polled) || !Exit.isSuccess(polled.value)) {
      return yield* Effect.dieMessage(
        "the command had not ended when the clock stopped",
      );
    }
    const exit = polled.value.value;
    // A defect is never an ending a test means, unless it says so: it fails the test that got it, also when the test does not look at how the command ended.
    if (!defectExpected && Exit.isFailure(exit) && Cause.isDie(exit.cause)) {
      return yield* Effect.failCause(exit.cause);
    }
    return exit;
  });

const failureOf = <A, E>(exit: Exit.Exit<A, E>): E | undefined =>
  Exit.isFailure(exit) && exit.cause._tag === "Fail"
    ? exit.cause.error
    : undefined;

/** Whether a failure is the one of a tag: a check, so that what follows it is that failure by type. */
const hasTag = <E extends { readonly _tag: string }, Tag extends E["_tag"]>(
  failure: E | undefined,
  tag: Tag,
): failure is Extract<E, { readonly _tag: Tag }> =>
  failure !== undefined && failure._tag === tag;

/** A run's failure as the script that was created and not linked, for its entry of the error table: any other ending fails the test here, by name. */
const notLinked = <E extends { readonly _tag: string }>(
  failure: E | undefined,
) => {
  if (!hasTag(failure, "ScriptCreatedNotLinked")) {
    throw new Error(
      `expected ScriptCreatedNotLinked, got ${failure?._tag ?? "no failure"}`,
    );
  }
  return failure;
};

const resultOf = <A, E>(exit: Exit.Exit<A, E>): A | undefined =>
  Exit.isSuccess(exit) ? exit.value : undefined;

const document = (rest: Record<string, unknown> = {}) => ({
  id: MADE,
  name: "my-script",
  type: "standalone",
  hostname: OWN,
  linked: true,
  customDomain: null,
  ...rest,
});

const texts = (w: World) => w.captured.lines().map((line) => line.text);
const linkFile = (w: World) => w.files.read(LINK)?.content;
const ZONE: FoundDnsZone = {
  id: 77,
  domain: "example.net",
  delegated: true,
  nameservers: ["kiki.bunny.net", "coco.bunny.net"],
};
const DEPLOY_HINT = "  Deploy:  bunny scripts deploy <file>";
const PUBLISH_HINT =
  "  Make changes locally, then run `bunny scripts deploy <file>` to publish.";

describe("scripts create: what is asked for", () => {
  effectTest.clocked(
    "one creation with the name, the kind and a pull zone; the document names the kind as a word and the link file holds it as the API's number",
    () =>
      Effect.gen(function* () {
        const w = world();
        const exit = yield* ending({ output: "json" }, w);
        expect<unknown>(resultOf(exit)).toEqual({
          document: document(),
          exitCode: 0,
        });
        expect(w.created).toEqual([
          {
            name: "my-script",
            kind: "standalone",
            pullZone: Option.some({ name: Option.none() }),
          },
        ]);
        expect(linkFile(w)).toBe(
          '{\n  "id": 9001,\n  "name": "my-script",\n  "scriptType": 1\n}\n',
        );
        expect(w.captured.lines()).toEqual([]);
        expect(w.scripted.asked()).toEqual([]);
        expect(w.progress.events()).toEqual([
          { event: "started", label: 'Creating script "my-script"...' },
          { event: "ended", label: 'Creating script "my-script"...' },
        ]);
      }),
  );

  effectTest.clocked(
    "without a name the directory's is used; --pull-zone-name is sent, an empty one is not; --no-pull-zone asks for none and the document has no hostname",
    () =>
      Effect.gen(function* () {
        const named = world();
        yield* ending(
          { name: undefined, "pull-zone-name": "custom", output: "json" },
          named,
        );
        expect(named.created).toEqual([
          {
            name: "dir-named-script",
            kind: "standalone",
            pullZone: Option.some({ name: Option.some("custom") }),
          },
        ]);
        const empty = world();
        yield* ending({ "pull-zone-name": "", output: "json" }, empty);
        expect(empty.created).toMatchObject([
          { pullZone: Option.some({ name: Option.none() }) },
        ]);
        const bare = world();
        const exit = yield* ending(
          { "pull-zone": false, output: "json" },
          bare,
        );
        expect(bare.created).toMatchObject([{ pullZone: Option.none() }]);
        expect<unknown>(resultOf(exit)?.document).toEqual(
          document({ hostname: null }),
        );
      }),
  );

  effectTest.clocked(
    "an empty name, and --domain with --no-pull-zone, are refused before anything is read, asked or created",
    () =>
      Effect.gen(function* () {
        const unnamed = world({ terminal: "both" });
        expect(failureOf(yield* ending({ name: "" }, unnamed))?._tag).toBe(
          "ScriptNameRequired",
        );
        const clash = world({ terminal: "both" });
        expect(
          failureOf(
            yield* ending({ domain: DOMAIN, "pull-zone": false }, clash),
          )?._tag,
        ).toBe("DomainNeedsPullZone");
        for (const w of [unnamed, clash]) {
          expect(w.created).toEqual([]);
          expect(w.scripted.asked()).toEqual([]);
        }
        // A --domain that leaves nothing once trimmed is no domain, and no clash.
        const blank = world();
        const exit = yield* ending(
          { domain: " https:// ", "pull-zone": false, output: "json" },
          blank,
        );
        expect(Exit.isSuccess(exit)).toBe(true);
      }),
  );
});

describe("scripts create: the kind", () => {
  effectTest.clocked(
    "the flag wins over the kind the link file remembers; without the flag the remembered kind is used and nobody is asked",
    () =>
      Effect.gen(function* () {
        const remembered = '{\n  "scriptType": 2\n}\n';
        const flagged = world({ terminal: "both", link: remembered });
        yield* ending({ output: "json" }, flagged);
        expect(flagged.created).toMatchObject([{ kind: "standalone" }]);
        const fromLink = world({ terminal: "both", link: remembered });
        const exit = yield* ending(
          { type: undefined, output: "json" },
          fromLink,
        );
        expect(fromLink.created).toMatchObject([{ kind: "middleware" }]);
        expect(resultOf(exit)?.document).toMatchObject({ type: "middleware" });
        expect(fromLink.scripted.asked()).toEqual([]);
      }),
  );

  effectTest.clocked(
    "with someone reading and nothing to go by, it is asked, with the two kinds; the answer is the kind created and written to the link file",
    () =>
      Effect.gen(function* () {
        const w = world({
          terminal: "both",
          answers: ["middleware", "", false],
        });
        yield* ending({ type: undefined }, w);
        expect(w.scripted.asked()[0]).toEqual({
          operation: "select",
          message: "Script type:",
          choices: [
            "Standalone — handles requests independently",
            "Middleware — processes requests before/after origin",
          ],
        });
        expect(w.created).toMatchObject([{ kind: "middleware" }]);
        expect(linkFile(w)).toContain('"scriptType": 2');
        expect(texts(w)).toContain(
          " Key        Value                                \n ID         9001                                 \n Name       my-script                            \n Type       Middleware                           \n Hostname   https://my-script-zone.bunny-run.test",
        );
      }),
  );

  effectTest.clocked(
    "a cancelled question, a question nobody can answer, and nobody reading at all: the type is required and nothing is created",
    () =>
      Effect.gen(function* () {
        for (const options of [
          { terminal: "both", answers: [CANCEL] },
          { terminal: "stdout", answers: [CANCEL] },
          { terminal: "none" },
        ] as const) {
          const w = world(options);
          const failure = failureOf(yield* ending({ type: undefined }, w));
          expect([options.terminal, failure?._tag]).toEqual([
            options.terminal,
            "ScriptTypeRequired",
          ]);
          expect(w.created).toEqual([]);
          // Asked whenever someone reads the output; never under JSON or with nobody there.
          expect(w.scripted.asked()).toHaveLength(
            options.terminal === "none" ? 0 : 1,
          );
        }
        const json = world({ terminal: "both" });
        expect(
          failureOf(yield* ending({ type: undefined, output: "json" }, json))
            ?._tag,
        ).toBe("ScriptTypeRequired");
        expect(json.scripted.asked()).toEqual([]);
      }),
  );

  test("how its refusals read", () => {
    expect(createErrors.ScriptNameRequired).toEqual({
      message: "Script name is required.",
    });
    expect(createErrors.ScriptTypeRequired).toEqual({
      message: "Script type is required.",
      hint: "Pass --type standalone or --type middleware.",
    });
    expect(createErrors.DomainNeedsPullZone).toEqual({
      message: "--domain requires a linked pull zone.",
      hint: "Drop --no-pull-zone to attach a custom domain.",
    });
  });
});

describe("scripts create: the kind written and printed is the one asked for", () => {
  effectTest.clocked(
    "when the API answers with another kind, the link file, the table and the document still hold the kind asked",
    () =>
      Effect.gen(function* () {
        const text = world({ creation: "of another kind" });
        yield* ending({}, text);
        expect(linkFile(text)).toContain('"scriptType": 1');
        expect(texts(text).join("\n")).toContain("Standalone");
        const json = world({ creation: "of another kind" });
        const exit = yield* ending({ output: "json" }, json);
        expect(resultOf(exit)?.document).toMatchObject({ type: "standalone" });
      }),
  );
});

describe("scripts create: the link", () => {
  const ELSEWHERE =
    '{\n  "id": 1003,\n  "name": "gamma-bare",\n  "scriptType": 1\n}\n';
  const QUESTION = {
    operation: "offer",
    message: "Replace existing link to gamma-bare?",
  };

  effectTest.clocked(
    "a directory linked to another script: with someone reading, replacing the link is offered; declined or cancelled the file is left as it was and the document says not linked",
    () =>
      Effect.gen(function* () {
        for (const answer of [false, CANCEL]) {
          const w = world({
            terminal: "both",
            link: ELSEWHERE,
            answers: [answer, "", false],
          });
          yield* ending({}, w);
          expect<unknown>(w.scripted.asked()[0]).toEqual(QUESTION);
          expect(linkFile(w)).toBe(ELSEWHERE);
          expect(texts(w)).not.toContain("Linked .bunny/script.json → 9001.");
        }
        const accepted = world({
          terminal: "both",
          link: ELSEWHERE,
          answers: [true, "", false],
        });
        yield* ending({}, accepted);
        expect(linkFile(accepted)).toContain('"id": 9001');
        expect(texts(accepted)).toContain("Linked .bunny/script.json → 9001.");
      }),
  );

  effectTest.clocked(
    "with nobody reading, or under JSON, the link is replaced unasked; --no-link and --link answer the question themselves",
    () =>
      Effect.gen(function* () {
        const quiet = world({ link: ELSEWHERE });
        yield* ending({}, quiet);
        expect(linkFile(quiet)).toContain('"id": 9001');
        const json = world({ terminal: "both", link: ELSEWHERE });
        expect(
          resultOf(yield* ending({ output: "json" }, json))?.document.linked,
        ).toBe(true);
        expect(json.scripted.asked()).toEqual([]);

        const unlinked = world({
          terminal: "both",
          link: ELSEWHERE,
          answers: ["", false],
        });
        yield* ending({ link: false }, unlinked);
        expect(linkFile(unlinked)).toBe(ELSEWHERE);
        expect(unlinked.scripted.asked()[0]?.operation).toBe("text");

        const forced = world({
          terminal: "both",
          link: ELSEWHERE,
          answers: ["", false],
        });
        yield* ending({ link: true }, forced);
        expect(linkFile(forced)).toContain('"id": 9001');
      }),
  );

  effectTest.clocked(
    "with stdout a terminal and stdin not, the question cannot be answered and counts as no: the existing link is kept",
    () =>
      Effect.gen(function* () {
        const w = world({
          terminal: "stdout",
          link: ELSEWHERE,
          answers: [CANCEL, CANCEL, CANCEL],
        });
        const exit = yield* ending({}, w);
        expect(Exit.isSuccess(exit)).toBe(true);
        expect(linkFile(w)).toBe(ELSEWHERE);
        // The three questions were still put: the link, the custom domain, the browser.
        expect(w.scripted.asked().map((asked) => asked.operation)).toEqual([
          "offer",
          "text",
          "offer",
        ]);
        // The browser offer, refused, says how to publish instead.
        expect(texts(w).at(-1)).toBe(PUBLISH_HINT);
        expect(w.opened).toEqual([]);
      }),
  );

  effectTest.clocked(
    "a link file that would be written outside the project is refused after the creation: the failure names the script that exists, and nothing is written",
    () =>
      Effect.gen(function* () {
        const w = world({ linkLeadsOut: true });
        const failure = failureOf(yield* ending({ output: "json" }, w));
        expect(failure).toMatchObject({
          _tag: "ScriptCreatedNotLinked",
          id: MADE,
          name: "my-script",
          path: LINK,
        });
        expect(w.created).toHaveLength(1);
        expect(w.files.read("/elsewhere/script.json")).toBeUndefined();
        expect(createErrors.ScriptCreatedNotLinked(notLinked(failure))).toEqual(
          {
            message: `Created script "my-script" (9001), but did not link this directory: refusing to write ${LINK}, which leads outside the project.`,
            hint: "The script exists: do not create it again. Run `bunny scripts link --id 9001` once the directory can be linked.",
          },
        );
        // A link file the system will not write: the same error, with the system's code, after the one creation.
        const blocked = world({ stateIsFile: true });
        const unwritten = failureOf(yield* ending({ output: "json" }, blocked));
        expect(unwritten).toMatchObject({
          _tag: "ScriptCreatedNotLinked",
          id: MADE,
          path: LINK,
          code: "ENOTDIR",
        });
        expect(blocked.created).toHaveLength(1);
        expect(
          createErrors.ScriptCreatedNotLinked(notLinked(unwritten)).message,
        ).toBe(
          `Created script "my-script" (9001), but did not link this directory: could not write ${LINK} (ENOTDIR).`,
        );
        // A link file that is there and cannot be read fails the command before anything is sent.
        const unreadable = world({ linkIsDirectory: true });
        expect(failureOf(yield* ending({}, unreadable))).toMatchObject({
          _tag: "ProjectFileUnavailable",
          operation: "read",
          path: LINK,
          code: "EISDIR",
        });
        expect(unreadable.created).toEqual([]);
        // With --no-link nothing is written, so nothing is refused.
        const unlinked = world({ linkLeadsOut: true });
        expect(
          Exit.isSuccess(
            yield* ending({ link: false, output: "json" }, unlinked),
          ),
        ).toBe(true);
      }),
  );
});

describe("scripts create: an answer that cannot be read", () => {
  effectTest.clocked(
    "the command fails saying the script may exist, writes no link and asks nothing more",
    () =>
      Effect.gen(function* () {
        const w = world({ terminal: "both", creation: "unread" });
        const failure = failureOf(yield* ending({}, w));
        expect(failure).toEqual(
          new ScriptCreationUnread({ name: "my-script" }),
        );
        expect(linkFile(w)).toBeUndefined();
        expect(w.scripted.asked()).toEqual([]);
        expect(w.captured.lines()).toEqual([]);
        expect(
          createErrors.ScriptCreationUnread(
            new ScriptCreationUnread({ name: "my-script" }),
          ),
        ).toEqual({
          message:
            'bunny.net answered the creation of "my-script" with success, in a form this version of the CLI cannot read: the script may exist.',
          hint: "Run `bunny scripts list` before creating it again: a second script of that name may be made.",
        });
      }),
  );
});

describe("scripts create --domain, under JSON", () => {
  effectTest.clocked(
    "the name is added to the new script's zone and nothing more: no certificate, no Bunny DNS, no question",
    () =>
      Effect.gen(function* () {
        const w = world({ terminal: "both" });
        const exit = yield* ending(
          { domain: " https://Shop.Example.net/ ", output: "json" },
          w,
        );
        expect<unknown>(resultOf(exit)).toEqual({
          document: document({
            customDomain: { hostname: "Shop.Example.net", cnameTarget: TARGET },
          }),
          exitCode: 0,
        });
        expect(w.zones.calls).toEqual(["add", "list"]);
        expect(w.dnsCalls).toEqual([]);
        expect(w.scripted.asked()).toEqual([]);
      }),
  );

  effectTest.clocked(
    "an add that fails is the document with customDomainError and exit 1: the script is there, linked, and its domain is not",
    () =>
      Effect.gen(function* () {
        const refusal = new ApiRejected({
          operation: "pullZonePublicAddHostname",
          status: 400,
          message: "The hostname is already registered.",
        });
        const w = world({ faults: [{ operation: "add", failure: refusal }] });
        const exit = yield* ending({ domain: DOMAIN, output: "json" }, w);
        expect<unknown>(resultOf(exit)).toEqual({
          document: document({
            customDomainError: "The hostname is already registered.",
          }),
          exitCode: 1,
        });
        expect(linkFile(w)).toContain('"id": 9001');
      }),
  );

  effectTest.clocked(
    "an add that worked and a zone that could not be read afterwards is said as that, not as an add that failed",
    () =>
      Effect.gen(function* () {
        const w = world({
          faults: [
            {
              operation: "list",
              failure: new ApiRejected({
                operation: "pullZonePublicIndex",
                status: 500,
                message: "Internal server error.",
              }),
            },
          ],
        });
        const exit = yield* ending({ domain: DOMAIN, output: "json" }, w);
        expect<unknown>(resultOf(exit)).toEqual({
          document: document({
            // The same sentence as the warning in text.
            customDomainError: `Added ${DOMAIN} to pull zone ${MADE_ZONE}, but couldn't read the zone afterwards: Internal server error.`,
          }),
          exitCode: 1,
        });
      }),
  );

  effectTest.clocked(
    "a script the API gave no pull zone has nothing to add the domain to: the document, no error, exit 0",
    () =>
      Effect.gen(function* () {
        const w = world({ creation: "without a zone" });
        const exit = yield* ending({ domain: DOMAIN, output: "json" }, w);
        expect<unknown>(resultOf(exit)).toEqual({
          document: document({ hostname: null }),
          exitCode: 0,
        });
        expect(w.zones.calls).toEqual([]);
      }),
  );
});

describe("scripts create: the custom domain, in text", () => {
  const ADDED = `Added ${DOMAIN} to pull zone ${MADE_ZONE}.`;
  const CNAME = `  CNAME  ${DOMAIN}  ->  ${TARGET}`;

  effectTest.clocked(
    "with nobody reading: added, the CNAME with its plain arrow, the hint without an id in a linked directory, the deploy hint, and nothing asked or looked at",
    () =>
      Effect.gen(function* () {
        const w = world();
        const exit = yield* ending({ domain: DOMAIN }, w);
        expect(resultOf(exit)?.exitCode).toBe(0);
        expect(texts(w).slice(-9)).toEqual([
          ADDED,
          "",
          "Point your DNS at bunny.net to activate it:",
          CNAME,
          "",
          "Then enable HTTPS once DNS is live:",
          `  bunny scripts domains ssl ${DOMAIN}`,
          "",
          DEPLOY_HINT,
        ]);
        expect(w.dnsCalls).toEqual([]);
        expect(w.scripted.asked()).toEqual([]);
        expect(w.looks).toEqual([]);
      }),
  );

  effectTest.clocked(
    "without a link the commands to run later name the script",
    () =>
      Effect.gen(function* () {
        const w = world({
          faults: [
            {
              operation: "add",
              failure: new ApiRejected({
                operation: "pullZonePublicAddHostname",
                status: 500,
                message: "Internal server error.",
              }),
              times: 1,
            },
          ],
        });
        yield* ending({ domain: DOMAIN, link: false }, w);
        expect(texts(w)).toContain(
          `Couldn't add ${DOMAIN}: Internal server error.`,
        );
        expect(texts(w)).toContain(
          `  Retry: bunny scripts domains add ${DOMAIN} --id ${MADE}`,
        );
        const hinted = world();
        yield* ending({ domain: DOMAIN, link: false }, hinted);
        expect(texts(hinted)).toContain(
          `  bunny scripts domains ssl ${DOMAIN} --id ${MADE}`,
        );
      }),
  );

  effectTest.clocked(
    "a failed add is a warning with how to retry, and ends the setup: exit 0, no CNAME, the browser still offered for the script's own address",
    () =>
      Effect.gen(function* () {
        const w = world({
          terminal: "both",
          answers: [true],
          faults: [
            {
              operation: "add",
              failure: new ApiRejected({
                operation: "pullZonePublicAddHostname",
                status: 400,
                message: "The hostname is already registered.",
              }),
            },
            {
              operation: "list",
              failure: new ApiUnreachable({ operation: "pullZonePublicIndex" }),
            },
          ],
        });
        const exit = yield* ending({ domain: DOMAIN }, w);
        expect(resultOf(exit)?.exitCode).toBe(0);
        expect(w.captured.lines()).toContainEqual({
          channel: "warn",
          text: `Couldn't add ${DOMAIN}: The hostname is already registered.`,
        });
        expect(texts(w)).toContain(
          `  Retry: bunny scripts domains add ${DOMAIN}`,
        );
        expect(texts(w)).not.toContain(CNAME);
        expect(w.dnsCalls).toEqual([]);
        expect(w.opened).toEqual([OWN]);
      }),
  );

  effectTest.clocked(
    "an add that worked and a zone that could not be read afterwards is said as that",
    () =>
      Effect.gen(function* () {
        const w = world({
          faults: [
            {
              operation: "list",
              failure: new ApiRejected({
                operation: "pullZonePublicIndex",
                status: 500,
                message: "Internal server error.",
              }),
            },
          ],
        });
        yield* ending({ domain: DOMAIN }, w);
        expect(w.captured.lines()).toContainEqual({
          channel: "warn",
          text: `Added ${DOMAIN} to pull zone ${MADE_ZONE}, but couldn't read the zone afterwards: Internal server error.`,
        });
        expect(texts(w)).toContain(
          `  Retry: bunny scripts domains add ${DOMAIN}`,
        );
        expect(texts(w).join("\n")).not.toContain("Couldn't add");
      }),
  );

  effectTest.clocked(
    "asked when someone reads and no --domain is given; typed, it is set up; blank or cancelled, it is skipped and the command goes on",
    () =>
      Effect.gen(function* () {
        const typed = world({
          terminal: "both",
          answers: [" https://Shop.Example.net/ ", false, false],
          bunnyDns: { zone: Option.none() },
        });
        yield* ending({}, typed);
        expect(typed.scripted.asked().map((asked) => asked.message)).toEqual([
          "Custom domain (leave blank to skip):",
          "Wait for DNS and enable HTTPS now?",
          "Open script in browser?",
        ]);
        expect(texts(typed)).toContain(
          `Added Shop.Example.net to pull zone ${MADE_ZONE}.`,
        );
        for (const answer of ["", "   ", CANCEL]) {
          const skipped = world({ terminal: "both", answers: [answer, false] });
          const exit = yield* ending({}, skipped);
          expect(resultOf(exit)?.exitCode).toBe(0);
          expect(skipped.zones.calls).toEqual([]);
          expect(texts(skipped).at(-1)).toBe(PUBLISH_HINT);
        }
      }),
  );

  effectTest.clocked(
    "with stdout a terminal and stdin not, Bunny DNS is still looked at for a --domain, and the wait cannot be accepted",
    () =>
      Effect.gen(function* () {
        const w = world({
          terminal: "stdout",
          answers: [CANCEL, CANCEL],
          bunnyDns: { zone: Option.none() },
        });
        const exit = yield* ending({ domain: DOMAIN }, w);
        expect(resultOf(exit)?.exitCode).toBe(0);
        expect(w.dnsCalls).toEqual([
          `findZone ${DOMAIN}`,
          `findDelegatedCandidate ${DOMAIN}`,
        ]);
        expect(w.looks).toEqual([]);
        expect(texts(w)).toContain(CNAME);
      }),
  );

  effectTest.clocked(
    "a certificate issued by the wait makes the custom domain what the browser is offered; without one it is the script's own address",
    () =>
      Effect.gen(function* () {
        const issued = world({
          terminal: "both",
          answers: [true, true],
          bunnyDns: { zone: Option.none() },
          dns: () => true,
        });
        yield* ending({ domain: DOMAIN }, issued);
        expect(issued.opened).toEqual([`https://${DOMAIN}`]);
        // The setup forces HTTPS on the domain.
        expect(
          (issued.zones.zones().get(PullZoneId.make(MADE_ZONE)) ?? []).find(
            (entry) => entry.name === DOMAIN,
          ),
        ).toMatchObject({ certified: true, forceSsl: true });
        expect(texts(issued)).toContain(`  Opening https://${DOMAIN}`);

        const declined = world({
          terminal: "both",
          answers: [false, true],
          bunnyDns: { zone: Option.none() },
        });
        yield* ending({ domain: DOMAIN }, declined);
        expect(declined.opened).toEqual([OWN]);
      }),
  );

  effectTest.clocked(
    "the Bunny DNS zone found is linked to the directory in a linked project, and not with --no-link",
    () =>
      Effect.gen(function* () {
        const bunnyDns = {
          zone: Option.some(ZONE),
          record: "declined",
        } as const;
        const linked = world({
          terminal: "both",
          answers: [false, false],
          bunnyDns,
        });
        yield* ending({ domain: DOMAIN }, linked);
        expect(linked.dnsCalls).toEqual([
          `findZone ${DOMAIN}`,
          "linkDirectory example.net",
          `offerRecord ${DOMAIN} to ${MADE_ZONE}`,
        ]);
        const unlinked = world({
          terminal: "both",
          answers: [false, false],
          bunnyDns,
        });
        yield* ending({ domain: DOMAIN, link: false }, unlinked);
        expect(unlinked.dnsCalls).toEqual([
          `findZone ${DOMAIN}`,
          `offerRecord ${DOMAIN} to ${MADE_ZONE}`,
        ]);
      }),
  );

  effectTest.clocked(
    "a record set through Bunny DNS ends the setup there: the certificate at once, no CNAME and no question about waiting, and the browser is offered the custom domain",
    () =>
      Effect.gen(function* () {
        const w = world({
          terminal: "both",
          answers: [true],
          bunnyDns: { zone: Option.some(ZONE), record: "created" },
        });
        const exit = yield* ending({ domain: DOMAIN }, w);
        expect(resultOf(exit)?.exitCode).toBe(0);
        expect(texts(w)).not.toContain(CNAME);
        expect(w.scripted.asked().map((asked) => asked.message)).toEqual([
          "Open script in browser?",
        ]);
        expect(w.looks).toEqual([]);
        expect(w.opened).toEqual([`https://${DOMAIN}`]);
      }),
  );

  const SETUP_FAILURES = [
    [
      "a wait that sees DNS and gets no certificate in three attempts",
      {
        answers: [true, false],
        bunnyDns: { zone: Option.none<FoundDnsZone>() },
        dns: () => true,
        faults: [
          {
            operation: "issueCertificate",
            failure: new ApiRejected({
              operation: "pullZonePublicLoadFreeCertificate",
              status: 400,
              message: "not pointing",
            }),
          },
        ],
      },
      "DNS is live, but the certificate couldn't be issued: not pointing",
    ],
    [
      "a wait that times out",
      {
        answers: [true, false],
        bunnyDns: { zone: Option.none<FoundDnsZone>() },
        faults: [
          {
            operation: "issueCertificate",
            failure: new ApiRejected({
              operation: "pullZonePublicLoadFreeCertificate",
              status: 400,
              message: "not pointing",
            }),
          },
        ],
      },
      `DNS for ${DOMAIN} hasn't propagated yet (gave up after 10 minutes).`,
    ],
    [
      "a wait stopped by a refused key (D26)",
      {
        answers: [true, false],
        bunnyDns: { zone: Option.none<FoundDnsZone>() },
        dns: () => true,
        faults: [
          {
            operation: "issueCertificate",
            failure: new ApiRejected({
              operation: "pullZonePublicLoadFreeCertificate",
              status: 401,
              message: "Unauthorized",
            }),
          },
        ],
      },
      "Unauthorized",
    ],
    [
      "a Bunny DNS record the API refuses after it was confirmed",
      {
        answers: [false],
        bunnyDns: {
          zone: Option.some(ZONE),
          record: new LegacyFailure({
            message: "The record could not be saved.",
            status: 400,
          }),
        },
      },
      "The record could not be saved.",
    ],
    [
      "a Bunny DNS write that fails with a code",
      {
        answers: [false],
        bunnyDns: {
          zone: Option.some(ZONE),
          record: new BunnyDnsFailed({ code: "ECONNRESET" }),
        },
      },
      "The Bunny DNS request could not be completed (ECONNRESET).",
    ],
    [
      "a directory that cannot be linked to the DNS zone",
      {
        answers: [false],
        bunnyDns: {
          zone: Option.some(ZONE),
          link: new DnsZoneLinkFailed({
            domain: "example.net",
            code: "EACCES",
          }),
        },
      },
      "Could not link this directory to DNS zone example.net (EACCES).",
    ],
  ] as const;

  for (const [what, options, sentence] of SETUP_FAILURES) {
    effectTest.clocked(
      `${what} is a warning with how to retry later, never the command's failure: exit 0, and the browser is offered the script's own address`,
      () =>
        Effect.gen(function* () {
          const w = world({ terminal: "both", ...options });
          const exit = yield* ending({ domain: DOMAIN }, w);
          expect(resultOf(exit)?.exitCode).toBe(0);
          expect(w.captured.lines()).toContainEqual({
            channel: "warn",
            text: `Couldn't finish setting up ${DOMAIN}: ${sentence}`,
          });
          expect(texts(w)).toContain(
            `  Retry later: bunny scripts domains add ${DOMAIN} --wait`,
          );
          expect(w.scripted.unused()).toEqual([]);
          expect(w.scripted.asked().at(-1)?.message).toBe(
            "Open script in browser?",
          );
          expect(w.progress.running()).toBe(0);
        }),
      20_000,
    );
  }

  effectTest.clocked(
    "a domain given for a script the API gave no pull zone: one warning, no blank line after it, and the deploy hint in place of the browser",
    () =>
      Effect.gen(function* () {
        const w = world({ terminal: "both", creation: "without a zone" });
        yield* ending({ domain: DOMAIN }, w);
        expect(w.captured.lines().slice(-2)).toEqual([
          {
            channel: "warn",
            text: "No linked pull zone — can't attach a custom domain.",
          },
          { channel: "dim", text: DEPLOY_HINT },
        ]);
        expect(w.scripted.asked()).toEqual([]);
        expect(w.opened).toEqual([]);
      }),
  );
});

describe("scripts create: flags and answers that are not what they seem", () => {
  effectTest.clocked(
    "--no-domain is no domain: the script is created and nothing is added",
    () =>
      Effect.gen(function* () {
        const w = world();
        const exit = yield* ending({ domain: false }, w);
        expect(resultOf(exit)?.exitCode).toBe(0);
        expect(w.created).toHaveLength(1);
        expect(w.zones.calls).toEqual([]);
        // And it is no clash with --no-pull-zone.
        const bare = world();
        expect(
          Exit.isSuccess(
            yield* ending({ domain: false, "pull-zone": false }, bare),
          ),
        ).toBe(true);
      }),
  );

  effectTest.clocked(
    "the negated spellings of the text flags: --no-pull-zone-name is no name for the zone, and --no-name gives no name, so the name is required",
    () =>
      Effect.gen(function* () {
        const unnamedZone = world();
        yield* ending({ "pull-zone-name": false, output: "json" }, unnamedZone);
        expect(unnamedZone.created).toMatchObject([
          { pullZone: Option.some({ name: Option.none() }) },
        ]);
        const unnamed = world({ terminal: "both" });
        expect(failureOf(yield* ending({ name: false }, unnamed))?._tag).toBe(
          "ScriptNameRequired",
        );
        expect(unnamed.created).toEqual([]);
        expect(unnamed.progress.events()).toEqual([]);
      }),
  );

  effectTest.clocked(
    "--type given twice is refused by name: as a list it named no kind, and the link's kind was created in its place",
    () =>
      Effect.gen(function* () {
        // The link remembers middleware; standalone is asked for, twice.
        const w = world({ link: '{"scriptType":2}' });
        expect(
          failureOf(yield* ending({ type: ["standalone", "standalone"] }, w)),
        ).toMatchObject({ _tag: "FlagGivenTwice", flag: "type" });
        expect(w.created).toEqual([]);
        // Negated, it is no flag: the link's kind is taken, as with no --type at all.
        const negated = world({ link: '{"scriptType":2}' });
        yield* ending({ type: false, output: "json" }, negated);
        expect(negated.created).toMatchObject([{ kind: "middleware" }]);
      }),
  );

  effectTest.clocked(
    "a text flag given more than once is refused by name before anything is sent",
    () =>
      Effect.gen(function* () {
        for (const [flag, given] of [
          ["domain", { domain: ["a.example.net", "b.example.net"] }],
          ["domain", { domain: ["a.example.net", false] }],
          ["pull-zone-name", { "pull-zone-name": ["one", "two"] }],
        ] as const) {
          const w = world();
          const failure = failureOf(yield* ending(given, w));
          expect(failure).toMatchObject({ _tag: "FlagGivenTwice", flag });
          expect(w.created).toEqual([]);
        }
        expect(
          createErrors.FlagGivenTwice(new FlagGivenTwice({ flag: "domain" })),
        ).toEqual({
          message: "--domain was given more than once.",
          hint: "Pass it once.",
        });
      }),
  );

  effectTest.clocked(
    "a creation answered with two pull zones goes on with the first",
    () =>
      Effect.gen(function* () {
        const w = world({ creation: "with two zones" });
        const exit = yield* ending({ domain: DOMAIN, output: "json" }, w);
        expect<unknown>(resultOf(exit)?.document).toMatchObject({
          hostname: OWN,
          customDomain: { hostname: DOMAIN, cnameTarget: TARGET },
        });
      }),
  );

  effectTest.clocked(
    "a bug is not turned into a warning or a document: a defect inside the setup, or in the add under JSON, ends the command as a defect",
    () =>
      Effect.gen(function* () {
        // The scripted Bunny DNS dies when it is asked what the test did not script: here, the record offer.
        const text = world({
          terminal: "both",
          bunnyDns: { zone: Option.some(ZONE) },
        });
        const died = yield* ending(
          { domain: DOMAIN },
          text,
          "30 minutes",
          true,
        );
        expect(Exit.isFailure(died) && Cause.isDie(died.cause)).toBe(true);
        expect(texts(text).join("\n")).not.toContain("Couldn't finish");
        // The in-memory zones die on an add of a name another zone holds: a write outside what the port promises.
        const json = world();
        const diedToo = yield* ending(
          { domain: "shop.example.com", output: "json" },
          json,
          "30 minutes",
          true,
        );
        expect(Exit.isFailure(diedToo) && Cause.isDie(diedToo.cause)).toBe(
          true,
        );
      }),
  );

  effectTest.clocked(
    "--pull-zone-name with --no-pull-zone asks for no zone, and so for no name",
    () =>
      Effect.gen(function* () {
        const w = world();
        yield* ending(
          { "pull-zone": false, "pull-zone-name": "custom", output: "json" },
          w,
        );
        expect(w.created).toMatchObject([{ pullZone: Option.none() }]);
      }),
  );

  effectTest.clocked(
    "without a login the command says so before anything is shown as under way, and creates nothing",
    () =>
      Effect.gen(function* () {
        const w = world({ loggedIn: false, terminal: "both" });
        expect(failureOf(yield* ending({}, w))?._tag).toBe("NotLoggedIn");
        expect(w.created).toEqual([]);
        expect(w.progress.events()).toEqual([]);
        // The flags are still judged first: the type is asked before the login is looked at.
        const untyped = world({ loggedIn: false });
        expect(
          failureOf(yield* ending({ type: undefined }, untyped))?._tag,
        ).toBe("ScriptTypeRequired");
      }),
  );

  effectTest.clocked(
    "an address the API sends empty is no address for a person: no Hostname row, and the deploy hint in place of the browser; the document holds it as sent",
    () =>
      Effect.gen(function* () {
        const w = world({
          terminal: "both",
          creation: "with an empty address",
          answers: [""],
        });
        yield* ending({}, w);
        expect(texts(w).join("\n")).not.toContain("Hostname");
        expect(texts(w).at(-1)).toBe(DEPLOY_HINT);
        expect(w.opened).toEqual([]);
        const json = world({ creation: "with an empty address" });
        expect(
          resultOf(yield* ending({ output: "json" }, json))?.document,
        ).toMatchObject({ hostname: "" });
      }),
  );

  effectTest.clocked(
    "--verbose reaches the setup: a skipped Bunny DNS check is said under it, and only under it",
    () =>
      Effect.gen(function* () {
        const bunnyDns = {
          zone: new BunnyDnsUnavailable({ reason: "ENOTFOUND" }),
        };
        const SAID = "  Bunny DNS check skipped: ENOTFOUND";
        const loud = world({
          terminal: "both",
          answers: [false, false],
          bunnyDns,
        });
        yield* ending({ domain: DOMAIN, verbose: true }, loud);
        expect(texts(loud)).toContain(SAID);
        const quiet = world({
          terminal: "both",
          answers: [false, false],
          bunnyDns,
        });
        yield* ending({ domain: DOMAIN }, quiet);
        expect(texts(quiet)).not.toContain(SAID);
      }),
  );
});

describe("scripts create: the browser and a custom domain", () => {
  effectTest.clocked(
    "a custom domain that merely starts with http is a host, opened over HTTPS",
    () =>
      Effect.gen(function* () {
        const w = world({
          terminal: "both",
          answers: [true, true],
          bunnyDns: { zone: Option.none() },
          dns: () => true,
        });
        yield* ending({ domain: "http-status.example.net" }, w);
        expect(w.opened).toEqual(["https://http-status.example.net"]);
      }),
  );
});

describe("scripts create: the browser", () => {
  effectTest.clocked(
    "offered when someone reads and the script has an address; accepted, the address is opened as it is; with nobody reading, the deploy hint",
    () =>
      Effect.gen(function* () {
        const accepted = world({ terminal: "both", answers: ["", true] });
        yield* ending({}, accepted);
        expect(accepted.opened).toEqual([OWN]);
        expect(texts(accepted).at(-1)).toBe(`  Opening ${OWN}`);

        const quiet = world();
        yield* ending({}, quiet);
        expect(quiet.opened).toEqual([]);
        expect(texts(quiet).at(-1)).toBe(DEPLOY_HINT);

        // Without a pull zone there is no address, so nothing is asked at all.
        const bare = world({ terminal: "both" });
        yield* ending({ "pull-zone": false }, bare);
        expect(bare.scripted.asked()).toEqual([]);
        expect(texts(bare).at(-1)).toBe(DEPLOY_HINT);
      }),
  );
});

const CONFIG = `${ROOT}/bunny.jsonc`;
const ABOVE = "/work/bunny.jsonc";
const section = (body: string): string =>
  `{\n  "version": "2026-05-11",\n  "scripts": ${body}\n}\n`;
/** A section that names no script; its name and type are not what the tests create. */
const NO_ID = section(
  '{\n    "name": "site",\n    "type": "middleware",\n    "main": "dist/index.js"\n  }',
);
/** A section that takes `scripts.id` and not `pullZones`: a comment follows its last key. */
const NO_PLACE_FOR_ZONE = section(
  '{\n    "main": "dist/index.js" // the built file\n  }',
);
/** A section the id cannot be put in: a comment opens on its line and closes below. */
const NO_PLACE = `{\n  "version": "2026-05-11",\n  "scripts": { /* opens\n  closes */\n    "main": "dist/index.js"\n  }\n}\n`;
const WROTE_ID =
  "Wrote scripts.id to bunny.jsonc. Commit it: without it, deploy --force creates another script.";
const CREATED = 'Created script "my-script" (9001).';
const WROTE_ZONE = `Wrote pull zone ${MADE_ZONE} to scripts.pullZones in bunny.jsonc.`;
const configText = (w: World, path = CONFIG) => w.configs.get(path)?.text;
/** What the file's section says of the script and its zones. */
const recordedIn = (w: World) => {
  const decoded = decodeScriptsConfig(configText(w) ?? "");
  return decoded.kind === "config"
    ? { id: decoded.value.id, pullZones: decoded.value.pullZones }
    : undefined;
};
const warnings = (w: World) =>
  w.captured
    .lines()
    .filter((line) => line.channel === "warn")
    .map((line) => line.text);
const successes = (w: World) =>
  w.captured
    .lines()
    .filter((line) => line.channel === "success")
    .map((line) => line.text);

describe("scripts create: beside a bunny.jsonc that is a symbolic link, on the live ProjectConfig and a disk", () => {
  /** A directory whose `bunny.jsonc` is a link to `conf/real.jsonc`, which holds `text` when one is given and is not there otherwise. */
  const linked = (text?: string) =>
    Effect.map(temporaryDirectory("create-config-link"), (directory) => {
      const real = join(directory, "conf", "real.jsonc");
      const link = join(directory, "bunny.jsonc");
      mkdirSync(join(directory, "conf"));
      if (text !== undefined) writeFileSync(real, text);
      symlinkSync(real, link);
      return { directory, real, link };
    });

  effectTest.clocked(
    "the id and the zone are written to the file the link leads to, and the link stays a link",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { directory, real, link } = yield* linked(NO_ID);
          const w = world({ configOnDisk: directory });
          const exit = yield* ending({}, w);
          expect(resultOf(exit)?.exitCode).toBe(0);
          expect(w.created).toHaveLength(1);
          const decoded = decodeScriptsConfig(readFileSync(real, "utf8"));
          expect(
            decoded.kind === "config"
              ? { id: decoded.value.id, pullZones: decoded.value.pullZones }
              : undefined,
          ).toEqual({
            id: MADE,
            pullZones: [{ id: MADE_ZONE, name: "my-script-zone" }],
          });
          expect(lstatSync(link).isSymbolicLink()).toBe(true);
          expect(successes(w)).toContain(WROTE_ID);
          expect(successes(w)).toContain(WROTE_ZONE);
        }),
      ),
  );

  effectTest.clocked(
    "with --no-link the file the link leads to is byte for byte as it was, and is not read",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { directory, real, link } = yield* linked(NO_ID);
          const w = world({ configOnDisk: directory });
          const exit = yield* ending({ link: false }, w);
          expect(resultOf(exit)?.exitCode).toBe(0);
          expect(w.created).toHaveLength(1);
          expect(readFileSync(real, "utf8")).toBe(NO_ID);
          expect(lstatSync(link).isSymbolicLink()).toBe(true);
          expect(w.order).toEqual([]);
        }),
      ),
  );

  effectTest.clocked(
    "a link to nothing: the script is created and linked, and nothing is made where the link leads",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { directory, real, link } = yield* linked();
          const w = world({ configOnDisk: directory });
          const exit = yield* ending({}, w);
          expect(resultOf(exit)?.exitCode).toBe(0);
          expect(w.created).toHaveLength(1);
          expect(lstatSync(real, { throwIfNoEntry: false })).toBeUndefined();
          expect(lstatSync(link).isSymbolicLink()).toBe(true);
          expect(successes(w)).not.toContain(WROTE_ID);
          expect(JSON.parse(linkFile(w) ?? "{}")).toMatchObject({ id: MADE });
        }),
      ),
  );
});

describe("scripts create: beside a bunny.jsonc with a scripts section and no id", () => {
  effectTest.clocked(
    "the id is written, then the zone, then the link file; the script is announced first, as `deploy --force` announces it, then one line for each write; the section's name and type are neither used nor checked",
    () =>
      Effect.gen(function* () {
        const w = world({ configs: { [CONFIG]: { text: NO_ID } } });
        const exit = yield* ending({}, w);
        expect<unknown>(resultOf(exit)).toEqual({
          document: document(),
          exitCode: 0,
        });
        expect(w.created).toEqual([
          expect.objectContaining({ name: "my-script", kind: "standalone" }),
        ]);
        expect(w.order).toEqual([
          "readHere",
          "rewrite",
          "rewrite",
          "link script.json",
        ]);
        expect(recordedIn(w)).toEqual({
          id: MADE,
          pullZones: [{ id: MADE_ZONE, name: "my-script-zone" }],
        });
        expect(configText(w)).toContain('"name": "site"');
        expect(configText(w)).toContain('"type": "middleware"');
        expect(successes(w)).toEqual([
          'Created script "my-script" (9001).',
          WROTE_ID,
          WROTE_ZONE,
          "Linked .bunny/script.json → 9001.",
        ]);
        expect(warnings(w)).toEqual([]);
        expect(JSON.parse(linkFile(w) ?? "{}")).toMatchObject({ id: MADE });
      }),
  );

  effectTest.clocked(
    "under JSON the same writes and the same two lines, none on stdout, and the document has no key for the file",
    () =>
      Effect.gen(function* () {
        const w = world({ configs: { [CONFIG]: { text: NO_ID } } });
        const exit = yield* ending({ output: "json" }, w);
        expect<unknown>(resultOf(exit)).toEqual({
          document: document(),
          exitCode: 0,
        });
        expect(recordedIn(w)?.id).toBe(MADE);
        expect(w.captured.stdout()).toEqual([]);
        expect(w.captured.stderr()).toEqual([
          `success: ${WROTE_ID}`,
          `success: ${WROTE_ZONE}`,
        ]);
      }),
  );

  effectTest.clocked(
    "with --no-pull-zone, and with a creation that answers no zone, the id alone is written and nothing is said of a zone",
    () =>
      Effect.gen(function* () {
        const unasked = world({ configs: { [CONFIG]: { text: NO_ID } } });
        yield* ending({ "pull-zone": false }, unasked);
        expect(recordedIn(unasked)).toEqual({ id: MADE, pullZones: undefined });
        expect(unasked.order).toEqual([
          "readHere",
          "rewrite",
          "link script.json",
        ]);
        expect(successes(unasked).slice(0, 2)).toEqual([CREATED, WROTE_ID]);
        expect(successes(unasked)).not.toContain(WROTE_ZONE);
        expect(warnings(unasked)).toEqual([]);

        const unanswered = world({
          configs: { [CONFIG]: { text: NO_ID } },
          creation: "without a zone",
        });
        yield* ending({}, unanswered);
        expect(recordedIn(unanswered)).toEqual({
          id: MADE,
          pullZones: undefined,
        });
        expect(warnings(unanswered)).toEqual([]);
        // With `--no-pull-zone` the zone's write is not prepared either (`wantsZone` in `prepareSection`). No row here can show that: a creation that asks for no zone answers none, so a prepared write would never be made, and the preparation itself reads a text the command already holds and prints nothing. Preparing it all the same would change nothing a person or the file sees.
      }),
  );

  effectTest.clocked(
    "a file that cannot take the id: the script is created all the same, a warning gives the id and the zone's entry to write by hand, and the zone is not attempted; the control writes both",
    () =>
      Effect.gen(function* () {
        const readOnly = world({
          configs: { [CONFIG]: { text: NO_ID, unwritable: "EACCES" } },
        });
        const exit = yield* ending({}, readOnly);
        expect(resultOf(exit)?.exitCode).toBe(0);
        expect(readOnly.created).toHaveLength(1);
        expect(configText(readOnly)).toBe(NO_ID);
        // Nothing was tried on the file once the script existed: the kept failure is the answer.
        expect(readOnly.order).toEqual(["readHere", "link script.json"]);
        expect(warnings(readOnly)).toEqual([
          `The id of script "my-script" (9001) was not written to bunny.jsonc (EACCES). Set scripts.id to 9001 there by hand, and "pullZones": [{ "id": ${MADE_ZONE} }].`,
        ]);
        expect(successes(readOnly)).toEqual([
          CREATED,
          "Linked .bunny/script.json → 9001.",
        ]);
        // That the script exists is said before the warning about the file.
        expect(
          readOnly.captured
            .lines()
            .filter((line) => ["success", "warn"].includes(line.channel))
            .map((line) => line.channel),
        ).toEqual(["success", "warn", "success"]);

        // A text the id cannot be placed in: the words of the row that refuses before a creation.
        const noPlace = world({ configs: { [CONFIG]: { text: NO_PLACE } } });
        yield* ending({ "pull-zone": false }, noPlace);
        expect(configText(noPlace)).toBe(NO_PLACE);
        expect(warnings(noPlace)).toEqual([
          'The id of script "my-script" (9001) was not written to bunny.jsonc (a comment is where it would go). Set scripts.id to 9001 there by hand.',
        ]);

        // The control: the same run on a file that can be written says neither.
        const control = world({ configs: { [CONFIG]: { text: NO_ID } } });
        yield* ending({}, control);
        expect(warnings(control)).toEqual([]);
        expect(recordedIn(control)?.id).toBe(MADE);
      }),
  );

  effectTest.clocked(
    "a file that takes the id and not the zone: the id is written, and a warning gives the zone's entry, in the words of a file that cannot take one",
    () =>
      Effect.gen(function* () {
        const w = world({
          configs: { [CONFIG]: { text: NO_PLACE_FOR_ZONE } },
        });
        yield* ending({}, w);
        expect(recordedIn(w)).toEqual({ id: MADE, pullZones: undefined });
        expect(w.order).toEqual(["readHere", "rewrite", "link script.json"]);
        expect(successes(w).slice(0, 2)).toEqual([CREATED, WROTE_ID]);
        expect(warnings(w)).toEqual([
          `Pull zone ${MADE_ZONE} ("my-script-zone") was not written to bunny.jsonc (a comment is where it would go). List it in scripts.pullZones there as { "id": ${MADE_ZONE} }.`,
        ]);
      }),
  );

  effectTest.clocked(
    "a write that fails after its preparation: the first leaves the id unwritten and the zone unattempted; the second leaves the id written and warns of the zone",
    () =>
      Effect.gen(function* () {
        // Found writable when it was prepared, and not once the creation is asked for.
        const refusedLater = world({
          configs: { [CONFIG]: { text: NO_ID } },
          whenCreating: (configs) =>
            configs.set(CONFIG, { text: NO_ID, unwritable: "EROFS" }),
        });
        yield* ending({}, refusedLater);
        expect(refusedLater.order).toEqual([
          "readHere",
          "rewrite",
          "link script.json",
        ]);
        expect(configText(refusedLater)).toBe(NO_ID);
        expect(warnings(refusedLater)).toEqual([
          `The id of script "my-script" (9001) was not written to bunny.jsonc (EROFS). Set scripts.id to 9001 there by hand, and "pullZones": [{ "id": ${MADE_ZONE} }].`,
        ]);

        // The file is gone by the time of the write.
        const gone = world({
          configs: { [CONFIG]: { text: NO_ID } },
          whenCreating: (configs) => void configs.delete(CONFIG),
        });
        yield* ending({ "pull-zone": false }, gone);
        expect(warnings(gone)).toEqual([
          'The id of script "my-script" (9001) was not written to bunny.jsonc (the file is no longer there). Set scripts.id to 9001 there by hand.',
        ]);

        // The file names another script by the time of the write: it is left as it is, and nothing is to be set by hand.
        const named = section('{\n    "id": 4242\n  }');
        const taken = world({
          configs: { [CONFIG]: { text: NO_ID } },
          whenCreating: (configs) => void configs.set(CONFIG, { text: named }),
        });
        yield* ending({}, taken);
        expect(configText(taken)).toBe(named);
        expect(warnings(taken)).toEqual([
          'The id of script "my-script" (9001) was not written to bunny.jsonc. bunny.jsonc names script 4242 now; it was left as it is.',
        ]);

        // The text no longer takes the id by the time of the write, and names none: said as a file that changed during the creation, which is this command's word for its run.
        const changed = world({
          configs: { [CONFIG]: { text: NO_ID } },
          whenCreating: (configs) =>
            void configs.set(CONFIG, { text: NO_PLACE }),
        });
        yield* ending({}, changed);
        expect(configText(changed)).toBe(NO_PLACE);
        expect(warnings(changed)).toEqual([
          `The id of script "my-script" (9001) was not written to bunny.jsonc (the file changed during the creation). Set scripts.id to 9001 there by hand, and "pullZones": [{ "id": ${MADE_ZONE} }].`,
        ]);

        // The text takes the id by then and no longer the zone: the id is written, and the zone's warning has the same words.
        const zoneChanged = world({
          configs: { [CONFIG]: { text: NO_ID } },
          whenCreating: (configs) =>
            void configs.set(CONFIG, { text: NO_PLACE_FOR_ZONE }),
        });
        yield* ending({}, zoneChanged);
        expect(recordedIn(zoneChanged)).toEqual({
          id: MADE,
          pullZones: undefined,
        });
        expect(warnings(zoneChanged)).toEqual([
          `Pull zone ${MADE_ZONE} ("my-script-zone") was not written to bunny.jsonc (the file changed during the creation). List it in scripts.pullZones there as { "id": ${MADE_ZONE} }.`,
        ]);

        // One write is taken and the next refused: the id is in the file, the zone is not.
        const second = world({
          configs: {
            [CONFIG]: {
              text: NO_ID,
              unwritableAfter: { writes: 1, code: "ENOSPC" },
            },
          },
        });
        yield* ending({}, second);
        expect(second.order).toEqual([
          "readHere",
          "rewrite",
          "rewrite",
          "link script.json",
        ]);
        expect(recordedIn(second)).toEqual({ id: MADE, pullZones: undefined });
        expect(successes(second).slice(0, 2)).toEqual([CREATED, WROTE_ID]);
        expect(warnings(second)).toEqual([
          `Pull zone ${MADE_ZONE} ("my-script-zone") was not written to bunny.jsonc (ENOSPC). List it in scripts.pullZones there as { "id": ${MADE_ZONE} }.`,
        ]);
      }),
  );

  effectTest.clocked(
    "a section that lists pull zones already: the id is written, the new script's zone is not added, and a line says so",
    () =>
      Effect.gen(function* () {
        const listing = section(
          '{\n    "main": "dist/index.js",\n    "pullZones": [{ "id": 77 }]\n  }',
        );
        const w = world({ configs: { [CONFIG]: { text: listing } } });
        yield* ending({}, w);
        expect(recordedIn(w)).toEqual({ id: MADE, pullZones: [{ id: 77 }] });
        expect(warnings(w)).toEqual([
          `Pull zone ${MADE_ZONE} ("my-script-zone"), linked to the new script, was not added to scripts.pullZones in bunny.jsonc, which already has entries.`,
        ]);

        // The same section in a file that cannot take the id: one warning, the id's, with no zone to add by hand. Nothing says the zone "was not added" to a section the script is not in.
        const readOnly = world({
          configs: { [CONFIG]: { text: listing, unwritable: "EACCES" } },
        });
        yield* ending({}, readOnly);
        expect(configText(readOnly)).toBe(listing);
        expect(warnings(readOnly)).toEqual([
          'The id of script "my-script" (9001) was not written to bunny.jsonc (EACCES). Set scripts.id to 9001 there by hand.',
        ]);
      }),
  );

  effectTest.clocked(
    "a directory that is not linked to the new script leaves the file as it is: --no-link, and a no to replacing a link; a yes writes it",
    () =>
      Effect.gen(function* () {
        const unlinked = world({ configs: { [CONFIG]: { text: NO_ID } } });
        yield* ending({ link: false }, unlinked);
        expect(configText(unlinked)).toBe(NO_ID);
        expect(unlinked.order).toEqual([]);
        expect(texts(unlinked)).not.toContain(WROTE_ID);

        const elsewhere = `${JSON.stringify({ id: SEEDED.gamma, name: "gamma-bare", scriptType: 1 })}\n`;
        const declined = world({
          configs: { [CONFIG]: { text: NO_ID } },
          link: elsewhere,
          terminal: "both",
          answers: [false, "", false],
        });
        yield* ending({}, declined);
        expect(declined.created).toHaveLength(1);
        expect(configText(declined)).toBe(NO_ID);
        expect(declined.order).toEqual(["readHere"]);
        expect(linkFile(declined)).toBe(elsewhere);
        expect(texts(declined)).not.toContain(WROTE_ID);

        const accepted = world({
          configs: { [CONFIG]: { text: NO_ID } },
          link: elsewhere,
          terminal: "both",
          answers: [true, "", false],
        });
        yield* ending({}, accepted);
        expect(recordedIn(accepted)?.id).toBe(MADE);
        expect(accepted.order).toEqual([
          "readHere",
          "rewrite",
          "rewrite",
          "link script.json",
        ]);
      }),
  );

  effectTest.clocked(
    "an interrupt between the creation and the write, at the question on replacing a link, leaves the file and the link as they were",
    () =>
      Effect.gen(function* () {
        const elsewhere = `${JSON.stringify({ id: SEEDED.gamma, name: "gamma-bare", scriptType: 1 })}\n`;
        const w = world({
          configs: { [CONFIG]: { text: NO_ID } },
          link: elsewhere,
          terminal: "both",
          questionHangs: true,
        });
        const fiber = yield* Effect.fork(
          Effect.provide(
            Effect.exit(runCreate(args(), "dir-named-script")),
            w.layer,
          ),
        );
        yield* TestClock.adjust("1 minute");
        expect(Option.isNone(yield* Fiber.poll(fiber))).toBe(true);
        expect(w.created).toHaveLength(1);
        const exit = yield* Fiber.interrupt(fiber);
        expect(Exit.isInterrupted(exit)).toBe(true);
        expect(configText(w)).toBe(NO_ID);
        expect(linkFile(w)).toBe(elsewhere);
        expect(w.order).toEqual(["readHere"]);
      }),
  );

  effectTest.clocked(
    "a link file that cannot be written beside a section: the same sentence, and a hint that never names `scripts link --id`. After the id was written it says the file names the script, and the file holds the id; after an id that was not written, where to set it; beside a section that has an id, that the file names another script and was left as it is",
    () =>
      Effect.gen(function* () {
        const written = world({
          configs: { [CONFIG]: { text: NO_ID } },
          stateIsFile: true,
        });
        const failure = failureOf(yield* ending({ output: "json" }, written));
        expect(failure).toMatchObject({
          _tag: "ScriptCreatedNotLinked",
          id: MADE,
          path: LINK,
          code: "ENOTDIR",
          beside: { config: "bunny.jsonc", section: "id-written" },
        });
        expect(recordedIn(written)).toEqual({
          id: MADE,
          pullZones: [{ id: MADE_ZONE, name: "my-script-zone" }],
        });
        expect(written.captured.stdout()).toEqual([]);
        expect(written.captured.stderr()).toEqual([
          `success: ${WROTE_ID}`,
          `success: ${WROTE_ZONE}`,
        ]);
        expect(createErrors.ScriptCreatedNotLinked(notLinked(failure))).toEqual(
          {
            message: `Created script "my-script" (9001), but did not link this directory: could not write ${LINK} (ENOTDIR).`,
            hint: "The script exists: do not create it again. bunny.jsonc names it (scripts.id).",
          },
        );

        const unwritten = world({
          configs: { [CONFIG]: { text: NO_ID, unwritable: "EACCES" } },
          stateIsFile: true,
        });
        const second = failureOf(yield* ending({}, unwritten));
        expect(second).toMatchObject({
          _tag: "ScriptCreatedNotLinked",
          beside: { config: "bunny.jsonc", section: "id-not-written" },
        });
        expect(configText(unwritten)).toBe(NO_ID);
        expect(
          createErrors.ScriptCreatedNotLinked(notLinked(second)).hint,
        ).toBe(
          "The script exists: do not create it again. Set scripts.id to 9001 in bunny.jsonc.",
        );

        // A section that names a script already: nothing is written to it, and the hint says whose it is not.
        const named = section('{\n    "id": 4242\n  }');
        const another = world({
          configs: { [CONFIG]: { text: named } },
          stateIsFile: true,
        });
        const fourth = failureOf(yield* ending({}, another));
        expect(fourth).toMatchObject({
          _tag: "ScriptCreatedNotLinked",
          beside: { config: "bunny.jsonc", section: "names-another" },
        });
        expect(configText(another)).toBe(named);
        expect(another.captured.stderr()).toEqual([]);
        expect(createErrors.ScriptCreatedNotLinked(notLinked(fourth))).toEqual({
          message: `Created script "my-script" (9001), but did not link this directory: could not write ${LINK} (ENOTDIR).`,
          hint: "The script exists: do not create it again. bunny.jsonc names another script (scripts.id), and was left as it is.",
        });

        // A section that came to name a script after it was read: the id is not written, and the hint does not say to set it.
        const taken = world({
          configs: { [CONFIG]: { text: NO_ID } },
          whenCreating: (configs) => void configs.set(CONFIG, { text: named }),
          stateIsFile: true,
        });
        const fifth = failureOf(yield* ending({}, taken));
        expect(fifth).toMatchObject({
          _tag: "ScriptCreatedNotLinked",
          beside: { config: "bunny.jsonc", section: "names-another" },
        });
        expect(configText(taken)).toBe(named);
        expect(createErrors.ScriptCreatedNotLinked(notLinked(fifth)).hint).toBe(
          "The script exists: do not create it again. bunny.jsonc names another script (scripts.id), and was left as it is.",
        );

        // The same failure with no section to write to keeps the hint it had.
        const plain = world({ stateIsFile: true });
        const third = failureOf(yield* ending({}, plain));
        expect(createErrors.ScriptCreatedNotLinked(notLinked(third)).hint).toBe(
          "The script exists: do not create it again. Run `bunny scripts link --id 9001` once the directory can be linked.",
        );
      }),
  );
});

describe("scripts create: a bunny.jsonc it has nothing to write to", () => {
  effectTest.clocked(
    "a section with an id, no section, a file that does not decode, one that cannot be read, and none: nothing is written, nothing new is said, and the command does not fail",
    () =>
      Effect.gen(function* () {
        const bare = world();
        yield* ending({}, bare);
        const cases: ReadonlyArray<MemoryConfigFile> = [
          { text: section('{\n    "id": 4242\n  }') },
          { text: '{\n  "version": "2026-05-11"\n}\n' },
          { text: '{\n  "scripts": \n' },
          { unreadable: "EISDIR" },
        ];
        for (const file of cases) {
          const w = world({ configs: { [CONFIG]: file } });
          const exit = yield* ending({}, w);
          expect<unknown>(resultOf(exit)).toEqual({
            document: document(),
            exitCode: 0,
          });
          expect(w.configs.get(CONFIG)).toEqual(file);
          expect(w.order).toEqual(["readHere", "link script.json"]);
          expect(w.captured.lines()).toEqual(bare.captured.lines());
        }
      }),
  );

  effectTest.clocked(
    "a bunny.jsonc in a directory above is never read, readable or not: only the working directory's name is looked at",
    () =>
      Effect.gen(function* () {
        const bare = world();
        yield* ending({}, bare);
        // The world's `read`, the search upward, is a defect: these runs end without one.
        const above = world({ configs: { [ABOVE]: { text: NO_ID } } });
        yield* ending({}, above);
        expect(configText(above, ABOVE)).toBe(NO_ID);
        expect(above.order).toEqual(["readHere", "link script.json"]);
        expect(above.captured.lines()).toEqual(bare.captured.lines());

        const unreadable = world({
          configs: { [ABOVE]: { unreadable: "EACCES" } },
        });
        const exit = yield* ending({}, unreadable);
        expect(resultOf(exit)?.exitCode).toBe(0);
        expect(unreadable.captured.lines()).toEqual(bare.captured.lines());
      }),
  );
});

test("the seeded account already holds a script, so a creation is a second one and not the first", () => {
  expect(seededAccount().scripts.map((script) => script.id)).toContain(
    SEEDED.alpha,
  );
});
