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
  type MemoryDirectoryRefusals,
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
  Deferred,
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
import {
  type CreateArgs,
  CreateConfigWithoutLink,
  CreateRefused,
  createErrors,
  runCreate,
} from "./create.ts";
import {
  BunnyDns,
  BunnyDnsFailed,
  BunnyDnsUnavailable,
  DnsZoneLinkFailed,
  type FoundDnsZone,
} from "./domains/bunny-dns.ts";
import { FlagGivenTwice, flagGivenTwiceError } from "./text-flag.ts";

/**
 * `scripts create` as a whole, on in-memory ports sharing one store (a
 * script created with a pull zone has a zone the hostnames port reads) and
 * scripted services. The snapshots hold the same command from outside,
 * where no wait can run and both ends of the terminal are one switch.
 */

// The working directory's name is the one a script is named by when nothing else names it.
const ROOT = "/work/dir-named-script";
const LINK = `${ROOT}/.bunny/script.json`;
/** The link file of the directory above the working directory. */
const LINK_ABOVE = "/work/.bunny/script.json";
const CONFIG = `${ROOT}/bunny.jsonc`;
const ABOVE = "/work/bunny.jsonc";
const DOMAIN = "shop.example.net";

/** The ids the in-memory creation gives on the seeded account: the script, its zone. */
const MADE = 9001;
const MADE_ZONE = 9002;
/** A name the API answers that holds a character which turns the rest of a line round, and that name as it is printed. */
const ANSWERED_HIDDEN = "My‮Script";
const ANSWERED_PRINTED = '"My\\u{202e}Script"';
/** A name that is typed with a character nobody sees, and that name as it is printed. */
const TYPED_HIDDEN = "my​script";
const TYPED_PRINTED = '"my\\u{200b}script"';
const OWN = "https://my-script-zone.bunny-run.test";
const TARGET = "my-script-zone.b-cdn.test";

interface Options {
  /** Who is there: both ends, stdout alone (questions cannot be answered), or nobody. */
  readonly terminal?: "both" | "stdout" | "none";
  readonly answers?: ReadonlyArray<ScriptedAnswer>;
  /** The link file the directory starts with. */
  readonly link?: string;
  /** The link file the directory above starts with. */
  readonly linkAbove?: string;
  /** `.bunny` is a symbolic link, which leads out of the project. */
  readonly stateIsLink?: boolean;
  /** A file stands where the project's state directory should be. */
  readonly stateIsFile?: boolean;
  /** A directory stands where the link file should be. */
  readonly linkIsDirectory?: boolean;
  /** The link file is a symbolic link to a file that names a script. */
  readonly linkIsLink?: boolean;
  /** The system's refusals of a read or a removal of the link file. */
  readonly refusals?: MemoryDirectoryRefusals;
  readonly faults?: ReadonlyArray<MemoryFault>;
  readonly dns?: (looksBefore: number) => boolean;
  /** What the creation gives in place of the repository's own answer. */
  readonly creation?:
    | "unread"
    | "unreachable"
    | "refused"
    | "without a zone"
    | "of another kind"
    | "under another name"
    | "under a name to escape"
    | "with an empty address"
    | "with two zones";
  /** What the creation waits for, once asked for, before it answers. */
  readonly creationWaits?: Effect.Effect<void>;
  readonly loggedIn?: boolean;
  /** The directory the command runs in, on a disk: its `bunny.jsonc` is read and written by the live `ProjectConfig`, for what only a file system has, such as a `bunny.jsonc` that is a symbolic link. The link file stays in memory. */
  readonly configOnDisk?: string;
  /** The `bunny.jsonc` files there are, by absolute path. */
  readonly configs?: Record<string, MemoryConfigFile>;
  /** The system's code for refusing to make a file in the working directory, asked on every call. */
  readonly uncreatable?: () => string | undefined;
  /** The working directory, when not the project's: its name is the script's when nothing else names it. */
  readonly cwd?: string;
  /** The file the run was given (`--config`), absolute. */
  readonly config?: string;
  /** Run when the creation is asked for: after `create` judged the directory and prepared its write, before it makes it. */
  readonly whenCreating?: (configs: Map<string, MemoryConfigFile>) => void;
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
  /** What was read of a `bunny.jsonc` and what was written or removed, in order. */
  const order: string[] = [];
  /** Every look for a link file and every read of one, in order. */
  const linkLooks: string[] = [];
  const answered: ScriptRepositoryService["create"] = (script) => {
    switch (options.creation) {
      case "unread":
        return Effect.fail(new ScriptCreationUnread({ name: script.name }));
      case "unreachable":
        return Effect.fail(
          new ApiUnreachable({ operation: "edgeScriptPublicAddScript" }),
        );
      case "refused":
        return Effect.fail(
          new ApiRejected({
            operation: "edgeScriptPublicAddScript",
            status: 400,
            message: "The script name is invalid.",
          }),
        );
      case "with two zones":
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
      case "with an empty address":
        return Effect.map(repository.create(script), (made) => ({
          ...made,
          pullZones: made.pullZones.map((zone) => ({ ...zone, hostname: "" })),
        }));
      case "of another kind":
        return Effect.map(repository.create(script), (made) => ({
          ...made,
          kind: "middleware" as const,
        }));
      // The API's own spelling of the name, which is not the one asked for.
      case "under another name":
        return Effect.map(repository.create(script), (made) => ({
          ...made,
          name: "My-Script",
        }));
      // A name of the API's that changes how a line reads when it is printed as it is.
      case "under a name to escape":
        return Effect.map(repository.create(script), (made) => ({
          ...made,
          name: ANSWERED_HIDDEN,
        }));
      case "without a zone":
        return Effect.map(repository.create(script), (made) => ({
          ...made,
          pullZones: [],
        }));
      case undefined:
        return repository.create(script);
    }
  };
  const scripts: ScriptRepositoryService = {
    ...repository,
    create: (script) =>
      Effect.suspend(() => {
        created.push(script);
        options.whenCreating?.(configs);
        return Effect.zipRight(
          options.creationWaits ?? Effect.void,
          answered(script),
        );
      }),
  };
  const files = new MemoryFiles(ROOT);
  if (options.link !== undefined) files.write(LINK, options.link);
  if (options.linkAbove !== undefined) {
    files.write(LINK_ABOVE, options.linkAbove);
  }
  if (options.stateIsLink) files.link(`${ROOT}/.bunny`, "/elsewhere");
  if (options.stateIsFile) files.write(`${ROOT}/.bunny`, "a file");
  if (options.linkIsDirectory) files.write(`${LINK}/inside`, "");
  if (options.linkIsLink) {
    files.write(`${ROOT}/kept.json`, '{"id":1003}');
    files.link(LINK, `${ROOT}/kept.json`);
  }
  const captured = capturedOutput();
  const progress = recordingProgress();
  const scripted = scriptedPrompt(options.answers ?? []);
  const terminal = options.terminal ?? "none";
  const opened: string[] = [];
  const dnsCalls: string[] = [];
  const looks: number[] = [];
  const refusals: MemoryDirectoryRefusals = { ...options.refusals };
  const directory = memoryProjectDirectory(files, refusals);
  const onDisk = options.configOnDisk;
  /** Set by a test that makes the working directory writable after the world is made: the system's refusal to make a file there is then over. */
  const writable = { directory: false };
  const { uncreatable } = options;
  const config =
    onDisk === undefined
      ? memoryProjectConfig(configs, {
          cwd: options.cwd ?? ROOT,
          ...(options.config === undefined ? {} : { config: options.config }),
          ...(uncreatable === undefined
            ? {}
            : {
                uncreatable: () =>
                  writable.directory ? undefined : uncreatable(),
              }),
        })
      : liveProjectConfig({ cwd: () => onDisk });
  const layer = Layer.mergeAll(
    Layer.succeed(ScriptRepository, scripts),
    Layer.succeed(PullZoneHostnames, zones.hostnames),
    Layer.succeed(ProjectDirectory, {
      ...directory,
      locate: (manifest) =>
        Effect.suspend(() => {
          linkLooks.push(`locate ${manifest}`);
          return directory.locate(manifest);
        }),
      read: (root, name) =>
        Effect.suspend(() => {
          linkLooks.push(`read ${name}`);
          return directory.read(root, name);
        }),
      readPlain: (root, name) =>
        Effect.suspend(() => {
          linkLooks.push(`readPlain ${name}`);
          return directory.readPlain(root, name);
        }),
      // `create` writes no link file: a write is in the order only to be seen there.
      write: (root, name, content) =>
        Effect.suspend(() => {
          order.push(`link write ${name}`);
          return directory.write(root, name, content);
        }),
      remove: (root, name) =>
        Effect.suspend(() => {
          order.push(`remove ${name}`);
          return directory.remove(root, name);
        }),
    }),
    Layer.succeed(ProjectConfig, {
      ...config,
      // The search upward: `create` makes it only where the working directory has no file, to say that the one above is no longer used.
      read: () =>
        Effect.suspend(() => {
          order.push("read");
          return config.read();
        }),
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
      // The run's file is made with `createHere`, asked first with `creatableHere`; `createIn` is `init`'s alone, and is noted so that a call of it shows.
      creatableHere: () =>
        Effect.suspend(() => {
          order.push("creatableHere");
          return config.creatableHere();
        }),
      createHere: (text) =>
        Effect.suspend(() => {
          order.push("createHere");
          return config.createHere(text);
        }),
      createIn: (where, text) =>
        Effect.suspend(() => {
          order.push("createIn");
          return config.createIn(where, text);
        }),
    }),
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
    refusals,
    writable,
    configs,
    order,
    linkLooks,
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
      Effect.provide(Effect.exit(runCreate(args(given))), w.layer),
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

const SCHEMA = "./node_modules/@bunny.net/config/generated/schema.json";
/** The whole text of a `bunny.jsonc` that `create` makes, for a section. */
const newFile = (scripts: Record<string, unknown>): string =>
  `${JSON.stringify({ $schema: SCHEMA, version: "2026-05-11", scripts }, null, 2)}\n`;
/** The section of the script the tests create with their default flags. */
const MADE_SECTION = {
  id: MADE,
  name: "my-script",
  type: "standalone" as const,
  pullZones: [{ id: MADE_ZONE, name: "my-script-zone" }],
};
const section = (body: string): string =>
  `{\n  "version": "2026-05-11",\n  "scripts": ${body}\n}\n`;
/** A section that names no script; its name and type are not what the tests ask for with their flags. */
const NO_ID = section(
  '{\n    "name": "site",\n    "type": "middleware",\n    "main": "dist/index.js"\n  }',
);
/** A section that names no script and gives neither a name nor a type. */
const BARE = section('{\n    "main": "dist/index.js"\n  }');
/** A section that names a script. */
const NAMED = section('{\n    "id": 4242\n  }');
/** A file with a known version and no section. */
const NO_SECTION = '{\n  "version": "2026-05-11"\n}\n';
/** A section that takes `scripts.id` and not `pullZones`: a comment follows its last key. */
const NO_PLACE_FOR_ZONE = section(
  '{\n    "main": "dist/index.js" // the built file\n  }',
);
/** A section the id cannot be put in: a comment opens on its line and closes below. */
const NO_PLACE = `{\n  "version": "2026-05-11",\n  "scripts": { /* opens\n  closes */\n    "main": "dist/index.js"\n  }\n}\n`;
/** A link file that names another script, with a name the refusal must not print. */
const ELSEWHERE =
  '{\n  "id": 1003,\n  "name": "gamma-bare",\n  "scriptType": 1\n}\n';
/** The link file `init` leaves: a kind, and no script. */
const TYPE_ONLY = '{\n  "scriptType": 2\n}\n';
const COMMIT = "Commit it: without it, deploy --force creates another script.";
const WROTE_FILE =
  "Wrote bunny.jsonc (script 9001). Commit it: it is what names the script for deploy.";
const WROTE_SECTION = `Wrote the scripts section of bunny.jsonc (script 9001). ${COMMIT}`;
const CREATED = 'Created script "my-script" (9001).';
const ELSEWHERE_HINT =
  "Pass --no-link to create a script without recording it here, or run create in another directory.";
const configText = (w: World, path = CONFIG) => w.configs.get(path)?.text;
/** What the file's section says of the script. */
const recordedIn = (w: World) => {
  const decoded = decodeScriptsConfig(configText(w) ?? "");
  return decoded.kind === "config"
    ? {
        id: decoded.value.id,
        name: decoded.value.name,
        type: decoded.value.type,
        pullZones: decoded.value.pullZones,
      }
    : undefined;
};
const on = (w: World, channel: string) =>
  w.captured
    .lines()
    .filter((line) => line.channel === channel)
    .map((line) => line.text);
const warnings = (w: World) => on(w, "warn");
const successes = (w: World) => on(w, "success");
/** What a run wrote or removed, of everything it did to the project's files. */
const changes = (w: World) =>
  w.order.filter(
    (step) => !["read", "readHere", "creatableHere"].includes(step),
  );
/** The project's files a refusal must leave as they were: every `bunny.jsonc`, and the two link files. */
const projectState = (w: World) => ({
  configs: new Map(w.configs),
  link: linkFile(w),
  linkAbove: w.files.read(LINK_ABOVE)?.content,
});
/** A run's failure as the refusal of the directory, for its entry of the error table: any other ending fails the test here, by name. */
const refusedBy = <E extends { readonly _tag: string }>(
  failure: E | undefined,
) => {
  if (!hasTag(failure, "CreateRefused")) {
    throw new Error(
      `expected CreateRefused, got ${failure?._tag ?? "no failure"}`,
    );
  }
  return failure;
};
/** A run's failure as the script that was created and not recorded, likewise. */
const notRecorded = <E extends { readonly _tag: string }>(
  failure: E | undefined,
) => {
  if (!hasTag(failure, "NewScriptNotRecorded")) {
    throw new Error(
      `expected NewScriptNotRecorded, got ${failure?._tag ?? "no failure"}`,
    );
  }
  return failure;
};

describe("scripts create: what is asked for", () => {
  effectTest.clocked(
    "one creation with the name, the kind and a pull zone; the document names the kind as a word and so does the bunny.jsonc that is made; no link file is written",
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
        expect(configText(w)).toBe(newFile(MADE_SECTION));
        expect(linkFile(w)).toBeUndefined();
        expect(w.captured.lines()).toEqual([
          { channel: "success", text: WROTE_FILE },
        ]);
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

  effectTest.clocked(
    "a directory with no name, and no name given: the name is required, recording or not, before the login and with nothing created or written; a section that gives a name is the control",
    () =>
      Effect.gen(function* () {
        for (const given of [{}, { link: false }] as const) {
          // The top of the tree has no name.
          const w = world({ loggedIn: false, cwd: "/" });
          const exit = yield* ending({ name: undefined, ...given }, w);
          expect(failureOf(exit)?._tag).toBe("ScriptNameRequired");
          expect(w.created).toEqual([]);
          expect(changes(w)).toEqual([]);
          expect(w.captured.lines()).toEqual([]);
        }
        // The same directory, where the section names the script: it is created under that name.
        const named = world({
          cwd: "/",
          configs: { "/bunny.jsonc": { text: NO_ID } },
        });
        const exit = yield* ending({ name: undefined, output: "json" }, named);
        expect(resultOf(exit)?.exitCode).toBe(0);
        expect(named.created).toMatchObject([{ name: "site" }]);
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
    "with --no-link too, the flag wins over the kind the link file remembers, and without the flag the remembered kind is used",
    () =>
      Effect.gen(function* () {
        const flagged = world({ link: TYPE_ONLY });
        const exit = yield* ending(
          { type: "standalone", link: false, output: "json" },
          flagged,
        );
        expect(flagged.created).toMatchObject([{ kind: "standalone" }]);
        expect(resultOf(exit)?.document).toMatchObject({
          type: "standalone",
          linked: false,
        });
        const fromLink = world({ link: TYPE_ONLY });
        yield* ending(
          { type: undefined, link: false, output: "json" },
          fromLink,
        );
        expect(fromLink.created).toMatchObject([{ kind: "middleware" }]);
      }),
  );

  effectTest.clocked(
    "with someone reading and nothing to go by, it is asked, with the two kinds; the answer is the kind created and written to bunny.jsonc",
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
        expect(recordedIn(w)?.type).toBe("middleware");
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
    "when the API answers with another kind, bunny.jsonc, the table and the document still hold the kind asked",
    () =>
      Effect.gen(function* () {
        const text = world({ creation: "of another kind" });
        yield* ending({}, text);
        expect(recordedIn(text)?.type).toBe("standalone");
        expect(texts(text).join("\n")).toContain("Standalone");
        const json = world({ creation: "of another kind" });
        const exit = yield* ending({ output: "json" }, json);
        expect(resultOf(exit)?.document).toMatchObject({ type: "standalone" });
      }),
  );
});

describe("scripts create: the directory is judged before anything is asked or sent", () => {
  /** A remedy a hint names: what is done to the world, and the flags added. After it the same command creates once, unless `refusedThen` says what it is then refused with: a remedy can lead to another refusal, which has its own row. */
  interface Remedy {
    readonly what: string;
    readonly apply?: (w: World) => void;
    readonly given?: Parameters<typeof args>[0];
    readonly refusedThen?: { readonly message: string; readonly hint: string };
  }
  interface Refusal {
    readonly what: string;
    readonly options: Options;
    readonly message: string;
    readonly hint: string;
    readonly remedies: ReadonlyArray<Remedy>;
  }
  const NO_LINK: Remedy = { what: "--no-link", given: { link: false } };
  const LINK_REMOVED: Remedy = {
    what: "the link file removed",
    apply: (w) => w.files.removeTree(LINK),
  };
  const REMOVE_LINK = "Remove .bunny/script.json.";
  /** The hint for a link that is there and that the process may not read: it may name a script, so it is not to be removed unread. */
  const MAKE_READABLE = "Make .bunny/script.json readable, or remove it.";
  /** The system lets the link be read: what follows is whatever the link says. */
  const madeReadable = (refusedThen?: Remedy["refusedThen"]): Remedy => ({
    what: "the link file made readable",
    apply: (w) => {
      delete w.refusals.read;
    },
    ...(refusedThen === undefined ? {} : { refusedThen }),
  });

  const SET_VERSION = 'Set "version": "2026-05-11" in it, or pass --no-link.';
  const VERSION_SET: Remedy = {
    what: "the version set",
    apply: (w) =>
      void w.configs.set(CONFIG, {
        text: '{\n  "version": "2026-05-11",\n  "sites": {}\n}\n',
      }),
  };

  // One row per refusal, and among them one per reason a link cannot be read (`LinkRefusal`: the system's code, and the four checks of a plain file). The first row is the only one with no section here: there the nearest link is read as any file, so only the system can refuse it. Under `--no-link` an unreadable link fails as it always did, with the family's `ProjectFileUnavailable` and no hint, so `--no-link` is the remedy of no row whose link `--no-link` would read and fail on.
  const REFUSALS: ReadonlyArray<Refusal> = [
    {
      what: "a link file the system will not read, with no section here",
      options: { linkIsDirectory: true },
      message: "Could not read .bunny/script.json (EISDIR).",
      hint: REMOVE_LINK,
      remedies: [LINK_REMOVED],
    },
    {
      what: "a link file the process may not read, beside a section, that names a script: made readable, it is the refusal of a directory linked elsewhere (unavailable, EACCES)",
      options: {
        configs: { [CONFIG]: { text: NO_ID } },
        link: ELSEWHERE,
        refusals: { read: "EACCES" },
      },
      message: "Could not read .bunny/script.json (EACCES).",
      hint: MAKE_READABLE,
      remedies: [
        madeReadable({
          message:
            "This directory is linked to script 1003 (.bunny/script.json).",
          hint: ELSEWHERE_HINT,
        }),
        LINK_REMOVED,
      ],
    },
    {
      what: "a link file the process may not read, beside a section, that names no script: made readable, the script is created (unavailable, EPERM)",
      options: {
        configs: { [CONFIG]: { text: NO_ID } },
        link: TYPE_ONLY,
        refusals: { read: "EPERM" },
      },
      message: "Could not read .bunny/script.json (EPERM).",
      hint: MAKE_READABLE,
      remedies: [madeReadable(), LINK_REMOVED],
    },
    {
      what: "a link file the process may not read, with no section here (unavailable, EACCES)",
      options: { link: TYPE_ONLY, refusals: { read: "EACCES" } },
      message: "Could not read .bunny/script.json (EACCES).",
      hint: MAKE_READABLE,
      remedies: [madeReadable(), LINK_REMOVED],
    },
    {
      what: "a link file the system will not read for another reason, beside a section: to be removed (unavailable, EIO)",
      options: {
        configs: { [CONFIG]: { text: NO_ID } },
        link: ELSEWHERE,
        refusals: { read: "EIO" },
      },
      message: "Could not read .bunny/script.json (EIO).",
      hint: REMOVE_LINK,
      remedies: [LINK_REMOVED],
    },
    {
      what: "a link file beside a section that is a symbolic link (link)",
      options: { configs: { [CONFIG]: { text: NO_ID } }, linkIsLink: true },
      message: ".bunny/script.json cannot be used: it is a symbolic link.",
      hint: REMOVE_LINK,
      remedies: [LINK_REMOVED],
    },
    {
      what: "a `.bunny` beside a section that is a symbolic link (directory-link)",
      options: { configs: { [CONFIG]: { text: NO_ID } }, stateIsLink: true },
      message: ".bunny/script.json cannot be used: .bunny is a symbolic link.",
      hint: "Make .bunny a directory, or pass --no-link.",
      remedies: [
        NO_LINK,
        {
          what: "`.bunny` made a directory",
          apply: (w) => {
            w.files.removeTree(`${ROOT}/.bunny`);
            w.files.write(`${ROOT}/.bunny/dns.json`, "{}");
          },
        },
      ],
    },
    {
      what: "a link file beside a section that is a directory (not-file)",
      options: {
        configs: { [CONFIG]: { text: NO_ID } },
        linkIsDirectory: true,
      },
      message: ".bunny/script.json cannot be used: it is not a file.",
      hint: REMOVE_LINK,
      remedies: [LINK_REMOVED],
    },
    {
      what: "a link file beside a section that is larger than a link is (too-long)",
      options: {
        configs: { [CONFIG]: { text: NO_ID } },
        link: `{"id":1003,"name":"${"n".repeat(65_536)}"}`,
      },
      message: ".bunny/script.json cannot be used: it is larger than 64 KiB.",
      hint: REMOVE_LINK,
      remedies: [LINK_REMOVED],
    },
    {
      what: "a link to another script, with no file here",
      options: { link: ELSEWHERE },
      message: "This directory is linked to script 1003 (.bunny/script.json).",
      hint: ELSEWHERE_HINT,
      remedies: [NO_LINK],
    },
    {
      what: "a link to another script in the directory above, with no file here",
      options: { linkAbove: ELSEWHERE },
      message:
        "This directory is linked to script 1003 (../.bunny/script.json).",
      hint: ELSEWHERE_HINT,
      remedies: [NO_LINK],
    },
    {
      what: "a link to another script beside a section that names none: the link rows come first",
      options: { configs: { [CONFIG]: { text: NO_ID } }, link: ELSEWHERE },
      message: "This directory is linked to script 1003 (.bunny/script.json).",
      hint: ELSEWHERE_HINT,
      remedies: [NO_LINK],
    },
    {
      what: "a link to another script beside a section that does not decode: the link rows come before the section's, and the section is not what is said",
      options: {
        configs: {
          [CONFIG]: {
            text: section('{\n    "main": 7,\n    "colour": 1\n  }'),
          },
        },
        link: ELSEWHERE,
      },
      message: "This directory is linked to script 1003 (.bunny/script.json).",
      hint: ELSEWHERE_HINT,
      remedies: [NO_LINK],
    },
    {
      what: "a link whose id is a number written as text: that script, as for every other command",
      options: { link: '{ "id": "1003", "name": 7, "scriptType": "2" }\n' },
      message: "This directory is linked to script 1003 (.bunny/script.json).",
      hint: ELSEWHERE_HINT,
      remedies: [NO_LINK],
    },
    {
      what: "a section that names a script",
      options: { configs: { [CONFIG]: { text: NAMED } } },
      message: "bunny.jsonc names script 4242 already (scripts.id).",
      hint: ELSEWHERE_HINT,
      remedies: [NO_LINK],
    },
    {
      what: "no section and no version",
      options: { configs: { [CONFIG]: { text: '{\n  "sites": {}\n}\n' } } },
      message:
        "bunny.jsonc has no version this CLI can add a scripts section under (none).",
      hint: SET_VERSION,
      remedies: [NO_LINK, VERSION_SET],
    },
    {
      what: "no section and a version a newer CLI could have written: a date this CLI does not know",
      options: {
        configs: { [CONFIG]: { text: '{\n  "version": "2999-01-01"\n}\n' } },
      },
      message:
        'bunny.jsonc has no version this CLI can add a scripts section under ("2999-01-01").',
      hint: "Update the CLI, or pass --no-link.",
      remedies: [NO_LINK],
    },
    {
      what: "no section and a version that is text and no date, printed escaped: no update will know it",
      options: {
        configs: {
          [CONFIG]: { text: '{\n  "version": "2999-01-01\\u202e"\n}\n' },
        },
      },
      message:
        'bunny.jsonc has no version this CLI can add a scripts section under ("2999-01-01\\u{202e}").',
      hint: SET_VERSION,
      remedies: [NO_LINK, VERSION_SET],
    },
    {
      what: "no section and a version that is a word",
      options: {
        configs: { [CONFIG]: { text: '{\n  "version": "banana"\n}\n' } },
      },
      message:
        'bunny.jsonc has no version this CLI can add a scripts section under ("banana").',
      hint: SET_VERSION,
      remedies: [NO_LINK, VERSION_SET],
    },
    {
      what: "no section and a version that is not text: its value is not printed",
      options: {
        configs: { [CONFIG]: { text: '{\n  "version": { "is": 7 }\n}\n' } },
      },
      message:
        "bunny.jsonc has no version this CLI can add a scripts section under (not text).",
      hint: SET_VERSION,
      remedies: [NO_LINK, VERSION_SET],
    },
    {
      what: "no section and the known version written twice: it is to be set, once",
      options: {
        configs: {
          [CONFIG]: {
            text: '{\n  "version": "2026-05-11",\n  "version": "2026-05-11"\n}\n',
          },
        },
      },
      message:
        'bunny.jsonc has no version this CLI can add a scripts section under ("2026-05-11").',
      hint: SET_VERSION,
      remedies: [NO_LINK, VERSION_SET],
    },
    {
      what: "a file here that cannot be read: a directory of that name is to be removed",
      options: { configs: { [CONFIG]: { unreadable: "EISDIR" } } },
      message: "Could not read bunny.jsonc (EISDIR).",
      hint: "Remove bunny.jsonc, or pass --no-link.",
      remedies: [NO_LINK],
    },
    ...(["EACCES", "EPERM"] as const).map(
      (code): Refusal => ({
        what: `a file here that may not be read (${code}): it is to be made readable`,
        options: { configs: { [CONFIG]: { unreadable: code } } },
        message: `Could not read bunny.jsonc (${code}).`,
        hint: "Make bunny.jsonc readable, or pass --no-link.",
        remedies: [NO_LINK],
      }),
    ),
    {
      what: "a file here that cannot be read for another reason",
      options: { configs: { [CONFIG]: { unreadable: "EIO" } } },
      message: "Could not read bunny.jsonc (EIO).",
      hint: "Fix it, or pass --no-link.",
      remedies: [NO_LINK],
    },
    ...(
      [
        ["empty", ""],
        ["white space only", " \n\t\n"],
      ] as const
    ).map(
      ([what, text]): Refusal => ({
        what: `a file here that is ${what}`,
        options: { configs: { [CONFIG]: { text } } },
        message: "bunny.jsonc holds no configuration.",
        hint: "Remove it, or pass --no-link.",
        remedies: [NO_LINK],
      }),
    ),
    {
      what: "a file here that holds a comment and no value",
      options: { configs: { [CONFIG]: { text: "// nothing yet\n" } } },
      message: "bunny.jsonc holds no configuration.",
      hint: "Remove it, or pass --no-link.",
      remedies: [
        NO_LINK,
        {
          what: "the file removed",
          apply: (w) => void w.configs.delete(CONFIG),
        },
      ],
    },
    {
      what: "a file here that is not JSON",
      options: { configs: { [CONFIG]: { text: '{\n  "scripts": \n' } } },
      message: "bunny.jsonc cannot be used (1 issue).",
      hint: "- line 3, column 1: not valid JSONC\nFix it, or pass --no-link.",
      remedies: [NO_LINK],
    },
    {
      what: "a section that does not decode",
      options: {
        configs: {
          [CONFIG]: {
            text: section('{\n    "main": 7,\n    "colour": 1\n  }'),
          },
        },
      },
      message: "bunny.jsonc is not a valid scripts configuration (2 issues).",
      hint: '- scripts.main: expected a path, as text\n- scripts: unknown key "colour"\nFix it, or pass --no-link.',
      remedies: [NO_LINK],
    },
    {
      what: "a file here the process may not write",
      options: {
        configs: { [CONFIG]: { text: NO_ID, unwritable: "EACCES" } },
      },
      message:
        "bunny.jsonc cannot take the new script (the file is read-only).",
      hint: "Make the file writable, or pass --no-link.",
      remedies: [
        NO_LINK,
        {
          what: "the file made writable",
          apply: (w) => void w.configs.set(CONFIG, { text: NO_ID }),
        },
      ],
    },
    {
      what: "a file here in which a comment is where the keys would go",
      options: { configs: { [CONFIG]: { text: NO_PLACE } } },
      message:
        "bunny.jsonc cannot take the new script (a comment is where it would go).",
      hint: "Move the comment, or pass --no-link.",
      remedies: [
        NO_LINK,
        {
          what: "the comment moved",
          apply: (w) => void w.configs.set(CONFIG, { text: BARE }),
        },
      ],
    },
    ...(["EACCES", "EPERM", "EROFS"] as const).map(
      (code): Refusal => ({
        what: `a directory the process may not write in (${code}): the directory is not printed`,
        options: { uncreatable: () => code },
        message: `bunny.jsonc cannot be created in this directory (${code}).`,
        hint: "Make the directory writable, or pass --no-link.",
        remedies: [
          NO_LINK,
          {
            what: "the directory made writable",
            apply: (w) => {
              w.writable.directory = true;
            },
          },
        ],
      }),
    ),
    {
      what: "a directory in which no file can be made for another reason",
      options: { uncreatable: () => "ENOSPC" },
      message: "bunny.jsonc cannot be created in this directory (ENOSPC).",
      hint: "Pass --no-link.",
      remedies: [NO_LINK],
    },
  ];

  for (const row of REFUSALS) {
    effectTest.clocked(
      `${row.what}: refused at a terminal, logged out and with no --type, before any question; nothing is sent and no file changes. With each remedy of its hint, one creation`,
      () =>
        Effect.gen(function* () {
          const refused = world({
            ...row.options,
            terminal: "both",
            loggedIn: false,
          });
          const before = projectState(refused);
          const failure = failureOf(
            yield* ending({ type: undefined, domain: DOMAIN }, refused),
          );
          expect(createErrors.CreateRefused(refusedBy(failure))).toEqual({
            message: row.message,
            hint: row.hint,
          });
          expect(refused.created).toEqual([]);
          expect(refused.scripted.asked()).toEqual([]);
          expect(refused.captured.lines()).toEqual([]);
          expect(refused.progress.events()).toEqual([]);
          expect(changes(refused)).toEqual([]);
          expect(projectState(refused)).toEqual(before);

          for (const remedy of row.remedies) {
            const w = world(row.options);
            remedy.apply?.(w);
            const applied = projectState(w);
            const exit = yield* ending({ output: "json", ...remedy.given }, w);
            if (remedy.refusedThen !== undefined) {
              expect([
                remedy.what,
                createErrors.CreateRefused(refusedBy(failureOf(exit))),
              ]).toEqual([remedy.what, remedy.refusedThen]);
              expect(w.created).toEqual([]);
              expect(projectState(w)).toEqual(applied);
              continue;
            }
            expect([remedy.what, resultOf(exit)?.exitCode]).toEqual([
              remedy.what,
              0,
            ]);
            expect(w.created).toHaveLength(1);
            // Without recording, the file that was refused is byte for byte as it was, and so is every other.
            if (remedy.given?.link === false) {
              expect(projectState(w)).toEqual(applied);
              expect(changes(w)).toEqual([]);
            }
          }
        }),
    );
  }

  effectTest.clocked(
    "a file here that cannot say whether it has a section, beside a link that names a script: the file's own refusal, and no link is looked for or read; the control beside a section reads the link and refuses on it",
    () =>
      Effect.gen(function* () {
        for (const [file, message] of [
          [{ unreadable: "EISDIR" }, "Could not read bunny.jsonc (EISDIR)."],
          [{ text: "// nothing yet\n" }, "bunny.jsonc holds no configuration."],
          [{ text: "[]\n" }, "bunny.jsonc cannot be used (1 issue)."],
        ] as const) {
          const w = world({
            configs: { [CONFIG]: file },
            link: ELSEWHERE,
            linkAbove: ELSEWHERE,
          });
          const failure = failureOf(yield* ending({}, w));
          expect(createErrors.CreateRefused(refusedBy(failure)).message).toBe(
            message,
          );
          expect(w.linkLooks).toEqual([]);
          expect(w.created).toEqual([]);
        }
        const control = world({
          configs: { [CONFIG]: { text: NO_ID } },
          link: ELSEWHERE,
        });
        const failure = failureOf(yield* ending({}, control));
        expect(refusedBy(failure).reason.kind).toBe("linked-elsewhere");
        expect(control.linkLooks).toEqual(["readPlain script.json"]);
      }),
  );

  effectTest.clocked(
    "the control: in a directory that is not refused, the same command at a terminal asks for the kind, and logged out it fails on the login",
    () =>
      Effect.gen(function* () {
        const asked = world({ terminal: "both", answers: [CANCEL] });
        expect(failureOf(yield* ending({ type: undefined }, asked))?._tag).toBe(
          "ScriptTypeRequired",
        );
        expect(asked.scripted.asked().map((q) => q.operation)).toEqual([
          "select",
        ]);
        const loggedOut = world({ terminal: "both", loggedIn: false });
        expect(failureOf(yield* ending({}, loggedOut))?._tag).toBe(
          "NotLoggedIn",
        );
      }),
  );

  effectTest.clocked(
    "the order, in a directory that is refused: a missing name and --domain with --no-pull-zone are said first, as flags; the refusal comes before a missing type, under JSON too",
    () =>
      Effect.gen(function* () {
        const refusing = { configs: { [CONFIG]: { text: NAMED } } };
        const unnamed = world(refusing);
        expect(failureOf(yield* ending({ name: false }, unnamed))?._tag).toBe(
          "ScriptNameRequired",
        );
        const clash = world(refusing);
        expect(
          failureOf(
            yield* ending({ domain: DOMAIN, "pull-zone": false }, clash),
          )?._tag,
        ).toBe("DomainNeedsPullZone");
        const twice = world(refusing);
        expect(
          failureOf(
            yield* ending({ type: ["standalone", "standalone"] }, twice),
          )?._tag,
        ).toBe("FlagGivenTwice");
        // The flags are refused before the directory is looked at.
        for (const w of [unnamed, clash, twice]) expect(w.order).toEqual([]);

        const untyped = world(refusing);
        expect(
          failureOf(yield* ending({ type: undefined, output: "json" }, untyped))
            ?._tag,
        ).toBe("CreateRefused");
        // The control: the same flags where nothing is refused.
        const control = world();
        expect(
          failureOf(yield* ending({ type: undefined, output: "json" }, control))
            ?._tag,
        ).toBe("ScriptTypeRequired");
      }),
  );

  effectTest.clocked(
    "an explicit --link changes no refusal, and no link is replaced",
    () =>
      Effect.gen(function* () {
        const w = world({ link: ELSEWHERE, terminal: "both" });
        const failure = failureOf(yield* ending({ link: true }, w));
        expect(refusedBy(failure).reason).toMatchObject({
          kind: "linked-elsewhere",
          id: 1003,
        });
        expect(linkFile(w)).toBe(ELSEWHERE);
        expect(w.scripted.asked()).toEqual([]);
      }),
  );

  effectTest.clocked(
    "which link counts: with no file here the nearest link above; beside a section here only the link beside it, so a link above refuses nothing, gives no kind, and is left",
    () =>
      Effect.gen(function* () {
        const above = world({
          configs: { [CONFIG]: { text: BARE } },
          linkAbove: ELSEWHERE,
        });
        const exit = yield* ending({}, above);
        expect(resultOf(exit)?.exitCode).toBe(0);
        expect(recordedIn(above)?.id).toBe(MADE);
        expect(above.files.read(LINK_ABOVE)?.content).toBe(ELSEWHERE);

        // A type-only link above gives the kind where there is no file here, and not beside a section.
        const remembered = world({ linkAbove: TYPE_ONLY });
        yield* ending({ type: undefined, output: "json" }, remembered);
        expect(remembered.created).toMatchObject([{ kind: "middleware" }]);
        const beside = world({
          configs: { [CONFIG]: { text: BARE } },
          linkAbove: TYPE_ONLY,
        });
        expect(
          failureOf(yield* ending({ type: undefined, output: "json" }, beside))
            ?._tag,
        ).toBe("ScriptTypeRequired");
        // A file with no section is not a section: the link above still counts there.
        const noSection = world({
          configs: { [CONFIG]: { text: NO_SECTION } },
          linkAbove: ELSEWHERE,
        });
        expect(failureOf(yield* ending({}, noSection))?._tag).toBe(
          "CreateRefused",
        );
      }),
  );

  effectTest.clocked(
    "the write that is tried holds exactly the keys the run would write: a file that takes the id and not a zone is refused to a run that asks for a zone, and not under --no-pull-zone",
    () =>
      Effect.gen(function* () {
        const options = { configs: { [CONFIG]: { text: NO_PLACE_FOR_ZONE } } };
        const zoned = world(options);
        const failure = failureOf(yield* ending({}, zoned));
        expect(refusedBy(failure).reason).toEqual({
          kind: "cannot-take",
          path: "bunny.jsonc",
          why: { kind: "edit" },
        });
        expect(zoned.created).toEqual([]);
        const bare = world(options);
        const exit = yield* ending({ "pull-zone": false }, bare);
        expect(resultOf(exit)?.exitCode).toBe(0);
        expect(recordedIn(bare)).toEqual({
          id: MADE,
          name: "my-script",
          type: "standalone",
          pullZones: undefined,
        });
      }),
  );

  effectTest.clocked(
    "a write the system refuses with another code than a read-only file's is said with the code",
    () =>
      Effect.gen(function* () {
        const w = world({
          configs: { [CONFIG]: { text: NO_ID, unwritable: "ELOOP" } },
        });
        const failure = failureOf(yield* ending({}, w));
        expect(createErrors.CreateRefused(refusedBy(failure)).message).toBe(
          "bunny.jsonc cannot take the new script (ELOOP).",
        );
      }),
  );

  effectTest.clocked(
    "with --no-link no bunny.jsonc is read or written, whatever is there; the nearest link is still read, for the kind alone, and one that cannot be read fails as it always did",
    () =>
      Effect.gen(function* () {
        const w = world({
          configs: { [CONFIG]: { text: NAMED } },
          link: TYPE_ONLY,
          terminal: "both",
          answers: ["", false],
        });
        const exit = yield* ending({ type: undefined, link: false }, w);
        expect(resultOf(exit)?.document).toMatchObject({
          type: "middleware",
          linked: false,
        });
        expect(w.created).toMatchObject([{ kind: "middleware" }]);
        expect(w.order).toEqual([]);
        expect(configText(w)).toBe(NAMED);
        expect(linkFile(w)).toBe(TYPE_ONLY);
        expect(on(w, "info")).toEqual([]);

        const unreadable = world({ linkIsDirectory: true });
        expect(
          failureOf(yield* ending({ link: false }, unreadable)),
        ).toMatchObject({
          _tag: "ProjectFileUnavailable",
          operation: "read",
          path: LINK,
          code: "EISDIR",
        });
        expect(unreadable.created).toEqual([]);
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
        expect(recordedIn(w)?.id).toBe(MADE);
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
          flagGivenTwiceError(new FlagGivenTwice({ flag: "domain" })),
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

describe("scripts create: the record in bunny.jsonc, by what the directory holds", () => {
  effectTest.clocked(
    "no file: one is made, whole, in one creation of the file; the script is announced, then the file, then the table",
    () =>
      Effect.gen(function* () {
        const w = world();
        const exit = yield* ending({}, w);
        expect<unknown>(resultOf(exit)).toEqual({
          document: document(),
          exitCode: 0,
        });
        expect(configText(w)).toBe(newFile(MADE_SECTION));
        expect(w.order).toEqual([
          "readHere",
          "read",
          "creatableHere",
          "createHere",
        ]);
        expect(w.captured.lines().slice(0, 3)).toEqual([
          { channel: "success", text: CREATED },
          { channel: "success", text: WROTE_FILE },
          { channel: "log", text: "" },
        ]);
        expect(warnings(w)).toEqual([]);
        expect(texts(w).join("\n")).not.toContain("Linked");
        expect(linkFile(w)).toBeUndefined();
      }),
  );

  effectTest.clocked(
    "a file with a known version and no section: the section is added in one rewrite, and every byte that was there is as it was",
    () =>
      Effect.gen(function* () {
        const apps =
          '{\n  // the app this directory deploys\n  "version": "2026-05-11",\n  "app": {\n    "name": "shop",\n    "containers": {}\n  }\n}\n';
        const w = world({ configs: { [CONFIG]: { text: apps } } });
        const exit = yield* ending({}, w);
        expect(resultOf(exit)?.exitCode).toBe(0);
        expect(configText(w)).toBe(
          '{\n  // the app this directory deploys\n  "version": "2026-05-11",\n  "app": {\n    "name": "shop",\n    "containers": {}\n  },\n  "scripts": {\n    "id": 9001,\n    "name": "my-script",\n    "type": "standalone",\n    "pullZones": [{ "id": 9002, "name": "my-script-zone" }]\n  }\n}\n',
        );
        expect(w.order).toEqual(["readHere", "rewrite"]);
        expect(successes(w).slice(0, 2)).toEqual([CREATED, WROTE_SECTION]);
        expect(warnings(w)).toEqual([]);
      }),
  );

  effectTest.clocked(
    "a section with no id and no name or type: the id, the name, the type and the zone go into it in one rewrite",
    () =>
      Effect.gen(function* () {
        const w = world({ configs: { [CONFIG]: { text: BARE } } });
        const exit = yield* ending({}, w);
        expect(resultOf(exit)?.exitCode).toBe(0);
        expect(configText(w)).toBe(
          section(
            '{\n    "id": 9001,\n    "name": "my-script",\n    "type": "standalone",\n    "main": "dist/index.js",\n    "pullZones": [{ "id": 9002, "name": "my-script-zone" }]\n  }',
          ),
        );
        expect(w.order).toEqual(["readHere", "rewrite"]);
        expect(successes(w).slice(0, 2)).toEqual([CREATED, WROTE_SECTION]);
        expect(warnings(w)).toEqual([]);
      }),
  );

  effectTest.clocked(
    "under JSON the same write and the same line, on stderr; nothing but the document's values on stdout, and the document has no key for the file",
    () =>
      Effect.gen(function* () {
        for (const [configs, line] of [
          [{}, WROTE_FILE],
          [{ [CONFIG]: { text: BARE } }, WROTE_SECTION],
        ] as const) {
          const w = world({ configs });
          const exit = yield* ending({ output: "json" }, w);
          expect<unknown>(resultOf(exit)).toEqual({
            document: document(),
            exitCode: 0,
          });
          expect(recordedIn(w)).toEqual(MADE_SECTION);
          expect(w.captured.stdout()).toEqual([]);
          expect(w.captured.stderr()).toEqual([`success: ${line}`]);
        }
      }),
  );

  effectTest.clocked(
    "with --no-pull-zone, and with a creation that answers no zone, no pullZones key is written and nothing is said of a zone",
    () =>
      Effect.gen(function* () {
        const { pullZones: _zones, ...unzoned } = MADE_SECTION;
        for (const [given, options] of [
          [{ "pull-zone": false }, {}],
          [{}, { creation: "without a zone" }],
        ] as const) {
          const made = world(options);
          yield* ending(given, made);
          expect(configText(made)).toBe(newFile(unzoned));
          expect(warnings(made)).toEqual([]);
          const filled = world({
            ...options,
            configs: { [CONFIG]: { text: BARE } },
          });
          yield* ending(given, filled);
          expect(recordedIn(filled)).toEqual({
            ...unzoned,
            pullZones: undefined,
          });
          expect(warnings(filled)).toEqual([]);
        }
      }),
  );

  effectTest.clocked(
    "a section that lists pull zones already: the id is written, the new script's zone is not added, and a line says so; the control lists none",
    () =>
      Effect.gen(function* () {
        const listing = section(
          '{\n    "main": "dist/index.js",\n    "pullZones": [{ "id": 77 }]\n  }',
        );
        const w = world({ configs: { [CONFIG]: { text: listing } } });
        yield* ending({}, w);
        expect(recordedIn(w)).toEqual({
          ...MADE_SECTION,
          pullZones: [{ id: 77 }],
        });
        expect(warnings(w)).toEqual([
          `Pull zone ${MADE_ZONE} ("my-script-zone"), linked to the new script, was not added to scripts.pullZones in bunny.jsonc, which already has entries.`,
        ]);
        // An empty list is no entry: the zone goes into it.
        const empty = world({
          configs: {
            [CONFIG]: { text: section('{\n    "pullZones": []\n  }') },
          },
        });
        yield* ending({}, empty);
        expect(recordedIn(empty)).toEqual(MADE_SECTION);
        expect(warnings(empty)).toEqual([]);
      }),
  );
});

describe("scripts create: the name and the kind, and what the file keeps", () => {
  effectTest.clocked(
    "the section's name and type are used when no flag gives them, and one line says which file gave which: the five rows",
    () =>
      Effect.gen(function* () {
        const rows = [
          // Neither flag: both come from the section.
          [
            { name: undefined, type: undefined },
            { name: "site", kind: "middleware" },
            ["Using bunny.jsonc (scripts.name, scripts.type)"],
          ],
          // The name given: the type alone is the section's.
          [
            { type: undefined },
            { name: "my-script", kind: "middleware" },
            ["Using bunny.jsonc (scripts.type)"],
          ],
          // The type given: the name alone is the section's.
          [
            { name: undefined },
            { name: "site", kind: "standalone" },
            ["Using bunny.jsonc (scripts.name)"],
          ],
          // Both given: nothing is taken from the file, and nothing is said.
          [{}, { name: "my-script", kind: "standalone" }, []],
          // --no-link: the file is not read.
          [
            { name: undefined, link: false },
            { name: "dir-named-script", kind: "standalone" },
            [],
          ],
        ] as const;
        for (const [given, created, said] of rows) {
          const w = world({ configs: { [CONFIG]: { text: NO_ID } } });
          yield* ending({ output: "json", ...given }, w);
          expect(w.created).toMatchObject([created]);
          expect<unknown>(on(w, "info")).toEqual(said);
        }
      }),
  );

  effectTest.clocked(
    "the line is printed before the login is looked at and before the kind is asked, on stderr under JSON too, and never for a directory that is refused",
    () =>
      Effect.gen(function* () {
        const loggedOut = world({
          configs: { [CONFIG]: { text: NO_ID } },
          loggedIn: false,
        });
        const failure = failureOf(
          yield* ending(
            { name: undefined, type: undefined, output: "json" },
            loggedOut,
          ),
        );
        expect(failure?._tag).toBe("NotLoggedIn");
        expect(loggedOut.captured.stdout()).toEqual([]);
        expect(loggedOut.captured.stderr()).toEqual([
          "info: Using bunny.jsonc (scripts.name, scripts.type)",
        ]);

        // A section that gives a name and no type: the line, then the question.
        const named = section('{\n    "name": "site"\n  }');
        const asked = world({
          configs: { [CONFIG]: { text: named } },
          terminal: "both",
          answers: [CANCEL],
        });
        expect(
          failureOf(yield* ending({ name: undefined, type: undefined }, asked))
            ?._tag,
        ).toBe("ScriptTypeRequired");
        expect(asked.captured.lines()).toEqual([
          { channel: "info", text: "Using bunny.jsonc (scripts.name)" },
        ]);
        expect(asked.scripted.asked()).toHaveLength(1);

        const refused = world({
          configs: { [CONFIG]: { text: NO_ID } },
          link: ELSEWHERE,
        });
        yield* ending({ name: undefined, type: undefined }, refused);
        expect(refused.captured.lines()).toEqual([]);
      }),
  );

  effectTest.clocked(
    "the order of the kind: the flag, then the section's type, then the kind the link that counts remembers, then the question; of the name: the flag, then the section's, then the directory's",
    () =>
      Effect.gen(function* () {
        const typed = section('{\n    "type": "standalone"\n  }');
        // The section's type wins over the link beside it, which remembers middleware.
        const section_ = world({
          configs: { [CONFIG]: { text: typed } },
          link: TYPE_ONLY,
        });
        yield* ending({ type: undefined, output: "json" }, section_);
        expect(section_.created).toMatchObject([{ kind: "standalone" }]);
        // The flag wins over both.
        const flagged = world({
          configs: { [CONFIG]: { text: typed } },
          link: TYPE_ONLY,
        });
        yield* ending({ type: "middleware", output: "json" }, flagged);
        expect(flagged.created).toMatchObject([{ kind: "middleware" }]);
        // With no type in the section, the link beside it gives the kind.
        const linked = world({
          configs: { [CONFIG]: { text: BARE } },
          link: TYPE_ONLY,
        });
        yield* ending({ type: undefined, output: "json" }, linked);
        expect(linked.created).toMatchObject([{ kind: "middleware" }]);
        // With nothing, it is asked.
        const asked = world({
          configs: { [CONFIG]: { text: BARE } },
          terminal: "both",
          answers: ["middleware", "", false],
        });
        yield* ending({ type: undefined }, asked);
        expect(asked.created).toMatchObject([{ kind: "middleware" }]);
        expect(recordedIn(asked)?.type).toBe("middleware");

        // The name: with no flag and no name in the section, the directory's.
        const unnamed = world({ configs: { [CONFIG]: { text: BARE } } });
        yield* ending({ name: undefined, output: "json" }, unnamed);
        expect(unnamed.created).toMatchObject([{ name: "dir-named-script" }]);
        expect(recordedIn(unnamed)?.name).toBe("dir-named-script");
      }),
  );

  effectTest.clocked(
    "a key the section has is left as it is; when a flag asked for another value a warning says the file keeps its own, and says nothing when they agree",
    () =>
      Effect.gen(function* () {
        const w = world({ configs: { [CONFIG]: { text: NO_ID } } });
        const exit = yield* ending({}, w);
        expect<unknown>(resultOf(exit)?.document).toEqual(document());
        expect(configText(w)).toBe(
          section(
            '{\n    "id": 9001,\n    "name": "site",\n    "type": "middleware",\n    "main": "dist/index.js",\n    "pullZones": [{ "id": 9002, "name": "my-script-zone" }]\n  }',
          ),
        );
        expect(w.order).toEqual(["readHere", "rewrite"]);
        expect(warnings(w)).toEqual([
          'bunny.jsonc keeps "name": "site"; the script was created as "my-script".',
          'bunny.jsonc keeps "type": "middleware"; the script was created as "standalone".',
        ]);
        // The warnings come after the line on the file and before the table.
        expect(
          w.captured
            .lines()
            .slice(0, 5)
            .map((line) => line.channel),
        ).toEqual(["success", "success", "warn", "warn", "log"]);

        // The control: the flags ask for what the section holds.
        const agreed = world({ configs: { [CONFIG]: { text: NO_ID } } });
        yield* ending({ name: "site", type: "middleware" }, agreed);
        expect(warnings(agreed)).toEqual([]);
        // And one of the two alone.
        const typed = world({ configs: { [CONFIG]: { text: NO_ID } } });
        yield* ending({ name: "site" }, typed);
        expect(warnings(typed)).toEqual([
          'bunny.jsonc keeps "type": "middleware"; the script was created as "standalone".',
        ]);
      }),
  );

  effectTest.clocked(
    "the name written is the one asked for, never the API's answer: a repository that answers another spelling leaves the asked name in the file and gets no line; a name the file keeps is compared with the answer",
    () =>
      Effect.gen(function* () {
        const made = world({ creation: "under another name" });
        const exit = yield* ending({ output: "json" }, made);
        expect<unknown>(resultOf(exit)?.document).toEqual(
          document({ name: "My-Script" }),
        );
        expect(configText(made)).toBe(newFile(MADE_SECTION));
        expect(warnings(made)).toEqual([]);

        // The section's own name is the one asked for, and the API answers another spelling: the file keeps its value, and the warning says what the script is called.
        const kept = world({
          configs: {
            [CONFIG]: { text: section('{\n    "name": "my-script"\n  }') },
          },
          creation: "under another name",
        });
        yield* ending({ name: undefined }, kept);
        expect(recordedIn(kept)?.name).toBe("my-script");
        expect(warnings(kept)).toEqual([
          'bunny.jsonc keeps "name": "my-script"; the script was created as "My-Script".',
        ]);
        // The control: the API answers the name asked for.
        const same = world({
          configs: {
            [CONFIG]: { text: section('{\n    "name": "my-script"\n  }') },
          },
        });
        yield* ending({ name: undefined }, same);
        expect(warnings(same)).toEqual([]);
      }),
  );

  effectTest.clocked(
    "a name the section cannot hold is left out of the file, with a warning that prints it escaped; the control holds its name",
    () =>
      Effect.gen(function* () {
        const w = world();
        const exit = yield* ending({ name: "my​script" }, w);
        expect(resultOf(exit)?.exitCode).toBe(0);
        expect(w.created).toMatchObject([{ name: "my​script" }]);
        expect(recordedIn(w)).toEqual({
          id: MADE,
          name: undefined,
          type: "standalone",
          pullZones: [expect.objectContaining({ id: MADE_ZONE })],
        });
        expect(warnings(w)).toEqual([
          'The script\'s name ("my\\u{200b}script") is not one bunny.jsonc can hold; scripts.name was left out.',
        ]);
        // Every other line that prints the name prints it escaped too: the step shown while the script is created, and the line that says it exists.
        expect(w.progress.events()).toEqual([
          { event: "started", label: `Creating script ${TYPED_PRINTED}...` },
          { event: "ended", label: `Creating script ${TYPED_PRINTED}...` },
        ]);
        expect(successes(w).slice(0, 2)).toEqual([
          `Created script ${TYPED_PRINTED} (9001).`,
          WROTE_FILE,
        ]);
        const control = world();
        yield* ending({}, control);
        expect(recordedIn(control)?.name).toBe("my-script");
        expect(warnings(control)).toEqual([]);
      }),
  );
});

describe("scripts create: the link file beside the written file", () => {
  effectTest.clocked(
    "`init`, then `create`: the type-only link gives the kind, a bunny.jsonc is made with it as a word, and the link is removed",
    () =>
      Effect.gen(function* () {
        const w = world({ link: TYPE_ONLY });
        const exit = yield* ending({ type: undefined, output: "json" }, w);
        expect<unknown>(resultOf(exit)?.document).toEqual(
          document({ type: "middleware" }),
        );
        expect(configText(w)).toBe(
          newFile({ ...MADE_SECTION, type: "middleware" }),
        );
        expect(linkFile(w)).toBeUndefined();
        expect(w.order).toEqual([
          "readHere",
          "read",
          "creatableHere",
          "createHere",
          "remove script.json",
        ]);
        expect(warnings(w)).toEqual([]);
      }),
  );

  effectTest.clocked(
    "`init`, then `create` in text: the line of the new file says the link was removed",
    () =>
      Effect.gen(function* () {
        const w = world({ link: TYPE_ONLY });
        yield* ending({ type: undefined }, w);
        expect(linkFile(w)).toBeUndefined();
        expect(successes(w)).toEqual([
          'Created script "my-script" (9001).',
          "Wrote bunny.jsonc (script 9001) and removed .bunny/script.json. Commit bunny.jsonc: it is what names the script for deploy.",
        ]);
      }),
  );

  effectTest.clocked(
    "`init`, then `create --no-link --output json`: the kind is still read from the link, which stays, and no bunny.jsonc is made",
    () =>
      Effect.gen(function* () {
        const w = world({ link: TYPE_ONLY });
        const exit = yield* ending(
          { type: undefined, link: false, output: "json" },
          w,
        );
        expect<unknown>(resultOf(exit)?.document).toEqual(
          document({ type: "middleware", linked: false }),
        );
        expect(configText(w)).toBeUndefined();
        expect(linkFile(w)).toBe(TYPE_ONLY);
        expect(w.order).toEqual([]);
        expect(w.captured.lines()).toEqual([]);
      }),
  );

  effectTest.clocked(
    "`init`, a `scripts` section added by hand, then `create`: the type-only link beside the section gives the kind, the section is filled, and the link is removed after the write",
    () =>
      Effect.gen(function* () {
        const w = world({
          configs: { [CONFIG]: { text: BARE } },
          link: TYPE_ONLY,
        });
        const exit = yield* ending({ type: undefined, output: "json" }, w);
        expect<unknown>(resultOf(exit)?.document).toEqual(
          document({ type: "middleware" }),
        );
        expect(recordedIn(w)).toEqual({ ...MADE_SECTION, type: "middleware" });
        expect(linkFile(w)).toBeUndefined();
        expect(w.order).toEqual(["readHere", "rewrite", "remove script.json"]);
        expect(w.linkLooks).toEqual(["readPlain script.json"]);
        expect(warnings(w)).toEqual([]);
      }),
  );

  effectTest.clocked(
    "beside a file that is there, by what it holds: a link that names no script is removed beside a section that has a name and a type, and beside a file with no section; where no link was read nothing is removed, and a link above is left",
    () =>
      Effect.gen(function* () {
        for (const text of [NO_ID, NO_SECTION]) {
          const w = world({ configs: { [CONFIG]: { text } }, link: TYPE_ONLY });
          const exit = yield* ending({}, w);
          expect([text, resultOf(exit)?.exitCode]).toEqual([text, 0]);
          expect(recordedIn(w)?.id).toBe(MADE);
          expect([text, linkFile(w)]).toEqual([text, undefined]);
          expect(changes(w)).toEqual(["rewrite", "remove script.json"]);
          // The line of the write says the removal, as the merge's line says its own.
          expect(successes(w)).toEqual([
            CREATED,
            "Wrote the scripts section of bunny.jsonc (script 9001) and removed .bunny/script.json. Commit bunny.jsonc: without it, deploy --force creates another script.",
          ]);

          // The control: the same file with no link beside it.
          const none = world({ configs: { [CONFIG]: { text } } });
          yield* ending({}, none);
          expect(changes(none)).toEqual(["rewrite"]);
          expect(successes(none)).toEqual([CREATED, WROTE_SECTION]);

          // A link in the directory above is not beside the file: beside a section it is not read, and beside a file with no section it is read and left.
          const above = world({
            configs: { [CONFIG]: { text } },
            linkAbove: TYPE_ONLY,
          });
          yield* ending({}, above);
          expect(changes(above)).toEqual(["rewrite"]);
          expect(above.files.read(LINK_ABOVE)?.content).toBe(TYPE_ONLY);
        }
      }),
  );

  effectTest.clocked(
    "beside a section, a removal that fails is the family's warning and changes no exit code",
    () =>
      Effect.gen(function* () {
        const w = world({
          configs: { [CONFIG]: { text: BARE } },
          link: TYPE_ONLY,
          refusals: { remove: "EACCES" },
        });
        const exit = yield* ending({ output: "json" }, w);
        expect(resultOf(exit)?.exitCode).toBe(0);
        expect(linkFile(w)).toBe(TYPE_ONLY);
        expect(w.captured.stderr()).toEqual([
          `success: ${WROTE_SECTION}`,
          "warn: Could not remove .bunny/script.json (EACCES). It is no longer read: remove it.",
        ]);
      }),
  );

  effectTest.clocked(
    "whatever names no script beside the written file is removed (not JSON, null, a list), and a link above the working directory is never touched",
    () =>
      Effect.gen(function* () {
        for (const text of ["not json\n", "null", "[1]"]) {
          const w = world({ link: text });
          yield* ending({}, w);
          expect([text, linkFile(w)]).toEqual([text, undefined]);
        }
        const above = world({ linkAbove: TYPE_ONLY });
        yield* ending({ type: undefined, output: "json" }, above);
        expect(above.created).toMatchObject([{ kind: "middleware" }]);
        expect(above.files.read(LINK_ABOVE)?.content).toBe(TYPE_ONLY);
        expect(configText(above)).toBe(
          newFile({ ...MADE_SECTION, type: "middleware" }),
        );
        // The link that was read is not beside the written file: no removal is attempted here.
        expect(changes(above)).toEqual(["createHere"]);
        expect(warnings(above)).toEqual([]);
      }),
  );

  effectTest.clocked(
    "a removal that fails is the family's warning and changes no exit code; the control removes and says nothing",
    () =>
      Effect.gen(function* () {
        const w = world({ link: TYPE_ONLY, refusals: { remove: "EACCES" } });
        const exit = yield* ending({ output: "json" }, w);
        expect<unknown>(resultOf(exit)).toEqual({
          document: document(),
          exitCode: 0,
        });
        expect(linkFile(w)).toBe(TYPE_ONLY);
        expect(w.captured.stderr()).toEqual([
          `success: ${WROTE_FILE}`,
          "warn: Could not remove .bunny/script.json (EACCES). It is no longer read: remove it.",
        ]);
        const control = world({ link: TYPE_ONLY });
        yield* ending({ output: "json" }, control);
        expect(warnings(control)).toEqual([]);
      }),
  );

  effectTest.clocked(
    "a `.bunny` that is a file, or that leads out of the project, no longer fails the command: no link file is written, and nothing is made where the link leads",
    () =>
      Effect.gen(function* () {
        const blocked = world({ stateIsFile: true });
        const exit = yield* ending({ output: "json" }, blocked);
        expect<unknown>(resultOf(exit)).toEqual({
          document: document(),
          exitCode: 0,
        });
        expect(configText(blocked)).toBe(newFile(MADE_SECTION));
        expect(warnings(blocked)).toEqual([]);

        const out = world({ stateIsLink: true });
        const second = yield* ending({ output: "json" }, out);
        expect(resultOf(second)?.exitCode).toBe(0);
        expect(out.files.exists("/elsewhere")).toBe(false);
        // No link file was read there, so no removal is attempted and no warning names a file that is not there.
        expect(changes(out)).toEqual(["createHere"]);
        expect(warnings(out)).toEqual([]);
      }),
  );
});

describe("scripts create: a bunny.jsonc in a directory above", () => {
  effectTest.clocked(
    "it is not written, refuses nothing and gives no default: a file is made here, and one line says the one above is no longer used from this directory",
    () =>
      Effect.gen(function* () {
        const w = world({ configs: { [ABOVE]: { text: NO_ID } } });
        const exit = yield* ending({ type: undefined, output: "json" }, w);
        // The section above states a type, and it is not taken.
        expect(failureOf(exit)?._tag).toBe("ScriptTypeRequired");
        const made = world({ configs: { [ABOVE]: { text: NAMED } } });
        yield* ending({}, made);
        expect(configText(made, ABOVE)).toBe(NAMED);
        expect(configText(made)).toBe(newFile(MADE_SECTION));
        expect(made.order).toEqual([
          "readHere",
          "read",
          "creatableHere",
          "createHere",
        ]);
        expect(warnings(made)).toEqual([
          "../bunny.jsonc is not used here: this directory now has its own bunny.jsonc.",
        ]);
      }),
  );

  effectTest.clocked(
    "one above that cannot be read says nothing and refuses nothing; and the search upward is made only where the working directory has no file",
    () =>
      Effect.gen(function* () {
        const unreadable = world({
          configs: { [ABOVE]: { unreadable: "EACCES" } },
        });
        const exit = yield* ending({}, unreadable);
        expect(resultOf(exit)?.exitCode).toBe(0);
        expect(warnings(unreadable)).toEqual([]);
        expect(configText(unreadable)).toBe(newFile(MADE_SECTION));

        const here = world({
          configs: { [CONFIG]: { text: BARE }, [ABOVE]: { text: NAMED } },
        });
        yield* ending({}, here);
        expect(here.order).toEqual(["readHere", "rewrite"]);
        expect(configText(here, ABOVE)).toBe(NAMED);
        expect(warnings(here)).toEqual([]);
      }),
  );
});

describe("scripts create: a creation that fails", () => {
  const MAY_EXIST = (why: string) => ({
    channel: "warn" as const,
    text: `Script "my-script" may have been created: ${why}. Run \`bunny scripts list\` before creating it again.`,
  });

  effectTest.clocked(
    "one that may have created the script all the same is said as that before the failure, in text, under JSON and with --no-link; no file is made",
    () =>
      Effect.gen(function* () {
        for (const given of [
          {},
          { output: "json" },
          { link: false },
          { link: false, output: "json" },
        ] as const) {
          const w = world({ creation: "unreachable", terminal: "both" });
          const failure = failureOf(yield* ending(given, w));
          expect(failure?._tag).toBe("ApiUnreachable");
          expect(w.captured.lines()).toEqual([
            MAY_EXIST("the bunny.net API could not be reached (no answer)"),
          ]);
          expect(w.created).toHaveLength(1);
          expect(configText(w)).toBeUndefined();
          expect(changes(w)).toEqual([]);
          expect(w.scripted.asked()).toEqual([]);
          expect(w.progress.running()).toBe(0);
        }
      }),
  );

  effectTest.clocked(
    "the warning prints the name escaped, recording or not",
    () =>
      Effect.gen(function* () {
        for (const given of [{}, { link: false }] as const) {
          const w = world({ creation: "unreachable" });
          yield* ending({ name: TYPED_HIDDEN, ...given }, w);
          expect(warnings(w)).toEqual([
            `Script ${TYPED_PRINTED} may have been created: the bunny.net API could not be reached (no answer). Run \`bunny scripts list\` before creating it again.`,
          ]);
        }
      }),
  );

  effectTest.clocked(
    "the control: a creation the API refused created nothing, and no warning says it may have",
    () =>
      Effect.gen(function* () {
        for (const given of [{}, { link: false }] as const) {
          const w = world({ creation: "refused" });
          const failure = failureOf(yield* ending(given, w));
          expect(failure).toMatchObject({ _tag: "ApiRejected", status: 400 });
          expect(w.captured.lines()).toEqual([]);
          expect(changes(w)).toEqual([]);
        }
      }),
  );

  effectTest.clocked(
    "an answer that cannot be read: the warning, then the failure saying the script may exist; nothing is recorded and nothing more is asked",
    () =>
      Effect.gen(function* () {
        const w = world({ terminal: "both", creation: "unread" });
        const failure = failureOf(yield* ending({}, w));
        expect(failure).toEqual(
          new ScriptCreationUnread({ name: "my-script" }),
        );
        expect(configText(w)).toBeUndefined();
        expect(changes(w)).toEqual([]);
        expect(w.scripted.asked()).toEqual([]);
        expect(w.captured.lines()).toEqual([
          MAY_EXIST("the API's answer could not be read"),
        ]);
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

describe("scripts create: the creation and the write are one region", () => {
  effectTest.clocked(
    "an interrupt while the creation is held open waits for it: the script is created, said, written to the file and said again before the command ends, and nothing after the region runs",
    () =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const w = world({
          terminal: "both",
          creationWaits: Effect.zipRight(
            Deferred.succeed(started, undefined),
            Deferred.await(release),
          ),
        });
        const fiber = yield* Effect.fork(
          Effect.provide(Effect.exit(runCreate(args())), w.layer),
        );
        yield* Deferred.await(started);
        const interrupting = yield* Effect.fork(Fiber.interrupt(fiber));
        yield* Effect.yieldNow();
        yield* TestClock.adjust("1 minute");
        // Nothing is done, and the command has not ended, while the creation has not answered.
        expect(Option.isNone(yield* Fiber.poll(fiber))).toBe(true);
        expect(configText(w)).toBeUndefined();
        expect(w.captured.lines()).toEqual([]);

        yield* Deferred.succeed(release, undefined);
        const exit = yield* Fiber.join(interrupting);
        // Asserted once the fiber has ended.
        expect(Exit.isInterrupted(exit)).toBe(true);
        expect(w.created).toHaveLength(1);
        expect(configText(w)).toBe(newFile(MADE_SECTION));
        expect(w.captured.lines()).toEqual([
          { channel: "success", text: CREATED },
          { channel: "success", text: WROTE_FILE },
        ]);
        expect(w.scripted.asked()).toEqual([]);
        expect(w.progress.running()).toBe(0);
      }),
  );

  effectTest.clocked(
    "with --no-link the creation is the plain one, which an interrupt cuts",
    () =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const w = world({
          creationWaits: Effect.zipRight(
            Deferred.succeed(started, undefined),
            Effect.never,
          ),
        });
        const fiber = yield* Effect.fork(
          Effect.provide(
            Effect.exit(runCreate(args({ link: false }))),
            w.layer,
          ),
        );
        yield* Deferred.await(started);
        const exit = yield* Fiber.interrupt(fiber);
        expect(Exit.isInterrupted(exit)).toBe(true);
        expect(w.captured.lines()).toEqual([]);
        expect(w.order).toEqual([]);
      }),
  );
});

describe("scripts create: a write that fails once the script exists", () => {
  const ERROR = {
    message:
      'Created script "my-script" (9001), but could not record it in bunny.jsonc.',
    hint: "The script exists: do not create it again.",
  };
  const NOT_WRITTEN = (reason: string) =>
    `Script "my-script" (9001) was created, and bunny.jsonc was not written (${reason}).`;
  const FILE_ON_ONE_LINE = `{ "$schema": "${SCHEMA}", "version": "2026-05-11", "scripts": { "id": 9001, "name": "my-script", "type": "standalone", "pullZones": [{ "id": 9002, "name": "my-script-zone" }] } }`;
  /** A file that appeared is someone else's: nothing tells the person to write a whole file over it. */
  const APPEARED =
    'Script "my-script" (9001) was created, and bunny.jsonc was not written: a file of that name appeared during the creation and was left as it is. Set scripts.id to 9001 in it, and "pullZones": [{ "id": 9002 }].';
  const SECTION_ON_ONE_LINE =
    '"scripts": { "id": 9001, "name": "my-script", "type": "standalone", "pullZones": [{ "id": 9002, "name": "my-script-zone" }] }';
  /** A code the system gives from the moment the creation is asked for, and not before. */
  const refusedLater = (code: string) => {
    let creating = false;
    return {
      uncreatable: () => (creating ? code : undefined),
      whenCreating: () => {
        creating = true;
      },
    };
  };

  /** Each reason, with the world it comes of, the flags, the one warning, and what the file holds afterwards. */
  const ROWS: ReadonlyArray<{
    readonly what: string;
    readonly options: Options;
    readonly given?: Parameters<typeof args>[0];
    readonly reason: unknown;
    readonly warning: string;
    readonly left: string | undefined;
  }> = [
    {
      what: "a file to make, and something has the name by then (appeared)",
      options: {
        whenCreating: (configs) => void configs.set(CONFIG, { text: "{}\n" }),
      },
      reason: { kind: "appeared" },
      warning: APPEARED,
      left: "{}\n",
    },
    {
      what: "a file to make with no pull zone, and something has the name by then: the id alone to set (appeared)",
      options: {
        whenCreating: (configs) => void configs.set(CONFIG, { text: "{}\n" }),
      },
      given: { "pull-zone": false },
      reason: { kind: "appeared" },
      warning:
        'Script "my-script" (9001) was created, and bunny.jsonc was not written: a file of that name appeared during the creation and was left as it is. Set scripts.id to 9001 in it.',
      left: "{}\n",
    },
    {
      what: "a file to make, and the directory is gone by then (gone)",
      options: refusedLater("ENOENT"),
      reason: { kind: "gone" },
      warning: `${NOT_WRITTEN("the directory is no longer there")} Write it with: ${FILE_ON_ONE_LINE}`,
      left: undefined,
    },
    {
      what: "a file to make, and the system refuses by then: the file may be there, cut short, and is to be replaced whole (unavailable)",
      options: refusedLater("ENOSPC"),
      reason: { kind: "unavailable", code: "ENOSPC" },
      warning: `Script "my-script" (9001) was created, and bunny.jsonc may be there, incomplete (ENOSPC). Replace it with: ${FILE_ON_ONE_LINE}`,
      left: undefined,
    },
    {
      what: "a section to add, and the system refuses the write (unavailable)",
      options: {
        configs: { [CONFIG]: { text: NO_SECTION } },
        whenCreating: (configs) =>
          void configs.set(CONFIG, { text: NO_SECTION, unwritable: "EROFS" }),
      },
      reason: { kind: "unavailable", code: "EROFS" },
      warning: `${NOT_WRITTEN("EROFS")} Add to it: ${SECTION_ON_ONE_LINE}`,
      left: NO_SECTION,
    },
    {
      what: "a section to add, and the file is gone by then: it is to be put back, not added to (gone)",
      options: {
        configs: { [CONFIG]: { text: NO_SECTION } },
        whenCreating: (configs) => void configs.delete(CONFIG),
      },
      reason: { kind: "gone" },
      warning: `${NOT_WRITTEN("the file is no longer there")} Put bunny.jsonc back with ${SECTION_ON_ONE_LINE}`,
      left: undefined,
    },
    {
      what: "a section to fill, and the system refuses the write: only the keys that were to be written",
      options: {
        configs: { [CONFIG]: { text: NO_ID } },
        whenCreating: (configs) =>
          void configs.set(CONFIG, { text: NO_ID, unwritable: "EACCES" }),
      },
      reason: { kind: "unavailable", code: "EACCES" },
      warning: `${NOT_WRITTEN("EACCES")} Add to its scripts section: "id": 9001, "pullZones": [{ "id": 9002, "name": "my-script-zone" }]`,
      left: NO_ID,
    },
    {
      what: "a section to fill with a name and a type too, and no zone asked for, and the file is gone by then: it is to be put back (gone)",
      options: {
        configs: { [CONFIG]: { text: BARE } },
        whenCreating: (configs) => void configs.delete(CONFIG),
      },
      given: { "pull-zone": false },
      reason: { kind: "gone" },
      warning: `${NOT_WRITTEN("the file is no longer there")} Put bunny.jsonc back with "id": 9001, "name": "my-script", "type": "standalone" in its scripts section.`,
      left: undefined,
    },
    {
      what: "a file that names a script by then: it is left as it is, and nothing is to be added (has-id)",
      options: {
        configs: { [CONFIG]: { text: NO_ID } },
        whenCreating: (configs) => void configs.set(CONFIG, { text: NAMED }),
      },
      reason: { kind: "has-id", found: 4242 },
      warning:
        'Script "my-script" (9001) was created, and bunny.jsonc names script 4242 now, and was left as it is. Script 9001 is recorded nowhere: if it is not wanted, delete it with `bunny scripts delete 9001`.',
      left: NAMED,
    },
    {
      what: "a file that no longer takes the keys by then: the id and the zone to set by hand (changed)",
      options: {
        configs: { [CONFIG]: { text: NO_ID } },
        whenCreating: (configs) => void configs.set(CONFIG, { text: NO_PLACE }),
      },
      reason: { kind: "changed", zones: Option.some(0) },
      warning:
        'Script "my-script" (9001) was created, and bunny.jsonc changed during the creation. Set scripts.id to 9001 in it, and "pullZones": [{ "id": 9002 }].',
      left: NO_PLACE,
    },
    {
      what: "a section that has gained a name and a type by then: no key is written a second time (changed)",
      options: {
        configs: { [CONFIG]: { text: BARE } },
        whenCreating: (configs) => void configs.set(CONFIG, { text: NO_ID }),
      },
      reason: { kind: "changed", zones: Option.some(0) },
      warning:
        'Script "my-script" (9001) was created, and bunny.jsonc changed during the creation. Set scripts.id to 9001 in it, and "pullZones": [{ "id": 9002 }].',
      left: NO_ID,
    },
    {
      what: "a section whose list has entries by then: the zone is not added to them, and nothing says to set a list over them (changed)",
      options: {
        configs: { [CONFIG]: { text: BARE } },
        whenCreating: (configs) =>
          void configs.set(CONFIG, {
            text: section('{\n    "pullZones": [{ "id": 77 }]\n  }'),
          }),
      },
      reason: { kind: "changed", zones: Option.some(1) },
      warning:
        'Script "my-script" (9001) was created, and bunny.jsonc changed during the creation. Set scripts.id to 9001 in it.',
      left: section('{\n    "pullZones": [{ "id": 77 }]\n  }'),
    },
    {
      what: "a file that no longer reads by then, with a zone to write: what it lists is not known, so the id alone (changed)",
      options: {
        configs: { [CONFIG]: { text: NO_ID } },
        whenCreating: (configs) =>
          void configs.set(CONFIG, { text: "not json at all" }),
      },
      reason: { kind: "changed", zones: Option.none() },
      warning:
        'Script "my-script" (9001) was created, and bunny.jsonc changed during the creation. Set scripts.id to 9001 in it.',
      left: "not json at all",
    },
    {
      what: "the same with no zone: the id alone (changed)",
      options: {
        configs: { [CONFIG]: { text: NO_SECTION } },
        whenCreating: (configs) =>
          void configs.set(CONFIG, { text: "not json at all" }),
      },
      given: { "pull-zone": false },
      reason: { kind: "changed", zones: Option.none() },
      warning:
        'Script "my-script" (9001) was created, and bunny.jsonc changed during the creation. Set scripts.id to 9001 in it.',
      left: "not json at all",
    },
  ];

  for (const row of ROWS) {
    effectTest.clocked(
      `${row.what}: exit 1 with the script's id and what to add, the file as it is, and nothing after it runs`,
      () =>
        Effect.gen(function* () {
          // At a terminal, with a custom domain given: what would follow a recorded script is the domain's setup and the browser offer. A link that names no script is beside the file in every row: it is the link a write that is made removes (the control below), so a removal here would be seen.
          const w = world({
            ...row.options,
            link: TYPE_ONLY,
            terminal: "both",
          });
          const failure = notRecorded(
            failureOf(
              yield* ending(
                {
                  // A custom domain needs a zone: it is given wherever one is asked for.
                  ...(row.given?.["pull-zone"] === false
                    ? {}
                    : { domain: DOMAIN }),
                  ...row.given,
                },
                w,
              ),
            ),
          );
          expect(failure).toMatchObject({
            id: MADE,
            scriptName: "my-script",
            path: "bunny.jsonc",
            reason: row.reason,
          });
          expect(createErrors.NewScriptNotRecorded(failure)).toEqual(ERROR);
          expect(w.captured.lines()).toEqual([
            { channel: "success", text: CREATED },
            { channel: "warn", text: row.warning },
          ]);
          expect(configText(w)).toBe(row.left);
          expect(w.created).toHaveLength(1);
          expect(w.zones.calls).toEqual([]);
          expect(w.dnsCalls).toEqual([]);
          expect(w.scripted.asked()).toEqual([]);
          expect(w.opened).toEqual([]);
          // The link beside the file is not removed for a script that is not in the file.
          expect(w.order).not.toContain("remove script.json");
          expect(linkFile(w)).toBe(TYPE_ONLY);
        }),
    );
  }

  effectTest.clocked(
    "the control for the link of each row: in the three kinds of directory, the same command where the write is made removes it",
    () =>
      Effect.gen(function* () {
        const directories: ReadonlyArray<Record<string, MemoryConfigFile>> = [
          {},
          { [CONFIG]: { text: NO_SECTION } },
          { [CONFIG]: { text: NO_ID } },
        ];
        for (const configs of directories) {
          const w = world({ configs, link: TYPE_ONLY });
          const exit = yield* ending({}, w);
          expect(resultOf(exit)?.exitCode).toBe(0);
          expect(w.order.at(-1)).toBe("remove script.json");
          expect(linkFile(w)).toBeUndefined();
        }
      }),
  );

  effectTest.clocked(
    "the script is named as the API answered it, and that name is printed escaped: in the line that says it exists, in the warning and in the error",
    () =>
      Effect.gen(function* () {
        const w = world({
          creation: "under a name to escape",
          configs: { [CONFIG]: { text: NO_ID } },
          whenCreating: (configs) => void configs.set(CONFIG, { text: NAMED }),
        });
        const failure = notRecorded(failureOf(yield* ending({}, w)));
        expect(failure.scriptName).toBe(ANSWERED_HIDDEN);
        expect(w.captured.lines()).toEqual([
          {
            channel: "success",
            text: `Created script ${ANSWERED_PRINTED} (9001).`,
          },
          {
            channel: "warn",
            text: `Script ${ANSWERED_PRINTED} (9001) was created, and bunny.jsonc names script 4242 now, and was left as it is. Script 9001 is recorded nowhere: if it is not wanted, delete it with \`bunny scripts delete 9001\`.`,
          },
        ]);
        expect(createErrors.NewScriptNotRecorded(failure)).toEqual({
          message: `Created script ${ANSWERED_PRINTED} (9001), but could not record it in bunny.jsonc.`,
          hint: ERROR.hint,
        });
        // The step shown while it is created has the name that was asked for.
        expect(w.progress.events().map((step) => step.label)).toEqual([
          'Creating script "my-script"...',
          'Creating script "my-script"...',
        ]);
      }),
  );

  effectTest.clocked(
    "the control: the same command where the write is made goes on to the custom domain and the browser offer",
    () =>
      Effect.gen(function* () {
        const w = world({
          terminal: "both",
          answers: [false, false],
          bunnyDns: { zone: Option.none() },
        });
        const exit = yield* ending({ domain: DOMAIN }, w);
        expect(resultOf(exit)?.exitCode).toBe(0);
        expect(w.zones.calls).not.toEqual([]);
        expect(w.scripted.asked().at(-1)?.message).toBe(
          "Open script in browser?",
        );
      }),
  );

  effectTest.clocked(
    "under JSON the warning is on stderr, where the id is, and nothing is on stdout",
    () =>
      Effect.gen(function* () {
        const w = world({
          whenCreating: (configs) => void configs.set(CONFIG, { text: "{}\n" }),
        });
        const failure = failureOf(yield* ending({ output: "json" }, w));
        expect(failure?._tag).toBe("NewScriptNotRecorded");
        expect(w.captured.stdout()).toEqual([]);
        expect(w.captured.stderr()).toEqual([`warn: ${APPEARED}`]);
      }),
  );

  effectTest.clocked(
    "what each warning gives to paste, written to a file as it says, decodes to the script that was created",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const directory = yield* temporaryDirectory("create-remedy");
          /** The text after a warning's marker, written to a file by the template and read back. */
          const pasted = (
            warning: string,
            marker: string,
            into: (given: string) => string,
          ) => {
            const at = warning.indexOf(marker);
            expect(at).toBeGreaterThan(-1);
            const path = join(directory, "bunny.jsonc");
            writeFileSync(path, into(warning.slice(at + marker.length)));
            const decoded = decodeScriptsConfig(readFileSync(path, "utf8"));
            return decoded.kind === "config" ? decoded.value : decoded;
          };
          const warningOf = (what: string) =>
            ROWS.find((row) => row.what.startsWith(what))?.warning ?? "";
          expect(
            pasted(
              warningOf("a file to make, and the directory"),
              "Write it with: ",
              (given) => given,
            ),
          ).toEqual(MADE_SECTION);
          expect(
            pasted(
              warningOf("a section to add, and the system"),
              "Add to it: ",
              (given) => `{\n  "version": "2026-05-11",\n  ${given}\n}\n`,
            ),
          ).toEqual(MADE_SECTION);
          // The same three forms where the file was cut short or is gone.
          expect(
            pasted(
              warningOf("a file to make, and the system"),
              "Replace it with: ",
              (given) => given,
            ),
          ).toEqual(MADE_SECTION);
          expect(
            pasted(
              warningOf("a section to add, and the file is gone"),
              "Put bunny.jsonc back with ",
              (given) => `{\n  "version": "2026-05-11",\n  ${given}\n}\n`,
            ),
          ).toEqual(MADE_SECTION);
          const putBack = warningOf("a section to fill with a name");
          const KEYS_END = " in its scripts section.";
          expect(putBack.endsWith(KEYS_END)).toBe(true);
          expect(
            pasted(
              putBack.slice(0, -KEYS_END.length),
              "Put bunny.jsonc back with ",
              (given) =>
                section(`{\n    ${given},\n    "main": "dist/index.js"\n  }`),
            ),
          ).toEqual({
            id: MADE,
            name: "my-script",
            type: "standalone",
            main: "dist/index.js",
          });
          expect(
            pasted(
              warningOf("a section to fill, and the system"),
              "Add to its scripts section: ",
              (given) =>
                section(
                  `{\n    ${given},\n    "name": "site",\n    "type": "middleware",\n    "main": "dist/index.js"\n  }`,
                ),
            ),
          ).toEqual({
            id: MADE,
            name: "site",
            type: "middleware",
            main: "dist/index.js",
            pullZones: [{ id: MADE_ZONE, name: "my-script-zone" }],
          });
        }),
      ),
  );

  effectTest.clocked(
    "a name with a quote and a backslash is given to paste as JSON writes it: in each of the three forms, what the warning gives, written to a file as it says, decodes to that name",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const directory = yield* temporaryDirectory("create-remedy-name");
          const NAME = 'my "own" \\ script';
          const forms: ReadonlyArray<
            readonly [Options, string, (given: string) => string]
          > = [
            [refusedLater("ENOSPC"), "Replace it with: ", (given) => given],
            [
              {
                configs: { [CONFIG]: { text: NO_SECTION } },
                whenCreating: (configs) =>
                  void configs.set(CONFIG, {
                    text: NO_SECTION,
                    unwritable: "EROFS",
                  }),
              },
              "Add to it: ",
              (given) => `{\n  "version": "2026-05-11",\n  ${given}\n}\n`,
            ],
            [
              {
                configs: { [CONFIG]: { text: BARE } },
                whenCreating: (configs) =>
                  void configs.set(CONFIG, {
                    text: BARE,
                    unwritable: "EACCES",
                  }),
              },
              "Add to its scripts section: ",
              (given) =>
                section(`{\n    ${given},\n    "main": "dist/index.js"\n  }`),
            ],
          ];
          for (const [options, marker, into] of forms) {
            const w = world(options);
            const failure = notRecorded(
              failureOf(yield* ending({ name: NAME }, w)),
            );
            expect(failure.planned.written.name).toEqual(Option.some(NAME));
            const [warning = ""] = warnings(w);
            const at = warning.indexOf(marker);
            expect([marker, at > -1]).toEqual([marker, true]);
            const path = join(directory, "bunny.jsonc");
            writeFileSync(path, into(warning.slice(at + marker.length)));
            expect([
              marker,
              decodeScriptsConfig(readFileSync(path, "utf8")),
            ]).toEqual([
              marker,
              {
                kind: "config",
                value: expect.objectContaining({
                  id: MADE,
                  name: NAME,
                  type: "standalone",
                  pullZones: [expect.objectContaining({ id: MADE_ZONE })],
                }),
              },
            ]);
          }
        }),
      ),
  );
});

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
  const sectionOn = (path: string) => {
    const decoded = decodeScriptsConfig(readFileSync(path, "utf8"));
    return decoded.kind === "config" ? decoded.value : undefined;
  };

  effectTest.clocked(
    "a link to a file with a known version and no section: the file the link leads to gains the section, and the link stays a link",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { directory, real, link } = yield* linked(NO_SECTION);
          const w = world({ configOnDisk: directory });
          const exit = yield* ending({}, w);
          expect(resultOf(exit)?.exitCode).toBe(0);
          expect(w.created).toHaveLength(1);
          expect(sectionOn(real)).toEqual(MADE_SECTION);
          expect(lstatSync(link).isSymbolicLink()).toBe(true);
          expect(successes(w)).toContain(WROTE_SECTION);
        }),
      ),
  );

  effectTest.clocked(
    "a link to a file whose section names no script: the id and the zone are written where the link leads",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { directory, real, link } = yield* linked(NO_ID);
          const w = world({ configOnDisk: directory });
          const exit = yield* ending({}, w);
          expect(resultOf(exit)?.exitCode).toBe(0);
          expect(sectionOn(real)).toMatchObject({
            id: MADE,
            name: "site",
            pullZones: [{ id: MADE_ZONE, name: "my-script-zone" }],
          });
          expect(lstatSync(link).isSymbolicLink()).toBe(true);
          expect(successes(w)).toContain(WROTE_SECTION);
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
    "a link to nothing: refused before the creation, as a file that cannot be read; nothing is created and nothing is made where the link leads",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { directory, real, link } = yield* linked();
          const w = world({ configOnDisk: directory });
          const failure = failureOf(yield* ending({}, w));
          expect(createErrors.CreateRefused(refusedBy(failure))).toEqual({
            message: "Could not read bunny.jsonc (ENOENT).",
            hint: "Fix it, or pass --no-link.",
          });
          expect(w.created).toEqual([]);
          expect(lstatSync(real, { throwIfNoEntry: false })).toBeUndefined();
          expect(lstatSync(link).isSymbolicLink()).toBe(true);
          expect(changes(w)).toEqual([]);
        }),
      ),
  );
});

test("the seeded account already holds a script, so a creation is a second one and not the first", () => {
  expect(seededAccount().scripts.map((script) => script.id)).toContain(
    SEEDED.alpha,
  );
});

describe("scripts create, for a run given its file", () => {
  /** A path a shell would split: its remedies quote it. */
  const SHOWN = "apps/my api/x.jsonc";
  const GIVEN = `${ROOT}/${SHOWN}`;
  /** Something in the named file's directory, so that the directory is there. */
  const THERE = { [`${ROOT}/apps/my api/keep.jsonc`]: { text: "{}" } };
  const QUOTED = "'apps/my api/x.jsonc'";

  effectTest.clocked(
    "bound: --no-link refused first, before the gather and the login",
    () =>
      Effect.gen(function* () {
        const w = world({ config: GIVEN, configs: THERE, loggedIn: false });
        // A flag given twice is not looked at: the refusal is first.
        const exit = yield* ending(
          { link: false, domain: ["a.example.net", "b.example.net"] },
          w,
        );
        const failure = failureOf(exit);
        expect(failure).toMatchObject({
          _tag: "CreateConfigWithoutLink",
          path: SHOWN,
        });
        expect(
          failure instanceof CreateConfigWithoutLink &&
            createErrors.CreateConfigWithoutLink(failure),
        ).toEqual({
          message: "--config and --no-link cannot be used together.",
          hint: `Leave out --no-link to record the script in ${SHOWN}, or leave out --config.`,
        });
        expect(w.order).toEqual([]);
        expect(w.linkLooks).toEqual([]);
        expect(w.created).toEqual([]);
      }),
  );

  effectTest.clocked("bound: no hint names --no-link", () =>
    Effect.gen(function* () {
      const rows: ReadonlyArray<readonly [MemoryConfigFile, unknown]> = [
        [
          { text: NAMED },
          {
            message: `${SHOWN} names script 4242 already (scripts.id).`,
            hint: "Pass --config with another file to record the script there.",
          },
        ],
        [
          { unreadable: "EACCES" },
          {
            message: `Could not read ${SHOWN} (EACCES).`,
            hint: `Make ${SHOWN} readable.`,
          },
        ],
        [
          { text: "  \n" },
          { message: `${SHOWN} holds no configuration.`, hint: "Remove it." },
        ],
        [
          { text: '{ "version": "2999-01-01" }' },
          {
            message: `${SHOWN} has no version this CLI can add a scripts section under ("2999-01-01").`,
            hint: "Update the CLI.",
          },
        ],
        [
          { text: NO_PLACE },
          {
            message: `${SHOWN} cannot take the new script (a comment is where it would go).`,
            hint: "Move the comment.",
          },
        ],
        [
          { text: NO_SECTION, unwritable: "EROFS" },
          {
            message: `${SHOWN} cannot take the new script (the file is read-only).`,
            hint: "Make the file writable.",
          },
        ],
      ];
      for (const [file, presentation] of rows) {
        const w = world({
          config: GIVEN,
          configs: { ...THERE, [GIVEN]: file },
          loggedIn: false,
        });
        const failure = failureOf(yield* ending({}, w));
        expect<unknown>(
          failure instanceof CreateRefused &&
            createErrors.CreateRefused(failure),
        ).toEqual(presentation);
      }
      const missing = world({
        config: `${ROOT}/apps/none/x.jsonc`,
        loggedIn: false,
      });
      const failure = failureOf(yield* ending({}, missing));
      expect(
        failure instanceof CreateRefused && createErrors.CreateRefused(failure),
      ).toEqual({
        message: "apps/none/x.jsonc cannot be created (ENOENT).",
        hint: "Make the directory apps/none first: no directory is made for --config.",
      });
    }),
  );

  effectTest.clocked(
    "bound: a named directory gets the directory sentence and no --no-link",
    () =>
      Effect.gen(function* () {
        const w = world({
          config: `${ROOT}/apps/my api`,
          configs: THERE,
          loggedIn: false,
        });
        const failure = failureOf(yield* ending({}, w));
        expect(
          failure instanceof CreateRefused &&
            createErrors.CreateRefused(failure),
        ).toEqual({
          message: "apps/my api is a directory, not a configuration file.",
          hint: "Pass the path of a file to --config.",
        });
        expect(w.created).toEqual([]);
      }),
  );

  effectTest.clocked("bound: the Using line names the path", () =>
    Effect.gen(function* () {
      const w = world({
        config: GIVEN,
        configs: { ...THERE, [GIVEN]: { text: NO_ID } },
      });
      yield* ending({ name: undefined, type: undefined }, w);
      expect(w.captured.lines()[0]).toEqual({
        channel: "info",
        text: `Using ${SHOWN} (scripts.name, scripts.type)`,
      });
      expect(w.created).toMatchObject([{ name: "site", kind: "middleware" }]);
      expect(recordedIn(w)).toBeUndefined();
      expect(configText(w, GIVEN)).toContain('"id": 9001');
    }),
  );

  effectTest.clocked(
    "bound: a name the file cannot hold is left out, and the warning names the file given",
    () =>
      Effect.gen(function* () {
        const w = world({ config: GIVEN, configs: THERE });
        yield* ending({ name: TYPED_HIDDEN }, w);
        expect(warnings(w)).toEqual([
          `The script's name (${TYPED_PRINTED}) is not one ${SHOWN} can hold; scripts.name was left out.`,
        ]);
      }),
  );

  effectTest.clocked(
    "bound: the browser offer declined says how to deploy with --config",
    () =>
      Effect.gen(function* () {
        const w = world({
          config: GIVEN,
          configs: THERE,
          terminal: "both",
          answers: ["", false],
        });
        yield* ending({}, w);
        expect(texts(w).at(-1)).toBe(
          `  Make changes locally, then run \`bunny scripts deploy <file> --config ${QUOTED}\` to publish.`,
        );
        // Unbound, as ever.
        const unbound = world({ terminal: "both", answers: ["", false] });
        yield* ending({}, unbound);
        expect(texts(unbound).at(-1)).toBe(PUBLISH_HINT);
      }),
  );

  effectTest.clocked(
    "bound: an id written into the named file during the creation: the warning deletes the new script with --config",
    () =>
      Effect.gen(function* () {
        const w = world({
          config: GIVEN,
          configs: { ...THERE, [GIVEN]: { text: NO_SECTION } },
          whenCreating: (configs) => {
            configs.set(GIVEN, { text: NAMED });
          },
        });
        yield* ending({}, w);
        expect(warnings(w)).toContainEqual(
          `Script "my-script" (9001) was created, and ${SHOWN} names script 4242 now, and was left as it is. Script 9001 is recorded nowhere: if it is not wanted, delete it with \`bunny scripts delete 9001 --config ${QUOTED}\`.`,
        );
      }),
  );

  effectTest.clocked("bound: the default name is the named directory's", () =>
    Effect.gen(function* () {
      const w = world({ config: GIVEN, configs: THERE, terminal: "none" });
      const exit = yield* ending({ name: undefined, output: "json" }, w);
      expect(resultOf(exit)?.exitCode).toBe(0);
      expect(w.created).toMatchObject([{ name: "my api" }]);
      // Unbound, the working directory's name.
      const unbound = world();
      yield* ending({ name: undefined, output: "json" }, unbound);
      expect(unbound.created).toMatchObject([{ name: "dir-named-script" }]);
    }),
  );

  effectTest.clocked(
    "bound: --domain sets the domain up, and BunnyDns.linkDirectory is not called",
    () =>
      Effect.gen(function* () {
        const bunnyDns = {
          zone: Option.some(ZONE),
          record: "declined",
        } as const;
        const bound = world({
          config: GIVEN,
          configs: THERE,
          terminal: "both",
          answers: [false, false],
          bunnyDns,
        });
        yield* ending({ domain: DOMAIN }, bound);
        expect(bound.dnsCalls).toEqual([
          `findZone ${DOMAIN}`,
          `offerRecord ${DOMAIN} to ${MADE_ZONE}`,
        ]);
        expect(bound.zones.calls).toContain("add");
        // The control: the same world unbound links the directory to the zone, once.
        const unbound = world({
          terminal: "both",
          answers: [false, false],
          bunnyDns,
        });
        yield* ending({ domain: DOMAIN }, unbound);
        expect(
          unbound.dnsCalls.filter((call) => call.startsWith("linkDirectory")),
        ).toEqual(["linkDirectory example.net"]);
      }),
  );

  effectTest.clocked(
    "bound: idSuffix carries --config, into the commands the domain's setup prints",
    () =>
      Effect.gen(function* () {
        const w = world({
          config: GIVEN,
          configs: THERE,
          terminal: "both",
          // A run given its file never links the directory to the zone: a failure of that link is never reached.
          bunnyDns: {
            zone: Option.some(ZONE),
            record: "declined",
            link: new DnsZoneLinkFailed({
              domain: "example.net",
              code: "EACCES",
            }),
          },
          answers: [false, false],
        });
        yield* ending({ domain: DOMAIN }, w);
        expect(w.dnsCalls).not.toContain("linkDirectory example.net");
        const commands = texts(w).filter((text) =>
          text.includes("bunny scripts domains"),
        );
        expect(commands.length).toBeGreaterThan(0);
        for (const line of commands) {
          expect(line).toContain(`--config ${QUOTED}`);
        }
      }),
  );

  effectTest.clocked(
    "bound: the Retry later and Deploy lines carry --config",
    () =>
      Effect.gen(function* () {
        const w = world({
          config: GIVEN,
          configs: THERE,
          terminal: "both",
          answers: [false],
          bunnyDns: {
            zone: Option.some(ZONE),
            record: new BunnyDnsFailed({ code: "ECONNRESET" }),
          },
        });
        yield* ending({ domain: DOMAIN }, w);
        expect(texts(w)).toContain(
          `  Retry later: bunny scripts domains add ${DOMAIN} --config ${QUOTED} --wait`,
        );
        const quiet = world({ config: GIVEN, configs: THERE });
        yield* ending({}, quiet);
        expect(texts(quiet)).toContain(
          `  Deploy:  bunny scripts deploy <file> --config ${QUOTED}`,
        );
        // Unbound, the same lines as ever.
        const unbound = world();
        yield* ending({}, unbound);
        expect(texts(unbound)).toContain(DEPLOY_HINT);
      }),
  );
});
