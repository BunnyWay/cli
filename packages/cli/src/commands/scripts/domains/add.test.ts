import { describe, expect, test } from "bun:test";
import {
  Progress,
  ProjectConfig,
  ProjectDirectory,
} from "@bunny.net/effect-kit";
import { ApiDrift, ApiGarbled, ApiRejected } from "@bunny.net/effect-kit/api";
import {
  effectTest,
  MemoryFiles,
  memoryProjectConfig,
  memoryProjectDirectory,
  recordingProgress,
} from "@bunny.net/effect-kit/testing";
import {
  HostnameAddedZoneUnread,
  PullZoneHostnames,
  type PullZoneHostnamesService,
} from "@bunny.net/scripting/pullzone";
import {
  domainNamed,
  type MemoryFault,
  memoryPullZones,
  memoryScripting,
  SEEDED,
  SEEDED_ZONES,
  seededAccount,
  seededPullZones,
} from "@bunny.net/scripting/testing";
import {
  Clock,
  type Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Redacted,
  TestClock,
} from "effect";
import { ApiCredential } from "@/core/effect/credential.ts";
import { DnsResolver } from "@/core/effect/dns-resolver.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { LegacyFailure } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { capturedOutput } from "@/core/effect/testing/captured-output.ts";
import {
  type ScriptedAnswer,
  scriptedPrompt,
} from "@/core/effect/testing/scripted-prompt.ts";
import { TlsProbe } from "@/core/effect/tls-probe.ts";
import { type AddArgs, addErrors, runAdd } from "./add.ts";
import {
  BunnyDns,
  BunnyDnsFailed,
  BunnyDnsUnavailable,
  type DnsRecordOutcome,
  type FoundDnsZone,
} from "./bunny-dns.ts";

/**
 * `domains add` as a whole, on in-memory ports and scripted services: what
 * it prints, asks, sends and returns for each way the certificate can go.
 * The wait and the Bunny DNS branch have their own cases in `flow.test.ts`;
 * the snapshots hold the same command from outside, where no wait can run.
 */

const NEW = "new.example.net";
const TARGET = "alpha-zone.b-cdn.test";
const HINT = `bunny scripts domains ssl ${NEW} ${SEEDED.alpha}`;

const NOT_POINTING = new ApiRejected({
  operation: "pullZonePublicLoadFreeCertificate",
  status: 400,
  message: `The domain ${NEW} is not pointing to our servers.`,
});

interface Options {
  /** Both ends are a terminal. */
  readonly terminal?: boolean;
  /** One end only is a terminal: questions cannot be asked, whichever end it is. */
  readonly oneEnd?: "stdout" | "stdin";
  readonly loggedIn?: boolean;
  readonly answers?: ReadonlyArray<ScriptedAnswer>;
  readonly faults?: ReadonlyArray<MemoryFault>;
  /** Whether DNS points at the target, by the number of looks made before this one. */
  readonly dns?: (looksBefore: number) => boolean;
  /** The zone's listing leaves this name out, though the zone holds it. */
  readonly hiddenFromListing?: string;
  /** The zone has no system hostname. */
  readonly noSystemHostname?: boolean;
  /** The file the run was given (`--config`), absolute, holding a section that names the seeded script. */
  readonly config?: string;
  /** What Bunny DNS finds and what becomes of the record offer; asked and unscripted, it is a defect. */
  readonly bunnyDns?: {
    readonly zone: Option.Option<FoundDnsZone> | BunnyDnsUnavailable;
    readonly record?: DnsRecordOutcome | LegacyFailure | BunnyDnsFailed;
  };
}

const world = (options: Options = {}) => {
  const seed = seededPullZones();
  const memory = memoryPullZones(
    options.noSystemHostname
      ? new Map(seed).set(
          SEEDED_ZONES.alpha,
          (seed.get(SEEDED_ZONES.alpha) ?? []).filter(
            (hostname) => !hostname.system,
          ),
        )
      : seed,
  );
  memory.faults.push(...(options.faults ?? []));
  const hostnames: PullZoneHostnamesService = {
    ...memory.hostnames,
    list: (zone) =>
      Effect.map(memory.hostnames.list(zone), (listed) =>
        listed.filter((entry) => entry.name !== options.hiddenFromListing),
      ),
  };
  const captured = capturedOutput();
  const progress = recordingProgress();
  const scripted = scriptedPrompt(options.answers ?? []);
  const terminal = options.terminal ?? false;
  const looks: number[] = [];
  const probed: string[] = [];
  const dnsCalls: string[] = [];
  const layer = Layer.mergeAll(
    memoryScripting(seededAccount()),
    Layer.succeed(PullZoneHostnames, hostnames),
    Layer.succeed(
      ProjectDirectory,
      memoryProjectDirectory(new MemoryFiles("/work/project")),
    ),
    Layer.succeed(
      ProjectConfig,
      options.config === undefined
        ? memoryProjectConfig(new Map(), "/work/project")
        : memoryProjectConfig(
            new Map([
              [
                options.config,
                {
                  text: `{ "version": "2026-05-11", "scripts": { "id": ${SEEDED.alpha} } }`,
                },
              ],
            ]),
            { cwd: "/work/project", config: options.config },
          ),
    ),
    Layer.succeed(Progress, progress.progress),
    Layer.succeed(Output, captured.output),
    Layer.succeed(Prompt, scripted.prompt),
    Layer.succeed(Interactivity, {
      canPrompt: (output) => Effect.succeed(terminal && output !== "json"),
      stdoutIsTerminal: (output) =>
        Effect.succeed(
          (terminal || options.oneEnd === "stdout") && output !== "json",
        ),
      stdinIsTerminal: () =>
        Effect.succeed(terminal || options.oneEnd === "stdin"),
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
    Layer.succeed(TlsProbe, {
      probe: (hostname) =>
        Effect.sync(() => {
          probed.push(hostname);
          return "ok" as const;
        }),
    }),
    Layer.succeed(DnsResolver, {
      pointsAt: () =>
        Effect.map(Clock.currentTimeMillis, (now) => {
          looks.push(now);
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
      linkDirectory: () =>
        Effect.dieMessage("domains add never links the directory to a zone"),
      offerRecord: ({ hostname, pullZone, zone }) =>
        Effect.suspend(() => {
          dnsCalls.push(`offerRecord ${hostname} to ${pullZone}`);
          // As the live service: the zone must be the very value it handed out, not a copy of it.
          const found = options.bunnyDns?.zone;
          if (
            found === undefined ||
            found instanceof BunnyDnsUnavailable ||
            Option.getOrUndefined(found) !== zone
          ) {
            return Effect.dieMessage(
              "offerRecord was given a zone this service did not hand out",
            );
          }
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
  const made = (operation: (typeof memory.calls)[number]) =>
    memory.calls.filter((call) => call === operation).length;
  return {
    memory,
    captured,
    progress,
    scripted,
    looks,
    probed,
    dnsCalls,
    made,
    layer,
  };
};

type World = ReturnType<typeof world>;

const args = (
  given: Partial<AddArgs> & {
    output?: "text" | "json";
    verbose?: boolean;
  } = {},
) => ({
  domain: NEW,
  id: SEEDED.alpha as number,
  output: "text" as const,
  verbose: false,
  ...given,
});

/** Run the command while the clock is moved forward in one step; how it ended. */
const ending = (
  given: Parameters<typeof args>[0],
  w: World,
  within: Duration.DurationInput = "30 minutes",
) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.fork(
      Effect.provide(Effect.exit(runAdd(args(given))), w.layer),
    );
    yield* TestClock.adjust(within);
    const polled = yield* Fiber.poll(fiber);
    if (Option.isNone(polled) || !Exit.isSuccess(polled.value)) {
      return yield* Effect.dieMessage(
        "the command had not ended when the clock stopped",
      );
    }
    return polled.value.value;
  });

const failureOf = <A, E>(exit: Exit.Exit<A, E>): E | undefined =>
  Exit.isFailure(exit) && exit.cause._tag === "Fail"
    ? exit.cause.error
    : undefined;

const resultOf = <A, E>(exit: Exit.Exit<A, E>): A | undefined =>
  Exit.isSuccess(exit) ? exit.value : undefined;

const document = (
  rest: Partial<{
    cnameTarget: string | null;
    ssl: boolean;
    forceSSL: boolean;
    sslError: string | null;
  }> = {},
) => ({
  hostname: NEW,
  pullZoneId: SEEDED_ZONES.alpha as number,
  cnameTarget: TARGET,
  ssl: false,
  forceSSL: false,
  sslError: null,
  ...rest,
});

const ADDED = {
  channel: "success",
  text: `Added ${NEW} to pull zone 2001.`,
} as const;
const CNAME = [
  { channel: "log", text: "" },
  { channel: "log", text: "Point your DNS at bunny.net to activate it:" },
  { channel: "accent", text: `  CNAME  ${NEW}  →  ${TARGET}` },
  { channel: "log", text: "" },
] as const;
const HINT_LINES = [
  { channel: "log", text: "Then enable HTTPS once DNS is live:" },
  { channel: "accent", text: `  ${HINT}` },
] as const;
const WARNED = [
  {
    channel: "warn",
    text: `Couldn't issue a certificate yet: ${NOT_POINTING.message}`,
  },
  { channel: "dim", text: "  This is normal until DNS propagates." },
] as const;
const QUESTION = {
  operation: "offer",
  message: "Wait for DNS and enable HTTPS now?",
} as const;

describe("domains add, for a run given its file", () => {
  effectTest.clocked(
    "bound: the hint to enable HTTPS later runs domains ssl with --config, shell-quoted",
    () =>
      Effect.gen(function* () {
        const w = world({ config: "/work/project/apps/my api/x.jsonc" });
        yield* ending({}, w);
        expect(w.captured.lines()).toContainEqual({
          channel: "accent",
          text: `  ${HINT} --config 'apps/my api/x.jsonc'`,
        });
      }),
  );
});

describe("domains add, with nobody at the terminal", () => {
  effectTest.clocked(
    "the name is added, the CNAME and the hint printed, nothing asked, looked at or probed",
    () =>
      Effect.gen(function* () {
        const w = world();
        const exit = yield* ending({}, w);
        expect(resultOf(exit)).toEqual({ document: document(), exitCode: 0 });
        expect(w.captured.lines()).toEqual([ADDED, ...CNAME, ...HINT_LINES]);
        expect(w.memory.calls).toEqual(["add", "list"]);
        expect(w.scripted.asked()).toEqual([]);
        expect(w.dnsCalls).toEqual([]);
        expect(w.looks).toEqual([]);
        expect(w.probed).toEqual([]);
        expect(w.progress.running()).toBe(0);
      }),
  );

  effectTest.clocked(
    "the hint repeats --pull-zone, and leaves the id out when none was given",
    () =>
      Effect.gen(function* () {
        const w = world();
        const exit = yield* ending({ "pull-zone": SEEDED_ZONES.alpha }, w);
        expect(Exit.isSuccess(exit)).toBe(true);
        expect(w.captured.lines().at(-1)?.text).toBe(
          `  ${HINT} --pull-zone 2001`,
        );
      }),
  );

  effectTest.clocked(
    "--ssl: the certificate is asked for with one more read, its line printed and HTTPS probed; under JSON nothing is probed",
    () =>
      Effect.gen(function* () {
        const text = world();
        const exit = yield* ending({ ssl: true }, text);
        expect(resultOf(exit)).toEqual({
          document: document({ ssl: true, forceSSL: true }),
          exitCode: 0,
        });
        expect(text.captured.lines()).toEqual([
          ADDED,
          { channel: "log", text: "" },
          {
            channel: "success",
            text: `SSL certificate issued for ${NEW} and HTTPS forced.`,
          },
          { channel: "log", text: `  Live at: https://${NEW}` },
        ]);
        expect(text.memory.calls).toEqual([
          "add",
          "list",
          "issueCertificate",
          "setForceSsl",
        ]);
        expect(text.probed).toEqual([NEW]);

        const json = world();
        const printed = yield* ending({ ssl: true, output: "json" }, json);
        expect(resultOf(printed)).toEqual({
          document: document({ ssl: true, forceSSL: true }),
          exitCode: 0,
        });
        expect(json.probed).toEqual([]);
        expect(json.captured.lines()).toEqual([]);
      }),
  );

  effectTest.clocked(
    "--ssl --no-force-ssl: the document says the certificate is there and HTTPS is not forced",
    () =>
      Effect.gen(function* () {
        const w = world();
        const exit = yield* ending(
          { ssl: true, "force-ssl": false, output: "json" },
          w,
        );
        expect(resultOf(exit)?.document).toEqual(
          document({ ssl: true, forceSSL: false }),
        );
      }),
  );

  effectTest.clocked(
    "--ssl refused: in text the command fails with the reason and the hint, the name staying added; under JSON the document carries the reason and exit 1",
    () =>
      Effect.gen(function* () {
        const faults = [
          { operation: "issueCertificate", failure: NOT_POINTING },
        ] as const;
        const text = world({ faults });
        const failure = failureOf(yield* ending({ ssl: true }, text));
        expect(failure).toMatchObject({
          _tag: "CertificateNotIssuedYet",
          name: NEW,
          reason: NOT_POINTING.message,
          sslHint: HINT,
        });
        expect(addErrors.CertificateNotIssuedYet(failure as never)).toEqual({
          message: `Couldn't issue a certificate for ${NEW} yet: ${NOT_POINTING.message}`,
          hint: `This is normal until DNS propagates. Once it's live, run: ${HINT}`,
        });
        // Nothing offers to wait, so nothing softens it: no warning before the error.
        expect(text.captured.lines()).toEqual([ADDED, ...CNAME]);
        expect(text.made("setForceSsl")).toBe(0);
        expect(text.looks).toEqual([]);

        const json = world({ faults });
        expect(
          resultOf(yield* ending({ ssl: true, output: "json" }, json)),
        ).toEqual({
          document: document({ sslError: NOT_POINTING.message }),
          exitCode: 1,
        });
      }),
  );

  effectTest.clocked(
    "an add that worked and a listing that does not show the name: added all the same; with --ssl no certificate is asked for and the reason is the one `domains ssl` gives",
    () =>
      Effect.gen(function* () {
        const plain = world({ hiddenFromListing: NEW });
        expect(resultOf(yield* ending({}, plain))).toEqual({
          document: document(),
          exitCode: 0,
        });
        expect(plain.captured.lines()).toEqual([
          ADDED,
          ...CNAME,
          ...HINT_LINES,
        ]);

        const ssl = world({ hiddenFromListing: NEW });
        expect(
          resultOf(yield* ending({ ssl: true, output: "json" }, ssl)),
        ).toEqual({
          document: document({
            sslError: `"${NEW}" is not on pull zone 2001.`,
          }),
          exitCode: 1,
        });
        expect(ssl.memory.calls).toEqual(["add", "list"]);
      }),
  );

  effectTest.clocked(
    "a name the zone already has: the add's refusal is not the command's, and the setup goes on",
    () =>
      Effect.gen(function* () {
        const w = world({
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
        const exit = yield* ending({ domain: "PLAIN.example.org" }, w);
        expect(resultOf(exit)?.document.hostname).toBe("PLAIN.example.org");
        expect(w.captured.lines()[0]).toEqual({
          channel: "info",
          text: "PLAIN.example.org is already on pull zone 2001; finishing setup.",
        });
        // The read made after the failed add is the one the CNAME target comes from.
        expect(w.memory.calls).toEqual(["add", "list"]);
      }),
  );

  effectTest.clocked(
    "a zone without a system hostname: no CNAME, no wait even with --wait, the hint; with --ssl refused, the error",
    () =>
      Effect.gen(function* () {
        for (const wait of [false, true]) {
          const w = world({ noSystemHostname: true });
          expect(resultOf(yield* ending({ wait }, w))).toEqual({
            document: document({ cnameTarget: null }),
            exitCode: 0,
          });
          expect(w.captured.lines()).toEqual([
            ADDED,
            { channel: "log", text: "" },
            ...HINT_LINES,
          ]);
          expect(w.looks).toEqual([]);
        }
        const json = world({ noSystemHostname: true });
        // --wait with nothing to wait for wanted no certificate: exit 0.
        expect(
          resultOf(yield* ending({ wait: true, output: "json" }, json)),
        ).toEqual({ document: document({ cnameTarget: null }), exitCode: 0 });
        expect(json.looks).toEqual([]);

        const refused = world({
          noSystemHostname: true,
          faults: [{ operation: "issueCertificate", failure: NOT_POINTING }],
        });
        expect(
          failureOf(yield* ending({ ssl: true, wait: true }, refused))?._tag,
        ).toBe("CertificateNotIssuedYet");
        expect(refused.captured.lines()).toEqual([
          ADDED,
          { channel: "log", text: "" },
        ]);
      }),
  );

  effectTest.clocked(
    "an empty domain is refused before the login is looked at, and a missing login before anything is read",
    () =>
      Effect.gen(function* () {
        const empty = world({ loggedIn: false });
        expect(
          failureOf(yield* ending({ domain: " https:// " }, empty))?._tag,
        ).toBe("DomainRequired");
        const loggedOut = world({ loggedIn: false });
        expect(failureOf(yield* ending({}, loggedOut))?._tag).toBe(
          "NotLoggedIn",
        );
        expect(loggedOut.memory.calls).toEqual([]);
      }),
  );
});

describe("domains add --wait", () => {
  effectTest.clocked(
    "in text, with nobody there: the wait starts unasked, and its success is DNS is live, the certificate's line and the probe",
    () =>
      Effect.gen(function* () {
        const w = world({ dns: (before) => before === 1 });
        const exit = yield* ending({ wait: true }, w);
        expect(resultOf(exit)).toEqual({
          document: document({ ssl: true, forceSSL: true }),
          exitCode: 0,
        });
        expect(w.scripted.asked()).toEqual([]);
        expect(w.dnsCalls).toEqual([]);
        expect(w.looks).toEqual([0, 5000]);
        expect(w.captured.lines()).toEqual([
          ADDED,
          ...CNAME,
          {
            channel: "dim",
            text: "  Checking every 5s — Ctrl+C to stop and finish later.",
          },
          { channel: "success", text: "DNS is live." },
          {
            channel: "success",
            text: `SSL certificate issued for ${NEW} and HTTPS forced.`,
          },
          { channel: "log", text: `  Live at: https://${NEW}` },
        ]);
      }),
  );

  effectTest.clocked(
    "in text, a wait that times out is the command's failure",
    () =>
      Effect.gen(function* () {
        const w = world({
          faults: [{ operation: "issueCertificate", failure: NOT_POINTING }],
        });
        const failure = failureOf(yield* ending({ wait: true }, w));
        expect(failure).toMatchObject({
          _tag: "DnsNotPropagated",
          name: NEW,
          sslHint: HINT,
        });
      }),
    20_000,
  );

  effectTest.clocked(
    "with --ssl refused first, in text: the warning that it is normal, then the wait",
    () =>
      Effect.gen(function* () {
        const w = world({
          dns: () => true,
          faults: [
            { operation: "issueCertificate", failure: NOT_POINTING, times: 1 },
          ],
        });
        const exit = yield* ending({ ssl: true, wait: true }, w);
        expect(resultOf(exit)?.document).toEqual(
          document({ ssl: true, forceSSL: true }),
        );
        expect(w.captured.lines().slice(0, 3)).toEqual([ADDED, ...WARNED]);
      }),
  );

  effectTest.clocked(
    "under JSON the wait runs, nobody is asked, and the document says a certificate is there, exit 0, without --ssl",
    () =>
      Effect.gen(function* () {
        const w = world({ terminal: true, dns: () => true });
        const exit = yield* ending({ wait: true, output: "json" }, w);
        expect(resultOf(exit)).toEqual({
          document: document({ ssl: true, forceSSL: true }),
          exitCode: 0,
        });
        expect(w.scripted.asked()).toEqual([]);
        expect(w.dnsCalls).toEqual([]);
        expect(w.probed).toEqual([]);
        // The one line on stderr; no `DNS is live.` and no certificate line.
        expect(w.captured.lines()).toEqual([
          {
            channel: "dim",
            text: "  Checking every 5s — Ctrl+C to stop and finish later.",
          },
        ]);
      }),
  );

  effectTest.clocked(
    "under JSON a wait that times out is the document with its sentence, and exit 1",
    () =>
      Effect.gen(function* () {
        const w = world({
          faults: [{ operation: "issueCertificate", failure: NOT_POINTING }],
        });
        const exit = yield* ending({ wait: true, output: "json" }, w);
        expect(resultOf(exit)).toEqual({
          document: document({
            sslError: `DNS for ${NEW} hasn't propagated yet (gave up after 10 minutes).`,
          }),
          exitCode: 1,
        });
      }),
    20_000,
  );

  effectTest.clocked(
    "under JSON, --ssl refused and then a wait that issues: the first failure is cleared from the document",
    () =>
      Effect.gen(function* () {
        const w = world({
          dns: () => true,
          faults: [
            { operation: "issueCertificate", failure: NOT_POINTING, times: 1 },
          ],
        });
        const exit = yield* ending(
          { ssl: true, wait: true, output: "json" },
          w,
        );
        expect(resultOf(exit)).toEqual({
          document: document({ ssl: true, forceSSL: true }),
          exitCode: 0,
        });
        expect(w.made("issueCertificate")).toBe(2);
      }),
  );

  effectTest.clocked("under JSON, --ssl issued at once: no wait at all", () =>
    Effect.gen(function* () {
      const w = world();
      const exit = yield* ending({ ssl: true, wait: true, output: "json" }, w);
      expect(resultOf(exit)?.exitCode).toBe(0);
      expect(w.looks).toEqual([]);
      expect(w.captured.lines()).toEqual([]);
    }),
  );

  effectTest.clocked(
    "under JSON, a wait stopped by a refused key carries that failure's own sentence, with no `DNS is live, but` in front (D26)",
    () =>
      Effect.gen(function* () {
        const w = world({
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
        });
        const exit = yield* ending({ wait: true, output: "json" }, w);
        expect(resultOf(exit)).toEqual({
          document: document({ sslError: "Unauthorized" }),
          exitCode: 1,
        });
        expect(w.made("issueCertificate")).toBe(1);
      }),
  );

  effectTest.clocked(
    "after an add whose listing lacks the name, the wait ends at its first attempt with what `domains ssl` says (D26): text fails with it, JSON carries it",
    () =>
      Effect.gen(function* () {
        const text = world({ hiddenFromListing: NEW, dns: () => true });
        expect(failureOf(yield* ending({ wait: true }, text))).toMatchObject({
          _tag: "HostnameNotOnZone",
          name: NEW,
        });
        expect(
          addErrors.HostnameNotOnZone({
            _tag: "HostnameNotOnZone",
            name: NEW,
            zone: SEEDED_ZONES.alpha,
          } as never),
        ).toEqual({
          message: `"${NEW}" is not on pull zone 2001.`,
          hint: "Add it first, then request a certificate.",
        });
        const json = world({ hiddenFromListing: NEW, dns: () => true });
        expect(
          resultOf(yield* ending({ wait: true, output: "json" }, json)),
        ).toEqual({
          document: document({
            sslError: `"${NEW}" is not on pull zone 2001.`,
          }),
          exitCode: 1,
        });
        expect(json.made("issueCertificate")).toBe(0);
      }),
  );
});

describe("domains add, at a terminal", () => {
  const ZONE: FoundDnsZone = {
    id: 77,
    domain: "example.net",
    delegated: true,
    nameservers: ["kiki.bunny.net", "coco.bunny.net"],
  };
  const notOnBunnyDns = { zone: Option.none<FoundDnsZone>() };

  effectTest.clocked(
    "Bunny DNS is looked at, then the CNAME, then the offer to wait; declined, the hint and exit 0",
    () =>
      Effect.gen(function* () {
        const w = world({
          terminal: true,
          answers: [false],
          bunnyDns: notOnBunnyDns,
        });
        const exit = yield* ending({}, w);
        expect(resultOf(exit)).toEqual({ document: document(), exitCode: 0 });
        expect(w.dnsCalls).toEqual([
          `findZone ${NEW}`,
          `findDelegatedCandidate ${NEW}`,
        ]);
        expect(w.scripted.asked()).toEqual([QUESTION]);
        expect(w.captured.lines()).toEqual([ADDED, ...CNAME, ...HINT_LINES]);
        expect(w.looks).toEqual([]);
      }),
  );

  effectTest.clocked(
    "--ssl refused, the wait declined: a warning in place of the error, the hint, and exit 0",
    () =>
      Effect.gen(function* () {
        const w = world({
          terminal: true,
          answers: [false],
          bunnyDns: notOnBunnyDns,
          faults: [{ operation: "issueCertificate", failure: NOT_POINTING }],
        });
        const exit = yield* ending({ ssl: true }, w);
        expect(resultOf(exit)).toEqual({
          document: document({ sslError: NOT_POINTING.message }),
          exitCode: 0,
        });
        expect(w.captured.lines()).toEqual([
          ADDED,
          ...WARNED,
          ...CNAME,
          ...HINT_LINES,
        ]);
      }),
  );

  effectTest.clocked("the wait accepted runs it", () =>
    Effect.gen(function* () {
      const w = world({
        terminal: true,
        answers: [true],
        bunnyDns: notOnBunnyDns,
        dns: () => true,
      });
      const exit = yield* ending({}, w);
      expect(resultOf(exit)?.document).toEqual(
        document({ ssl: true, forceSSL: true }),
      );
      expect(w.looks).toEqual([0]);
      expect(w.scripted.unused()).toEqual([]);
    }),
  );

  effectTest.clocked(
    "a record set through Bunny DNS ends the command there: no CNAME, no question, the certificate at once",
    () =>
      Effect.gen(function* () {
        const w = world({
          terminal: true,
          bunnyDns: { zone: Option.some(ZONE), record: "created" },
        });
        const exit = yield* ending({}, w);
        expect(resultOf(exit)).toEqual({
          document: document({ ssl: true, forceSSL: true }),
          exitCode: 0,
        });
        expect(w.dnsCalls).toEqual([
          `findZone ${NEW}`,
          `offerRecord ${NEW} to 2001`,
        ]);
        expect(w.scripted.asked()).toEqual([]);
        expect(w.looks).toEqual([]);
        expect(w.captured.lines()).toEqual([
          ADDED,
          { channel: "log", text: "" },
          { channel: "success", text: "DNS is live." },
          {
            channel: "success",
            text: `SSL certificate issued for ${NEW} and HTTPS forced.`,
          },
          { channel: "log", text: `  Live at: https://${NEW}` },
        ]);
      }),
  );

  effectTest.clocked(
    "a record declined falls back to the CNAME and the question",
    () =>
      Effect.gen(function* () {
        const w = world({
          terminal: true,
          answers: [false],
          bunnyDns: { zone: Option.some(ZONE), record: "declined" },
        });
        const exit = yield* ending({}, w);
        expect(Exit.isSuccess(exit)).toBe(true);
        expect(w.scripted.asked()).toEqual([QUESTION]);
        expect(w.captured.lines()).toEqual([ADDED, ...CNAME, ...HINT_LINES]);
      }),
  );

  effectTest.clocked(
    "a Bunny DNS write that fails after it was confirmed is the command's failure: the API's refusal as the old stack words it, or a failure with its code",
    () =>
      Effect.gen(function* () {
        const refusal = new LegacyFailure({
          message: "The record could not be saved.",
          status: 400,
        });
        const coded = new BunnyDnsFailed({ code: "ECONNRESET" });
        for (const record of [refusal, coded]) {
          const w = world({
            terminal: true,
            bunnyDns: { zone: Option.some(ZONE), record },
          });
          const exit = yield* ending({}, w);
          expect<unknown>(failureOf(exit)).toBe(record);
          expect(w.captured.lines()).toEqual([ADDED]);
          expect(w.scripted.asked()).toEqual([]);
        }
      }),
  );

  effectTest.clocked(
    "under JSON, or with only one end a terminal, Bunny DNS is not asked and nobody is asked to wait",
    () =>
      Effect.gen(function* () {
        const json = world({ terminal: true });
        expect(
          resultOf(yield* ending({ output: "json" }, json))?.exitCode,
        ).toBe(0);
        expect(json.dnsCalls).toEqual([]);
        expect(json.scripted.asked()).toEqual([]);
        expect(json.captured.lines()).toEqual([]);
        // Either end alone: the command asks whether a question can be asked and answered, not whether someone is reading.
        for (const oneEnd of ["stdout", "stdin"] as const) {
          const half = world({ oneEnd });
          expect(Exit.isSuccess(yield* ending({}, half))).toBe(true);
          expect([oneEnd, half.dnsCalls]).toEqual([oneEnd, []]);
          expect(half.scripted.asked()).toEqual([]);
          expect(half.captured.lines()).toEqual([
            ADDED,
            ...CNAME,
            ...HINT_LINES,
          ]);
        }
      }),
  );

  effectTest.clocked(
    "a zone without a system hostname: Bunny DNS is not asked, nobody is asked to wait",
    () =>
      Effect.gen(function* () {
        const w = world({ terminal: true, noSystemHostname: true });
        const exit = yield* ending({}, w);
        expect(resultOf(exit)?.document.cnameTarget).toBeNull();
        expect(w.dnsCalls).toEqual([]);
        expect(w.scripted.asked()).toEqual([]);
      }),
  );
});

describe("domains add, the arms the cases above leave", () => {
  const ZONE: FoundDnsZone = {
    id: 77,
    domain: "example.net",
    delegated: true,
    nameservers: ["kiki.bunny.net", "coco.bunny.net"],
  };
  const forcing = (w: World) =>
    (w.memory.zones().get(SEEDED_ZONES.alpha) ?? []).find(
      (entry) => entry.name === NEW,
    )?.forceSsl;
  const ISSUED_UNFORCED = {
    channel: "success",
    text: `SSL certificate issued for ${NEW}.`,
  } as const;

  effectTest.clocked(
    "--no-force-ssl reaches the certificate on every path: --ssl, --wait, and through Bunny DNS; each line leaves forcing out",
    () =>
      Effect.gen(function* () {
        const ssl = world();
        const first = yield* ending({ ssl: true, "force-ssl": false }, ssl);
        expect(resultOf(first)?.document).toEqual(
          document({ ssl: true, forceSSL: false }),
        );
        expect(forcing(ssl)).toBe(false);
        expect(ssl.captured.lines()).toContainEqual(ISSUED_UNFORCED);

        const waited = world({ dns: () => true });
        const second = yield* ending(
          { wait: true, "force-ssl": false },
          waited,
        );
        expect(resultOf(second)?.document).toEqual(
          document({ ssl: true, forceSSL: false }),
        );
        expect(forcing(waited)).toBe(false);
        expect(waited.captured.lines()).toContainEqual(ISSUED_UNFORCED);

        const viaDns = world({
          terminal: true,
          bunnyDns: { zone: Option.some(ZONE), record: "created" },
        });
        const third = yield* ending({ "force-ssl": false }, viaDns);
        expect(resultOf(third)?.document).toEqual(
          document({ ssl: true, forceSSL: false }),
        );
        expect(forcing(viaDns)).toBe(false);
        expect(viaDns.captured.lines()).toContainEqual(ISSUED_UNFORCED);

        // The control: without the flag each of them forces.
        const control = world({ dns: () => true });
        yield* ending({ wait: true }, control);
        expect(forcing(control)).toBe(true);
      }),
  );

  effectTest.clocked(
    "a Bunny DNS zone that is not delegated ends the command after its record: no CNAME, no question, no certificate, exit 0",
    () =>
      Effect.gen(function* () {
        const w = world({
          terminal: true,
          bunnyDns: {
            zone: Option.some({ ...ZONE, delegated: false }),
            record: "created",
          },
        });
        const exit = yield* ending({}, w);
        expect(resultOf(exit)).toEqual({ document: document(), exitCode: 0 });
        expect(w.scripted.asked()).toEqual([]);
        expect(w.made("issueCertificate")).toBe(0);
        expect(w.captured.lines().map((line) => line.text)).not.toContain(
          "Point your DNS at bunny.net to activate it:",
        );
        expect(w.captured.lines().at(-1)).toEqual(HINT_LINES[1]);
      }),
  );

  effectTest.clocked(
    "--verbose reaches the Bunny DNS branch: a skipped check is said under it, and only under it",
    () =>
      Effect.gen(function* () {
        const skipped = {
          zone: new BunnyDnsUnavailable({ reason: "ENOTFOUND" }),
        };
        const SAID = {
          channel: "dim",
          text: "  Bunny DNS check skipped: ENOTFOUND",
        } as const;
        const loud = world({
          terminal: true,
          answers: [false],
          bunnyDns: skipped,
        });
        yield* ending({ verbose: true }, loud);
        expect(loud.captured.lines()).toEqual([
          ADDED,
          SAID,
          ...CNAME,
          ...HINT_LINES,
        ]);
        const quiet = world({
          terminal: true,
          answers: [false],
          bunnyDns: skipped,
        });
        yield* ending({}, quiet);
        expect(quiet.captured.lines()).toEqual([
          ADDED,
          ...CNAME,
          ...HINT_LINES,
        ]);
      }),
  );

  effectTest.clocked(
    "under JSON, a wait that sees DNS and gets no certificate in three attempts carries that sentence, which replaces what --ssl failed with before it",
    () =>
      Effect.gen(function* () {
        const later = new ApiRejected({
          operation: "pullZonePublicLoadFreeCertificate",
          status: 500,
          message: "An error has occurred.",
        });
        const w = world({
          dns: () => true,
          faults: [
            { operation: "issueCertificate", failure: NOT_POINTING, times: 1 },
            { operation: "issueCertificate", failure: later },
          ],
        });
        const exit = yield* ending(
          { ssl: true, wait: true, output: "json" },
          w,
        );
        expect(resultOf(exit)).toEqual({
          document: document({
            sslError:
              "DNS is live, but the certificate couldn't be issued: An error has occurred.",
          }),
          exitCode: 1,
        });
        // One for --ssl, three for the wait.
        expect(w.made("issueCertificate")).toBe(4);
      }),
  );
});

describe("domains add, when the zone cannot be read after the add", () => {
  const drift = new ApiDrift({
    operation: "pullZonePublicIndex",
    status: 200,
    cause: undefined,
  });
  const garbled = new ApiGarbled({
    operation: "pullZonePublicIndex",
    status: 200,
    contentType: "application/json",
    excerpt: "{",
  });

  effectTest.clocked(
    "the command fails with the read's failure inside one that says the name was added, and prints nothing that claims success",
    () =>
      Effect.gen(function* () {
        const w = world({
          faults: [{ operation: "list", failure: drift }],
        });
        const failure = failureOf(yield* ending({}, w));
        expect(failure).toMatchObject({
          _tag: "HostnameAddedZoneUnread",
          zone: SEEDED_ZONES.alpha,
          name: NEW,
          cause: drift,
        });
        expect(w.memory.calls).toEqual(["add", "list"]);
        expect(w.captured.lines()).toEqual([]);
      }),
  );

  test("it reads as the read's failure does, with the same status, and a hint that starts by saying the domain was added", () => {
    const worded = (cause: ApiDrift | ApiGarbled) =>
      addErrors.HostnameAddedZoneUnread(
        new HostnameAddedZoneUnread({
          zone: SEEDED_ZONES.alpha,
          name: domainNamed(NEW),
          cause,
        }),
      );
    expect(worded(drift)).toMatchObject({
      message:
        "The API answered pullZonePublicIndex with HTTP 200 in a form this version of the CLI does not expect.",
      hint: `${NEW} was added to pull zone 2001 before this error. Check for a newer version of the CLI. --verbose names the fields that do not fit.`,
    });
    // A failure with no hint of its own gets this one alone, and keeps its status.
    expect(worded(garbled)).toEqual({
      message: "API returned a 200 response that is not valid JSON.",
      status: 200,
      hint: `${NEW} was added to pull zone 2001 before this error.`,
    });
  });
});

describe("domains add --ssl, on a failure the wait would stop on", () => {
  effectTest.clocked(
    "a refused key at the certificate is reported like any other failure of --ssl: the name stays added and the setup goes on",
    () =>
      Effect.gen(function* () {
        const unauthorized = new ApiRejected({
          operation: "pullZonePublicLoadFreeCertificate",
          status: 401,
          message: "Unauthorized",
        });
        const faults = [
          { operation: "issueCertificate", failure: unauthorized },
        ] as const;
        const json = world({ faults });
        expect(
          resultOf(yield* ending({ ssl: true, output: "json" }, json)),
        ).toEqual({
          document: document({ sslError: "Unauthorized" }),
          exitCode: 1,
        });
        const text = world({ faults });
        expect(failureOf(yield* ending({ ssl: true }, text))).toMatchObject({
          _tag: "CertificateNotIssuedYet",
          reason: "Unauthorized",
        });
      }),
  );
});

describe("how the failures of domains add read", () => {
  test("a Bunny DNS failure with a code is an unexpected error, as the exception it was on the old stack, and its sentence holds the code alone", () => {
    expect(
      addErrors.BunnyDnsFailed(new BunnyDnsFailed({ code: "ECONNRESET" })),
    ).toEqual({
      message: "The Bunny DNS request could not be completed (ECONNRESET).",
      unexpected: true,
    });
  });
});
