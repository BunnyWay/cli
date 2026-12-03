import { describe, expect, test } from "bun:test";
import { Progress } from "@bunny.net/effect-kit";
import {
  ApiDrift,
  ApiGarbled,
  ApiInputRejected,
  ApiRejected,
  ApiUnreachable,
  NotLoggedIn,
  ProfileNotFound,
  type RemoteFailure,
} from "@bunny.net/effect-kit/api";
import { effectTest, recordingProgress } from "@bunny.net/effect-kit/testing";
import {
  CertificateNotIssued,
  HostnameNotOnZone,
  PullZoneHostnames,
  PullZoneNotFound,
} from "@bunny.net/scripting/pullzone";
import {
  domainNamed,
  type MemoryFault,
  type MemoryPullZones,
  memoryPullZones,
  SEEDED_ZONES,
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
  TestClock,
} from "effect";
import { DnsResolver } from "@/core/effect/dns-resolver.ts";
import { LegacyFailure } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { capturedOutput } from "@/core/effect/testing/captured-output.ts";
import {
  type ScriptedAnswer,
  scriptedPrompt,
} from "@/core/effect/testing/scripted-prompt.ts";
import { TlsProbe } from "@/core/effect/tls-probe.ts";
import {
  BunnyDns,
  type BunnyDnsService,
  BunnyDnsUnavailable,
  type DnsRecordOutcome,
  type DnsZoneLinkFailed,
  type FoundDnsZone,
} from "./bunny-dns.ts";
import {
  type AttemptFailure,
  attemptMessage,
  CertificateNotIssuedOnceLive,
  DnsNotPropagated,
  offerBunnyDnsThenSsl,
  offerWaitThenSsl,
  setupHostname,
  stopsTheWait,
  waitErrors,
  waitForCertificate,
} from "./flow.ts";

/**
 * The wait for DNS and the certificate, and the Bunny DNS branch, on
 * in-memory zones, a resolver and a Bunny DNS that answer what the test
 * says, and a clock the test moves. Every case runs under the test's own
 * timeout: a loop that lost its sleep would spin.
 */

const NAME = domainNamed("plain.example.org");
const TARGET = "alpha-zone.b-cdn.test";
const SSL_HINT = "bunny scripts domains ssl plain.example.org 1001";
const INPUT = {
  zone: SEEDED_ZONES.alpha,
  name: NAME,
  forceSsl: true,
  cnameTarget: TARGET,
  sslHint: SSL_HINT,
};
const WAITING = `Waiting for DNS (${NAME} → ${TARGET})...`;

const rejected = (status: number, message: string) =>
  new ApiRejected({
    operation: "pullZonePublicLoadFreeCertificate",
    status,
    message,
  });
const NOT_POINTING = rejected(
  400,
  "The domain plain.example.org is not pointing to our servers.",
);

/** What Bunny DNS answers, per method. A method the test did not script is a defect: the branch called what it should not have. */
interface DnsScript {
  readonly zone?: Option.Option<FoundDnsZone> | BunnyDnsUnavailable;
  readonly candidate?: Option.Option<string> | BunnyDnsUnavailable;
  readonly offeredZone?: Option.Option<FoundDnsZone> | LegacyFailure;
  /** What linking the directory fails with; it works when left out. */
  readonly link?: LegacyFailure | DnsZoneLinkFailed;
  readonly record?:
    | "created"
    | "updated"
    | "exists"
    | "declined"
    | LegacyFailure;
}

interface Options {
  /** Whether DNS points at the target, by the number of looks made before this one. Never, when left out. */
  readonly dns?: (looksBefore: number) => boolean;
  /** Time each look at DNS takes on the clock. */
  readonly dnsTakes?: Duration.DurationInput;
  readonly faults?: ReadonlyArray<MemoryFault>;
  /** The certificate request is accepted and none lands. */
  readonly silent?: boolean;
  readonly zones?: MemoryPullZones;
  readonly answers?: ReadonlyArray<ScriptedAnswer>;
  readonly bunnyDns?: DnsScript;
}

const world = (options: Options = {}) => {
  const memory = memoryPullZones(options.zones ?? seededPullZones());
  memory.faults.push(...(options.faults ?? []));
  if (options.silent) memory.certificateSilent.add(NAME);
  const captured = capturedOutput();
  const progress = recordingProgress();
  const scripted = scriptedPrompt(options.answers ?? []);
  /** When each look at DNS started, on the clock. */
  const looks: number[] = [];
  const asked: Array<readonly [string, string]> = [];
  /** How many progress steps were running each time a question was asked. */
  const runningAtQuestions: number[] = [];
  const probed: string[] = [];
  const dnsCalls: string[] = [];
  /** How many progress steps were running each time Bunny DNS made an offer: it asks its own questions then. */
  const runningAtOffers: number[] = [];

  const scriptedAnswer = <A, E>(
    method: string,
    answer: A | E | undefined,
    isFailure: (value: A | E) => value is E,
  ): Effect.Effect<A, E> =>
    Effect.suspend(() => {
      dnsCalls.push(method);
      if (answer === undefined) {
        return Effect.dieMessage(`Bunny DNS was asked ${method}, unscripted`);
      }
      return isFailure(answer) ? Effect.fail(answer) : Effect.succeed(answer);
    });
  const isUnavailable = (value: unknown): value is BunnyDnsUnavailable =>
    value instanceof BunnyDnsUnavailable;
  const isLegacy = (value: unknown): value is LegacyFailure =>
    value instanceof LegacyFailure;
  const bunnyDns: BunnyDnsService = {
    findZone: (hostname) =>
      scriptedAnswer<Option.Option<FoundDnsZone>, BunnyDnsUnavailable>(
        `findZone ${hostname}`,
        options.bunnyDns?.zone,
        isUnavailable,
      ),
    findDelegatedCandidate: (hostname) =>
      scriptedAnswer<Option.Option<string>, BunnyDnsUnavailable>(
        `findDelegatedCandidate ${hostname}`,
        options.bunnyDns?.candidate,
        isUnavailable,
      ),
    offerZone: ({ hostname, domain }) =>
      Effect.zipRight(
        Effect.sync(() => void runningAtOffers.push(progress.running())),
        scriptedAnswer<Option.Option<FoundDnsZone>, LegacyFailure>(
          `offerZone ${hostname} in ${domain}`,
          options.bunnyDns?.offeredZone,
          isLegacy,
        ),
      ),
    linkDirectory: (zone) =>
      Effect.suspend(() => {
        dnsCalls.push(`linkDirectory ${zone.domain}`);
        return options.bunnyDns?.link === undefined
          ? Effect.void
          : Effect.fail(options.bunnyDns.link);
      }),
    offerRecord: ({ hostname, pullZone, zone }) =>
      Effect.zipRight(
        Effect.suspend(() => {
          runningAtOffers.push(progress.running());
          // As the live service: the zone must be the very value it handed out, not a copy of it.
          const handedOut = [
            options.bunnyDns?.zone,
            options.bunnyDns?.offeredZone,
          ].some(
            (given) =>
              given !== undefined &&
              Option.isOption(given) &&
              Option.isSome(given) &&
              given.value === zone,
          );
          return handedOut
            ? Effect.void
            : Effect.dieMessage(
                "offerRecord was given a zone this service did not hand out",
              );
        }),
        scriptedAnswer<DnsRecordOutcome, LegacyFailure>(
          `offerRecord ${hostname} to ${pullZone} in ${zone.domain}`,
          options.bunnyDns?.record,
          isLegacy,
        ),
      ),
  };

  const layer = Layer.mergeAll(
    Layer.succeed(PullZoneHostnames, memory.hostnames),
    Layer.succeed(Progress, progress.progress),
    Layer.succeed(Output, captured.output),
    Layer.succeed(Prompt, {
      ...scripted.prompt,
      offer: (question) =>
        Effect.zipRight(
          Effect.sync(() => void runningAtQuestions.push(progress.running())),
          scripted.prompt.offer(question),
        ),
    }),
    Layer.succeed(BunnyDns, bunnyDns),
    Layer.succeed(TlsProbe, {
      probe: (hostname) =>
        Effect.sync(() => {
          probed.push(hostname);
          return "ok" as const;
        }),
    }),
    Layer.succeed(DnsResolver, {
      pointsAt: (hostname, target) =>
        Effect.gen(function* () {
          const before = looks.length;
          looks.push(yield* Clock.currentTimeMillis);
          asked.push([hostname, target]);
          if (options.dnsTakes !== undefined) {
            yield* Effect.sleep(options.dnsTakes);
          }
          return options.dns?.(before) ?? false;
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
    asked,
    runningAtQuestions,
    runningAtOffers,
    probed,
    dnsCalls,
    made,
    layer,
  };
};

type World = ReturnType<typeof world>;
type Provided = Layer.Layer.Success<World["layer"]>;

/**
 * Run an effect while the clock is moved `within` forward in one step, and
 * give how it ended and when. It must have ended by then.
 */
const ending = <A, E>(
  effect: Effect.Effect<A, E, Provided>,
  w: World,
  within: Duration.DurationInput = "30 minutes",
) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.fork(
      Effect.provide(
        Effect.zip(Effect.exit(effect), Clock.currentTimeMillis),
        w.layer,
      ),
    );
    yield* TestClock.adjust(within);
    const polled = yield* Fiber.poll(fiber);
    if (Option.isNone(polled) || !Exit.isSuccess(polled.value)) {
      return yield* Effect.dieMessage(
        "the effect had not ended when the clock stopped",
      );
    }
    const [exit, at] = polled.value.value;
    return { exit, at };
  });

const failureOf = <A, E>(exit: Exit.Exit<A, E>): E | undefined =>
  Exit.isFailure(exit) && exit.cause._tag === "Fail"
    ? exit.cause.error
    : undefined;

const wait = (dnsAlreadyLive = false) =>
  waitForCertificate({ ...INPUT, dnsAlreadyLive });

const labels = (w: World) =>
  w.progress.events().map((event) => `${event.event} ${event.label}`);

describe("the wait: looking at DNS", () => {
  effectTest.clocked(
    "DNS is looked at at once, for the name and the CNAME target, and a certificate asked for as soon as it points",
    () =>
      Effect.gen(function* () {
        const w = world({ dns: () => true });
        const { exit, at } = yield* ending(wait(), w);
        expect(Exit.isSuccess(exit)).toBe(true);
        expect(at).toBe(0);
        expect(w.looks).toEqual([0]);
        expect(w.asked).toEqual([[NAME, TARGET]]);
        // Each attempt reads the zone and finds the name on it before it asks for anything.
        expect(w.memory.calls).toEqual([
          "list",
          "issueCertificate",
          "setForceSsl",
        ]);
        expect(labels(w)).toEqual([
          `started ${WAITING}`,
          "relabelled DNS is live. Requesting free SSL certificate...",
          "ended DNS is live. Requesting free SSL certificate...",
        ]);
        expect(w.progress.running()).toBe(0);
      }),
  );

  effectTest.clocked(
    "five seconds pass between two looks, and the label says how long it has been",
    () =>
      Effect.gen(function* () {
        const w = world({ dns: (before) => before === 2 });
        const fiber = yield* Effect.fork(Effect.provide(wait(), w.layer));
        yield* TestClock.adjust("4999 millis");
        expect(w.looks).toEqual([0]);
        yield* TestClock.adjust("1 millis");
        expect(w.looks).toEqual([0, 5000]);
        yield* TestClock.adjust("5 seconds");
        yield* Fiber.join(fiber);
        expect(w.looks).toEqual([0, 5000, 10_000]);
        expect(labels(w).slice(0, 3)).toEqual([
          `started ${WAITING}`,
          `relabelled ${WAITING} 0s`,
          `relabelled ${WAITING} 5s`,
        ]);
      }),
  );

  effectTest.clocked(
    "it gives up when ten minutes have passed: 120 looks, 19 certificates tried without DNS, and a sentence that does not carry the last of those failures",
    () =>
      Effect.gen(function* () {
        const w = world({
          faults: [{ operation: "issueCertificate", failure: NOT_POINTING }],
        });
        const { exit, at } = yield* ending(wait(), w);
        const failure = failureOf(exit);
        expect(failure).toEqual(
          new DnsNotPropagated({ name: NAME, sslHint: SSL_HINT }),
        );
        expect(at).toBe(600_000);
        expect(w.looks.length).toBe(120);
        expect(w.looks.at(-1)).toBe(595_000);
        expect(w.made("issueCertificate")).toBe(19);
        expect(w.made("setForceSsl")).toBe(0);
        // Under a minute in seconds, from a minute on in minutes and seconds.
        expect(labels(w)).toContain(`relabelled ${WAITING} 55s`);
        expect(labels(w)).toContain(`relabelled ${WAITING} 1m 0s`);
        expect(labels(w)).not.toContain(`relabelled ${WAITING} 60s`);
        expect(labels(w).at(-2)).toBe(`relabelled ${WAITING} 9m 55s`);
        expect(labels(w).at(-1)).toBe(`ended ${WAITING} 9m 55s`);
        expect(w.progress.running()).toBe(0);
        expect(
          waitErrors.DnsNotPropagated(
            new DnsNotPropagated({ name: NAME, sslHint: SSL_HINT }),
          ),
        ).toEqual({
          message:
            "DNS for plain.example.org hasn't propagated yet (gave up after 10 minutes).",
          hint: `Once it's live, run: ${SSL_HINT}`,
        });
      }),
    20_000,
  );

  effectTest.clocked(
    "a look that takes a second leaves room for exactly 100 of them",
    () =>
      Effect.gen(function* () {
        const w = world({
          dnsTakes: "1 second",
          faults: [{ operation: "issueCertificate", failure: NOT_POINTING }],
        });
        const { exit, at } = yield* ending(wait(), w);
        expect(failureOf(exit)?._tag).toBe("DnsNotPropagated");
        expect(w.looks.length).toBe(100);
        expect(at).toBe(600_000);
      }),
    20_000,
  );

  effectTest.clocked(
    "a look that starts before the ten minutes and ends after them still counts: DNS seen then is a certificate asked for",
    () =>
      Effect.gen(function* () {
        const w = world({ dns: () => true, dnsTakes: "11 minutes" });
        const { exit, at } = yield* ending(wait(), w);
        expect(Exit.isSuccess(exit)).toBe(true);
        expect(at).toBe(660_000);
        expect(w.looks).toEqual([0]);
        expect(w.made("issueCertificate")).toBe(1);
      }),
  );
});

describe("the wait: a certificate tried before DNS is seen", () => {
  effectTest.clocked(
    "the first is after the seventh look, at thirty seconds and not before, then every sixth look",
    () =>
      Effect.gen(function* () {
        const w = world({
          faults: [{ operation: "issueCertificate", failure: NOT_POINTING }],
        });
        const fiber = yield* Effect.fork(
          Effect.provide(Effect.exit(wait()), w.layer),
        );
        yield* TestClock.adjust("29999 millis");
        expect(w.made("issueCertificate")).toBe(0);
        expect(w.looks.length).toBe(6);
        yield* TestClock.adjust("1 millis");
        expect(w.looks.length).toBe(7);
        expect(w.made("issueCertificate")).toBe(1);
        // The zone is read first, each time.
        expect(w.memory.calls).toEqual(["list", "issueCertificate"]);
        yield* TestClock.adjust("29999 millis");
        expect(w.made("issueCertificate")).toBe(1);
        yield* TestClock.adjust("1 millis");
        expect(w.made("issueCertificate")).toBe(2);
        yield* Fiber.interrupt(fiber);
        expect(w.progress.running()).toBe(0);
      }),
  );

  effectTest.clocked(
    "one that works ends the wait with a certificate, DNS never seen and no further look",
    () =>
      Effect.gen(function* () {
        const w = world();
        const { exit, at } = yield* ending(wait(), w);
        expect(Exit.isSuccess(exit)).toBe(true);
        expect(at).toBe(30_000);
        expect(w.looks.length).toBe(7);
        expect(w.memory.calls).toEqual([
          "list",
          "issueCertificate",
          "setForceSsl",
        ]);
        expect(w.progress.running()).toBe(0);
      }),
  );

  effectTest.clocked(
    "one that starts before the ten minutes and works after them is a certificate, not a timeout",
    () =>
      Effect.gen(function* () {
        const w = world({
          faults: [{ operation: "issueCertificate", delay: "20 minutes" }],
        });
        const { exit, at } = yield* ending(wait(), w, "40 minutes");
        expect(Exit.isSuccess(exit)).toBe(true);
        expect(at).toBe(30_000 + 20 * 60_000);
      }),
  );

  effectTest.clocked(
    "the time one takes counts toward the ten minutes: a slow failure leaves no room for another look",
    () =>
      Effect.gen(function* () {
        const w = world({
          faults: [
            {
              operation: "issueCertificate",
              failure: NOT_POINTING,
              delay: "580 seconds",
            },
          ],
        });
        const { exit, at } = yield* ending(wait(), w);
        expect(failureOf(exit)?._tag).toBe("DnsNotPropagated");
        // Tried at 30 s, failed at 610 s, then the usual five seconds before the deadline is looked at again.
        expect(at).toBe(615_000);
        expect(w.looks.length).toBe(7);
        expect(w.made("issueCertificate")).toBe(1);
      }),
  );
});

describe("the wait: once DNS is seen", () => {
  effectTest.clocked(
    "three attempts ten seconds apart, no wait after the third, and the last failure in the sentence",
    () =>
      Effect.gen(function* () {
        const w = world({
          dns: () => true,
          faults: [{ operation: "issueCertificate", failure: NOT_POINTING }],
        });
        const fiber = yield* Effect.fork(
          Effect.provide(
            Effect.zip(Effect.exit(wait()), Clock.currentTimeMillis),
            w.layer,
          ),
        );
        yield* TestClock.adjust("9999 millis");
        expect(w.made("issueCertificate")).toBe(1);
        yield* TestClock.adjust("1 millis");
        expect(w.made("issueCertificate")).toBe(2);
        yield* TestClock.adjust("10 seconds");
        const [exit, at] = yield* Fiber.join(fiber);
        expect(at).toBe(20_000);
        expect(w.memory.calls).toEqual([
          "list",
          "issueCertificate",
          "list",
          "issueCertificate",
          "list",
          "issueCertificate",
        ]);
        const failure = failureOf(exit);
        expect(failure).toEqual(
          new CertificateNotIssuedOnceLive({
            reason:
              "The domain plain.example.org is not pointing to our servers.",
            sslHint: SSL_HINT,
          }),
        );
        expect(
          waitErrors.CertificateNotIssuedOnceLive(
            failure as CertificateNotIssuedOnceLive,
          ),
        ).toEqual({
          message:
            "DNS is live, but the certificate couldn't be issued: The domain plain.example.org is not pointing to our servers.",
          hint: `Try again in a minute: ${SSL_HINT}`,
        });
        expect(labels(w)).toEqual([
          `started ${WAITING}`,
          "relabelled DNS is live. Requesting free SSL certificate...",
          "relabelled Certificate not ready yet (attempt 1/3) — retrying...",
          "relabelled Certificate not ready yet (attempt 2/3) — retrying...",
          "ended Certificate not ready yet (attempt 2/3) — retrying...",
        ]);
      }),
  );

  effectTest.clocked("the second attempt working is a certificate", () =>
    Effect.gen(function* () {
      const w = world({
        dns: () => true,
        faults: [
          { operation: "issueCertificate", failure: NOT_POINTING, times: 1 },
        ],
      });
      const { exit, at } = yield* ending(wait(), w);
      expect(Exit.isSuccess(exit)).toBe(true);
      expect(at).toBe(10_000);
      expect(w.made("setForceSsl")).toBe(1);
    }),
  );

  effectTest.clocked(
    "with DNS already live nothing is looked at: the three attempts start at once, under the certificate's label",
    () =>
      Effect.gen(function* () {
        const w = world({
          faults: [{ operation: "issueCertificate", failure: NOT_POINTING }],
        });
        const { exit, at } = yield* ending(wait(true), w);
        expect(failureOf(exit)?._tag).toBe("CertificateNotIssuedOnceLive");
        expect(at).toBe(20_000);
        expect(w.looks).toEqual([]);
        expect(w.made("issueCertificate")).toBe(3);
        expect(labels(w)[0]).toBe("started Requesting free SSL certificate...");
      }),
  );

  effectTest.clocked(
    "force SSL refused after the certificate request is tried again like any refusal, and its sentence is the reason given",
    () =>
      Effect.gen(function* () {
        const refusal = new ApiRejected({
          operation: "pullZonePublicSetForceSsl",
          status: 400,
          message: "SSL is not enabled for this hostname.",
          field: "Hostname",
        });
        const w = world({
          faults: [{ operation: "setForceSsl", failure: refusal }],
        });
        const { exit } = yield* ending(wait(true), w);
        expect(w.made("setForceSsl")).toBe(3);
        expect(failureOf(exit)).toEqual(
          new CertificateNotIssuedOnceLive({
            reason: "SSL is not enabled for this hostname.",
            sslHint: SSL_HINT,
          }),
        );
      }),
  );
});

describe("the wait: force SSL is set to the value asked", () => {
  const forcing = (w: World, name: string) =>
    (w.memory.zones().get(SEEDED_ZONES.alpha) ?? []).find(
      (entry) => entry.name === name,
    )?.forceSsl;

  for (const forceSsl of [true, false]) {
    effectTest.clocked(
      `asked ${forceSsl ? "on" : "off"}, a hostname that ${forceSsl ? "did not force" : "forced"} it ${forceSsl ? "does" : "no longer does"}, and the line says ${forceSsl ? "so" : "nothing of forcing"}`,
      () =>
        Effect.gen(function* () {
          // `plain` does not force SSL and `shop` does, so each direction is a change.
          const name = forceSsl ? "plain.example.org" : "shop.example.com";
          const w = world({ answers: [true], dns: () => true });
          expect(forcing(w, name)).toBe(!forceSsl);
          const { exit } = yield* ending(
            offerWaitThenSsl({ ...INPUT, name: domainNamed(name), forceSsl }),
            w,
          );
          expect(exit).toEqual(Exit.succeed(true));
          expect(forcing(w, name)).toBe(forceSsl);
          expect(w.captured.lines()[2]).toEqual({
            channel: "success",
            text: forceSsl
              ? `SSL certificate issued for ${name} and HTTPS forced.`
              : `SSL certificate issued for ${name}.`,
          });
        }),
    );
  }

  effectTest.clocked(
    "the reason given after three attempts is the last one's, not the first's",
    () =>
      Effect.gen(function* () {
        const w = world({
          faults: [
            {
              operation: "issueCertificate",
              failure: rejected(400, "first"),
              times: 1,
            },
            {
              operation: "issueCertificate",
              failure: rejected(500, "second"),
              times: 1,
            },
            { operation: "issueCertificate", failure: rejected(404, "third") },
          ],
        });
        const { exit } = yield* ending(wait(true), w);
        expect(failureOf(exit)).toEqual(
          new CertificateNotIssuedOnceLive({
            reason: "third",
            sslHint: SSL_HINT,
          }),
        );
      }),
  );
});

describe("the wait: a failure that trying again cannot fix ends it at once (D26)", () => {
  const unreachable = new ApiUnreachable({
    operation: "pullZonePublicLoadFreeCertificate",
    code: "ECONNREFUSED",
  });
  const garbled = new ApiGarbled({
    operation: "pullZonePublicLoadFreeCertificate",
    status: 200,
    contentType: "application/json",
    excerpt: "{",
  });
  const drift = new ApiDrift({
    operation: "pullZonePublicLoadFreeCertificate",
    status: 200,
    cause: undefined,
  });
  const input = new ApiInputRejected({
    operation: "pullZonePublicLoadFreeCertificate",
    paths: ["hostname"],
  });

  const stopping: ReadonlyArray<readonly [string, RemoteFailure]> = [
    ["a key refused with 401", rejected(401, "Unauthorized")],
    ["a key refused with 403", rejected(403, "Forbidden")],
    ["an answer that does not decode", drift],
    ["an input the client refuses", input],
    ["no login", new NotLoggedIn()],
  ];
  const retried: ReadonlyArray<readonly [string, RemoteFailure]> = [
    ["a 400, from the request a 401 stops on", NOT_POINTING],
    ["a 404", rejected(404, "The requested hostname was not found")],
    ["a 500", rejected(500, "An error has occurred.")],
    ["an API that cannot be reached", unreachable],
    ["JSON that does not parse", garbled],
  ];

  for (const [what, failure] of stopping) {
    effectTest.clocked(
      `${what} ends the three attempts at the first, with that failure`,
      () =>
        Effect.gen(function* () {
          const w = world({
            faults: [{ operation: "issueCertificate", failure }],
          });
          const { exit, at } = yield* ending(wait(true), w);
          expect<unknown>(failureOf(exit)).toBe(failure);
          expect(at).toBe(0);
          expect(w.made("issueCertificate")).toBe(1);
          expect(w.progress.running()).toBe(0);
        }),
    );

    effectTest.clocked(
      `${what} ends the wait at the first certificate tried without DNS`,
      () =>
        Effect.gen(function* () {
          const w = world({
            faults: [{ operation: "issueCertificate", failure }],
          });
          const { exit, at } = yield* ending(wait(), w);
          expect<unknown>(failureOf(exit)).toBe(failure);
          expect(at).toBe(30_000);
          expect(w.looks.length).toBe(7);
        }),
    );
  }

  for (const [what, failure] of retried) {
    effectTest.clocked(`${what} is tried again, three times in all`, () =>
      Effect.gen(function* () {
        const w = world({
          faults: [{ operation: "issueCertificate", failure }],
        });
        const { exit, at } = yield* ending(wait(true), w);
        expect(failureOf(exit)?._tag).toBe("CertificateNotIssuedOnceLive");
        expect(at).toBe(20_000);
        expect(w.made("issueCertificate")).toBe(3);
      }),
    );
  }

  effectTest.clocked(
    "a request accepted with no certificate landing is tried again, and says so at the end",
    () =>
      Effect.gen(function* () {
        const w = world({ silent: true });
        const { exit } = yield* ending(wait(true), w);
        expect(w.made("issueCertificate")).toBe(3);
        expect(failureOf(exit)).toEqual(
          new CertificateNotIssuedOnceLive({
            reason:
              'bunny.net accepted the request, but no certificate is active on "plain.example.org" yet.',
            sslHint: SSL_HINT,
          }),
        );
      }),
  );

  effectTest.clocked(
    "a hostname that is not on the zone ends it at the first read, with what `domains ssl` says of it",
    () =>
      Effect.gen(function* () {
        const w = world();
        const absent = domainNamed("absent.example.net");
        const { exit, at } = yield* ending(
          waitForCertificate({ ...INPUT, name: absent, dnsAlreadyLive: true }),
          w,
        );
        const failure = failureOf(exit);
        expect(failure).toEqual(
          new HostnameNotOnZone({ zone: SEEDED_ZONES.alpha, name: absent }),
        );
        expect(at).toBe(0);
        expect(w.memory.calls).toEqual(["list"]);
        expect(attemptMessage(failure as AttemptFailure)).toBe(
          '"absent.example.net" is not on pull zone 2001.',
        );
      }),
  );

  for (const [what, input, tag] of [
    [
      "a hostname that is not on the zone",
      { ...INPUT, name: domainNamed("absent.example.net") },
      "HostnameNotOnZone",
    ],
    [
      "a zone that is gone",
      { ...INPUT, zone: SEEDED_ZONES.missing },
      "PullZoneNotFound",
    ],
  ] as const) {
    effectTest.clocked(
      `${what} ends the wait at the first certificate tried without DNS too`,
      () =>
        Effect.gen(function* () {
          const w = world();
          const { exit, at } = yield* ending(
            waitForCertificate({ ...input, dnsAlreadyLive: false }),
            w,
          );
          expect([failureOf(exit)?._tag, at]).toEqual([tag, 30_000]);
          expect(w.looks.length).toBe(7);
        }),
    );
  }

  effectTest.clocked("a zone that is gone ends it at the first read", () =>
    Effect.gen(function* () {
      const w = world();
      const { exit, at } = yield* ending(
        waitForCertificate({
          ...INPUT,
          zone: SEEDED_ZONES.missing,
          dnsAlreadyLive: true,
        }),
        w,
      );
      expect(failureOf(exit)).toEqual(
        new PullZoneNotFound({ zone: SEEDED_ZONES.missing }),
      );
      expect(at).toBe(0);
    }),
  );

  test("the rule, failure by failure", () => {
    const zone = SEEDED_ZONES.alpha;
    const stops: ReadonlyArray<AttemptFailure> = [
      rejected(401, ""),
      rejected(403, ""),
      drift,
      input,
      new HostnameNotOnZone({ zone, name: NAME }),
      new PullZoneNotFound({ zone }),
      new NotLoggedIn(),
      new ProfileNotFound({ profile: "work" }),
    ];
    const goesOn: ReadonlyArray<AttemptFailure> = [
      rejected(400, ""),
      rejected(402, ""),
      rejected(404, ""),
      rejected(429, ""),
      rejected(500, ""),
      new CertificateNotIssued({ name: NAME }),
      unreachable,
      garbled,
    ];
    expect(stops.map(stopsTheWait)).toEqual(stops.map(() => true));
    expect(goesOn.map(stopsTheWait)).toEqual(goesOn.map(() => false));
  });
});

describe("the offer to wait", () => {
  effectTest.clocked(
    "it is asked with no step running; declined, the hint is printed and nothing is looked at or sent (the default answer, yes, is held by the snapshot `domains-add/terminal-wait-declined`)",
    () =>
      Effect.gen(function* () {
        const w = world({ answers: [false] });
        const { exit } = yield* ending(offerWaitThenSsl(INPUT), w);
        expect(exit).toEqual(Exit.succeed(false));
        expect(w.scripted.asked()).toEqual([
          { operation: "offer", message: "Wait for DNS and enable HTTPS now?" },
        ]);
        expect(w.runningAtQuestions).toEqual([0]);
        expect(w.captured.lines()).toEqual([
          { channel: "log", text: "Then enable HTTPS once DNS is live:" },
          { channel: "accent", text: `  ${SSL_HINT}` },
        ]);
        expect(w.looks).toEqual([]);
        expect(w.memory.calls).toEqual([]);
      }),
  );

  effectTest.clocked(
    "accepted: how to stop, the wait, then that DNS is live, the certificate's line and the HTTPS check",
    () =>
      Effect.gen(function* () {
        const w = world({ answers: [true], dns: () => true });
        const { exit } = yield* ending(offerWaitThenSsl(INPUT), w);
        expect(exit).toEqual(Exit.succeed(true));
        expect(w.captured.lines()).toEqual([
          {
            channel: "dim",
            text: "  Checking every 5s — Ctrl+C to stop and finish later.",
          },
          { channel: "success", text: "DNS is live." },
          {
            channel: "success",
            text: "SSL certificate issued for plain.example.org and HTTPS forced.",
          },
          { channel: "log", text: "  Live at: https://plain.example.org" },
        ]);
        expect(w.probed).toEqual(["plain.example.org"]);
        expect(w.scripted.unused()).toEqual([]);
      }),
  );

  effectTest.clocked(
    "a certificate from an attempt made before DNS was seen is reported the same way, DNS is live included",
    () =>
      Effect.gen(function* () {
        const w = world({ answers: [true] });
        const { exit, at } = yield* ending(offerWaitThenSsl(INPUT), w);
        expect(exit).toEqual(Exit.succeed(true));
        expect(at).toBe(30_000);
        expect(w.captured.lines()[1]).toEqual({
          channel: "success",
          text: "DNS is live.",
        });
      }),
  );

  effectTest.clocked(
    "with --wait nobody is asked; under JSON the line on how to stop is all that is printed and nothing is probed",
    () =>
      Effect.gen(function* () {
        const w = world({ dns: () => true });
        const { exit } = yield* ending(
          offerWaitThenSsl({ ...INPUT, assumeYes: true, json: true }),
          w,
        );
        expect(exit).toEqual(Exit.succeed(true));
        expect(w.scripted.asked()).toEqual([]);
        expect(w.captured.lines()).toEqual([
          {
            channel: "dim",
            text: "  Checking every 5s — Ctrl+C to stop and finish later.",
          },
        ]);
        expect(w.probed).toEqual([]);
      }),
  );

  effectTest.clocked(
    "with DNS already live nobody is asked and the line on how to stop is not printed",
    () =>
      Effect.gen(function* () {
        const w = world();
        const { exit } = yield* ending(
          offerWaitThenSsl({ ...INPUT, dnsAlreadyLive: true }),
          w,
        );
        expect(exit).toEqual(Exit.succeed(true));
        expect(w.scripted.asked()).toEqual([]);
        expect(w.captured.lines()[0]).toEqual({
          channel: "success",
          text: "DNS is live.",
        });
        expect(w.looks).toEqual([]);
      }),
  );
});

describe("the Bunny DNS branch", () => {
  const ZONE: FoundDnsZone = {
    id: 77,
    domain: "example.org",
    delegated: true,
    nameservers: ["kiki.bunny.net", "coco.bunny.net"],
  };
  const branch = (verbose = false) =>
    offerBunnyDnsThenSsl({ ...INPUT, verbose });
  const refusal = new LegacyFailure({
    message: "The record could not be saved.",
    status: 400,
  });

  for (const verbose of [false, true]) {
    effectTest.clocked(
      `looking for the zone fails${verbose ? ", under --verbose: one dim line with the reason" : ": nothing is said"}, and the caller goes on with the CNAME`,
      () =>
        Effect.gen(function* () {
          const w = world({
            bunnyDns: {
              zone: new BunnyDnsUnavailable({ reason: "ENOTFOUND" }),
            },
          });
          const { exit } = yield* ending(branch(verbose), w);
          expect(exit).toEqual(Exit.succeed(Option.none()));
          expect(w.captured.lines()).toEqual(
            verbose
              ? [
                  {
                    channel: "dim",
                    text: "  Bunny DNS check skipped: ENOTFOUND",
                  },
                ]
              : [],
          );
          expect(w.dnsCalls).toEqual(["findZone plain.example.org"]);
          expect(w.memory.calls).toEqual([]);
        }),
    );
  }

  effectTest.clocked(
    "the nameserver check failing falls back the same way, its step closed",
    () =>
      Effect.gen(function* () {
        const w = world({
          bunnyDns: {
            zone: Option.none(),
            candidate: new BunnyDnsUnavailable({ reason: "unknown" }),
          },
        });
        const { exit } = yield* ending(branch(true), w);
        expect(exit).toEqual(Exit.succeed(Option.none()));
        expect(w.captured.lines()).toEqual([
          { channel: "dim", text: "  Bunny DNS check skipped: unknown" },
        ]);
        expect(labels(w)).toEqual([
          "started Checking nameservers...",
          "ended Checking nameservers...",
        ]);
      }),
  );

  effectTest.clocked(
    "no zone and no delegated parent: nothing is offered and the caller goes on",
    () =>
      Effect.gen(function* () {
        const w = world({
          bunnyDns: { zone: Option.none(), candidate: Option.none() },
        });
        const { exit } = yield* ending(branch(), w);
        expect(exit).toEqual(Exit.succeed(Option.none()));
        expect(w.dnsCalls).toEqual([
          "findZone plain.example.org",
          "findDelegatedCandidate plain.example.org",
        ]);
        expect(w.captured.lines()).toEqual([]);
        expect(w.progress.running()).toBe(0);
      }),
  );

  effectTest.clocked(
    "a delegated parent without a zone: the zone is offered; declined, the caller goes on and no record is offered",
    () =>
      Effect.gen(function* () {
        const w = world({
          bunnyDns: {
            zone: Option.none(),
            candidate: Option.some("example.org"),
            offeredZone: Option.none(),
          },
        });
        const { exit } = yield* ending(branch(), w);
        expect(exit).toEqual(Exit.succeed(Option.none()));
        expect(w.dnsCalls.at(-1)).toBe(
          "offerZone plain.example.org in example.org",
        );
      }),
  );

  effectTest.clocked(
    "a zone created on the offer goes on to the record, the directory linked to it first when that is asked, and a record that is set to the certificate with no look at DNS",
    () =>
      Effect.gen(function* () {
        const w = world({
          bunnyDns: {
            zone: Option.none(),
            candidate: Option.some("example.org"),
            offeredZone: Option.some(ZONE),
            record: "created",
          },
        });
        const { exit, at } = yield* ending(
          offerBunnyDnsThenSsl({
            ...INPUT,
            verbose: false,
            linkDirectory: true,
          }),
          w,
        );
        // Linked once the zone was made, before the record was offered.
        expect(w.dnsCalls.indexOf("linkDirectory example.org")).toBe(3);
        expect(exit).toEqual(Exit.succeed(Option.some(true)));
        expect(at).toBe(0);
        expect(w.dnsCalls).toEqual([
          "findZone plain.example.org",
          "findDelegatedCandidate plain.example.org",
          "offerZone plain.example.org in example.org",
          "linkDirectory example.org",
          "offerRecord plain.example.org to 2001 in example.org",
        ]);
        expect(w.looks).toEqual([]);
        expect(w.scripted.asked()).toEqual([]);
        // Bunny DNS asks its own questions inside both offers: no step of ours is running then.
        expect(w.runningAtOffers).toEqual([0, 0]);
        expect(w.captured.lines()).toEqual([
          { channel: "log", text: "" },
          { channel: "success", text: "DNS is live." },
          {
            channel: "success",
            text: "SSL certificate issued for plain.example.org and HTTPS forced.",
          },
          { channel: "log", text: "  Live at: https://plain.example.org" },
        ]);
      }),
  );

  for (const record of ["updated", "exists"] as const) {
    effectTest.clocked(
      `a record that is "${record}" goes on to the certificate as well`,
      () =>
        Effect.gen(function* () {
          const w = world({ bunnyDns: { zone: Option.some(ZONE), record } });
          const { exit } = yield* ending(branch(), w);
          expect(exit).toEqual(Exit.succeed(Option.some(true)));
          expect(w.made("issueCertificate")).toBe(1);
        }),
    );
  }

  effectTest.clocked(
    "the record declined: the caller goes on with the CNAME, the directory linked to the zone all the same",
    () =>
      Effect.gen(function* () {
        const w = world({
          bunnyDns: { zone: Option.some(ZONE), record: "declined" },
        });
        const { exit } = yield* ending(
          offerBunnyDnsThenSsl({
            ...INPUT,
            verbose: false,
            linkDirectory: true,
          }),
          w,
        );
        expect(exit).toEqual(Exit.succeed(Option.none()));
        // Linked once the zone was found, before the record was offered, and so also when it is declined.
        expect(w.dnsCalls).toEqual([
          "findZone plain.example.org",
          "linkDirectory example.org",
          "offerRecord plain.example.org to 2001 in example.org",
        ]);
        expect(w.memory.calls).toEqual([]);
      }),
  );

  effectTest.clocked(
    "a write the person confirmed that fails is the command's failure, not a fall-back",
    () =>
      Effect.gen(function* () {
        for (const bunnyDns of [
          { zone: Option.some(ZONE), record: refusal },
          {
            zone: Option.none<FoundDnsZone>(),
            candidate: Option.some("example.org"),
            offeredZone: refusal,
          },
        ]) {
          const w = world({ bunnyDns });
          const { exit } = yield* ending(branch(true), w);
          expect(failureOf(exit)).toBe(refusal);
          expect(w.captured.lines()).toEqual([]);
          expect(w.memory.calls).toEqual([]);
        }
      }),
  );

  effectTest.clocked(
    "a zone that is not delegated: the nameservers to set and the hint, no certificate asked for, and the caller is done",
    () =>
      Effect.gen(function* () {
        const w = world({
          bunnyDns: {
            zone: Option.some({ ...ZONE, delegated: false }),
            record: "created",
          },
        });
        const { exit } = yield* ending(branch(), w);
        expect(exit).toEqual(Exit.succeed(Option.some(false)));
        expect(w.memory.calls).toEqual([]);
        expect(w.captured.lines()).toEqual([
          { channel: "log", text: "" },
          {
            channel: "warn",
            text: "example.org isn't delegated to bunny.net's nameservers yet.",
          },
          {
            channel: "dim",
            text: "  The record is set, but won't resolve (or get a certificate) until your registrar points at bunny.net.",
          },
          { channel: "log", text: "" },
          { channel: "log", text: "Set these nameservers at your registrar:" },
          { channel: "accent", text: "  kiki.bunny.net" },
          { channel: "accent", text: "  coco.bunny.net" },
          { channel: "log", text: "" },
          {
            channel: "dim",
            text: "Check delegation later with:\n  bunny dns zones ns example.org",
          },
          { channel: "log", text: "Then enable HTTPS once DNS is live:" },
          { channel: "accent", text: `  ${SSL_HINT}` },
        ]);
      }),
  );

  effectTest.clocked(
    "a certificate that does not come after the record is the wait's failure, after its three attempts",
    () =>
      Effect.gen(function* () {
        const w = world({
          bunnyDns: { zone: Option.some(ZONE), record: "created" },
          faults: [{ operation: "issueCertificate", failure: NOT_POINTING }],
        });
        const { exit, at } = yield* ending(branch(), w);
        expect(failureOf(exit)?._tag).toBe("CertificateNotIssuedOnceLive");
        expect(at).toBe(20_000);
      }),
  );
});

describe("the setup flow, where a zone just made cannot take it", () => {
  const setup = (name = NAME, interactive = false) =>
    setupHostname({
      zone: SEEDED_ZONES.alpha,
      name,
      sslHint: SSL_HINT,
      retryHint: "bunny scripts domains add plain.example.org",
      interactive,
      verbose: false,
      linkDirectory: false,
    });

  effectTest.clocked(
    "a name the zone already has is not a failed add: said as already there, and the setup goes on to the CNAME and the hint",
    () =>
      Effect.gen(function* () {
        const w = world({
          faults: [
            {
              operation: "add",
              failure: rejected(400, "The hostname is already registered."),
            },
          ],
        });
        const { exit } = yield* ending(setup(), w);
        expect(exit).toEqual(Exit.succeed(false));
        expect(w.captured.lines()).toEqual([
          {
            channel: "info",
            text: "plain.example.org is already on pull zone 2001; finishing setup.",
          },
          { channel: "log", text: "" },
          {
            channel: "log",
            text: "Point your DNS at bunny.net to activate it:",
          },
          {
            channel: "accent",
            text: `  CNAME  plain.example.org  ->  ${TARGET}`,
          },
          { channel: "log", text: "" },
          { channel: "log", text: "Then enable HTTPS once DNS is live:" },
          { channel: "accent", text: `  ${SSL_HINT}` },
        ]);
      }),
  );

  effectTest.clocked(
    "a zone without a system hostname ends the setup after the added line: no CNAME, no hint, nothing asked, even with someone reading",
    () =>
      Effect.gen(function* () {
        const seed = seededPullZones();
        const w = world({
          zones: new Map(seed).set(
            SEEDED_ZONES.alpha,
            (seed.get(SEEDED_ZONES.alpha) ?? []).filter(
              (hostname) => !hostname.system,
            ),
          ),
        });
        const fresh = domainNamed("fresh.example.net");
        const { exit } = yield* ending(setup(fresh, true), w);
        expect(exit).toEqual(Exit.succeed(false));
        expect(w.captured.lines()).toEqual([
          {
            channel: "success",
            text: "Added fresh.example.net to pull zone 2001.",
          },
        ]);
        expect(w.dnsCalls).toEqual([]);
        expect(w.scripted.asked()).toEqual([]);
      }),
  );
});
