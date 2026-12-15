import { describe, expect, test } from "bun:test";
import { Progress, ProjectDirectory } from "@bunny.net/effect-kit";
import { ApiRejected, ApiUnreachable } from "@bunny.net/effect-kit/api";
import {
  effectTest,
  MemoryFiles,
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
import { TlsProbe } from "@/core/effect/tls-probe.ts";
import {
  BunnyDns,
  BunnyDnsFailed,
  BunnyDnsUnavailable,
  DnsZoneLinkFailed,
  type FoundDnsZone,
} from "@/core/hostnames/bunny-dns.ts";
import { type CreateArgs, createErrors, runCreate } from "./create.ts";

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
  const scripts: ScriptRepositoryService = {
    ...repository,
    create: (script) =>
      Effect.suspend(() => {
        created.push(script);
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
  const layer = Layer.mergeAll(
    Layer.succeed(ScriptRepository, scripts),
    Layer.succeed(PullZoneHostnames, zones.hostnames),
    Layer.succeed(ProjectDirectory, memoryProjectDirectory(files)),
    Layer.succeed(Progress, progress.progress),
    Layer.succeed(Output, captured.output),
    Layer.succeed(Prompt, scripted.prompt),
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
        expect(createErrors.ScriptCreatedNotLinked(failure as never)).toEqual({
          message: `Created script "my-script" (9001), but did not link this directory: refusing to write ${LINK}, which leads outside the project.`,
          hint: "The script exists: do not create it again. Run `bunny scripts link --id 9001` once the directory can be linked.",
        });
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
          createErrors.ScriptCreatedNotLinked(unwritten as never).message,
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
        const exit = yield* ending({ domain: false as never }, w);
        expect(resultOf(exit)?.exitCode).toBe(0);
        expect(w.created).toHaveLength(1);
        expect(w.zones.calls).toEqual([]);
        // And it is no clash with --no-pull-zone.
        const bare = world();
        expect(
          Exit.isSuccess(
            yield* ending({ domain: false as never, "pull-zone": false }, bare),
          ),
        ).toBe(true);
      }),
  );

  effectTest.clocked(
    "the negated spellings of the text flags: --no-pull-zone-name is no name for the zone, and --no-name gives no name, so the name is required",
    () =>
      Effect.gen(function* () {
        const unnamedZone = world();
        yield* ending(
          { "pull-zone-name": false as never, output: "json" },
          unnamedZone,
        );
        expect(unnamedZone.created).toMatchObject([
          { pullZone: Option.some({ name: Option.none() }) },
        ]);
        const unnamed = world({ terminal: "both" });
        expect(
          failureOf(yield* ending({ name: false as never }, unnamed))?._tag,
        ).toBe("ScriptNameRequired");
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
          const failure = failureOf(yield* ending(given as never, w));
          expect(failure).toMatchObject({ _tag: "FlagGivenTwice", flag });
          expect(w.created).toEqual([]);
        }
        expect(
          createErrors.FlagGivenTwice({
            _tag: "FlagGivenTwice",
            flag: "domain",
          } as never),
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

test("the seeded account already holds a script, so a creation is a second one and not the first", () => {
  expect(seededAccount().scripts.map((script) => script.id)).toContain(
    SEEDED.alpha,
  );
});
