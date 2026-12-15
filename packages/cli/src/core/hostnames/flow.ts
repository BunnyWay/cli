import { Progress } from "@bunny.net/effect-kit";
import {
  addHostname,
  type CertificateNotIssued,
  type DomainName,
  domainNameFrom,
  enableSsl,
  findAttached,
  type HostnameAddedZoneUnread,
  type HostnameNotOnZone,
  PullZoneId,
  type PullZoneNotFound,
} from "@bunny.net/scripting/pullzone";
import { Clock, Data, Effect, Either, Option } from "effect";
import {
  type SharedFailure,
  sharedErrors,
} from "@/core/effect/api-failures.ts";
import {
  type ErrorPresentation,
  messageOf,
  presentedBy,
} from "@/core/effect/define-effect-command.ts";
import { DnsResolver } from "@/core/effect/dns-resolver.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import {
  BunnyDns,
  type BunnyDnsFailed,
  type BunnyDnsRefused,
  bunnyDnsFailedMessage,
  type DnsZoneLinkFailed,
  dnsZoneLinkFailedMessage,
  type FoundDnsZone,
} from "./bunny-dns.ts";
import { reportIssued } from "./https-check.ts";

/** A pull zone id and a hostname the caller has already checked, as the pull-zone context types them. */
export const hostnameTarget = (zone: number, name: string) => ({
  zone: PullZoneId.make(zone),
  name: Option.getOrThrow(domainNameFrom(name)),
});

/**
 * What follows a custom domain being put on a pull zone: the wait for its
 * DNS and the certificate, and the offer to set the record in Bunny DNS.
 */

/** The wait gives up when this much time has passed, checks and attempts included. */
export const DNS_TIMEOUT_MS = 10 * 60 * 1000;
/** Between two looks at DNS. */
export const POLL_INTERVAL_MS = 5_000;
/** How often a certificate is tried though DNS was not seen: after this many looks, then after every this many more. bunny.net's resolvers may see the record before this machine does. */
export const EARLY_ATTEMPT_EVERY = 6;
/** Once DNS is seen, how many times a certificate is asked for. */
export const SSL_ATTEMPTS = 3;
/** Between two of those. */
export const SSL_RETRY_DELAY_MS = 10_000;

/** How two failures a certificate attempt has of its own read, wherever a `domains` command reports them. */
export const certificateErrors = {
  HostnameNotOnZone: (failure: HostnameNotOnZone) => ({
    message: `"${failure.name}" is not on pull zone ${failure.zone}.`,
    hint: "Add it first, then request a certificate.",
  }),
  CertificateNotIssued: (failure: CertificateNotIssued) => ({
    message: `bunny.net accepted the request, but no certificate is active on "${failure.name}" yet.`,
    hint: "Retry in a minute; if it keeps happening, check for a wildcard hostname on another pull zone that overlaps this name.",
  }),
};

/** How a pull zone that is gone reads. */
const pullZoneErrors = {
  PullZoneNotFound: (failure: PullZoneNotFound) => ({
    message: `Pull zone ${failure.zone} not found.`,
    status: 404,
    ...(failure.field === undefined ? {} : { field: failure.field }),
  }),
};

const requestErrors = { ...sharedErrors, ...pullZoneErrors };

/** A failed request in one sentence. */
const failureMessage = (failure: SharedFailure | PullZoneNotFound): string =>
  messageOf(requestErrors, failure);

interface CertificateTarget {
  readonly zone: PullZoneId;
  readonly name: DomainName;
  readonly forceSsl: boolean;
}

/** One attempt at a certificate: the zone is read and the name looked up on it each time, then the certificate, then force SSL. */
const attempt = (target: CertificateTarget) =>
  Effect.flatMap(findAttached(target.zone, target.name), (attached) =>
    enableSsl(attached, target.forceSsl),
  );

/** How an attempt fails. */
export type AttemptFailure = Effect.Effect.Error<ReturnType<typeof attempt>>;

/** An attempt's failure in one sentence, for a command that reports it inside a sentence of its own or as `sslError`. */
export const attemptMessage = (failure: AttemptFailure): string => {
  switch (failure._tag) {
    case "HostnameNotOnZone":
      return certificateErrors.HostnameNotOnZone(failure).message;
    case "CertificateNotIssued":
      return certificateErrors.CertificateNotIssued(failure).message;
    default:
      return failureMessage(failure);
  }
};

/**
 * Whether the wait ends on this failure instead of trying again: a key
 * that is refused, an answer in a form this version of the CLI does not
 * expect, an input the client refuses, a hostname or a zone that is gone.
 * Every other refusal of the API's is what a certificate asked for too
 * early looks like, and is tried again, as are no certificate landing, an
 * API that cannot be reached and JSON that does not parse.
 */
export const stopsTheWait = (failure: AttemptFailure): boolean => {
  switch (failure._tag) {
    case "ApiRejected":
      return failure.status === 401 || failure.status === 403;
    case "CertificateNotIssued":
    case "ApiUnreachable":
    case "ApiGarbled":
      return false;
    default:
      return true;
  }
};

/** Ten minutes passed and DNS was never seen pointing at bunny.net, nor a certificate issued. */
export class DnsNotPropagated extends Data.TaggedError("DnsNotPropagated")<{
  readonly name: string;
  readonly sslHint: string;
}> {}

/** DNS points at bunny.net and the certificate was still not issued after every attempt. `reason` is the last attempt's failure. */
export class CertificateNotIssuedOnceLive extends Data.TaggedError(
  "CertificateNotIssuedOnceLive",
)<{
  readonly reason: string;
  readonly sslHint: string;
}> {}

/** How the wait's two endings without a certificate read. */
export const waitErrors = {
  DnsNotPropagated: (failure: DnsNotPropagated) => ({
    message: `DNS for ${failure.name} hasn't propagated yet (gave up after 10 minutes).`,
    hint: `Once it's live, run: ${failure.sslHint}`,
  }),
  CertificateNotIssuedOnceLive: (failure: CertificateNotIssuedOnceLive) => ({
    message: `DNS is live, but the certificate couldn't be issued: ${failure.reason}`,
    hint: `Try again in a minute: ${failure.sslHint}`,
  }),
};

const formatElapsed = (ms: number): string => {
  const seconds = Math.round(ms / 1000);
  return seconds >= 60
    ? `${Math.floor(seconds / 60)}m ${seconds % 60}s`
    : `${seconds}s`;
};

export interface WaitInput extends CertificateTarget {
  /** The zone's system hostname, which the domain's CNAME should point at. */
  readonly cnameTarget: string;
  /** The command to run later for the certificate, shown when the wait is declined or gives up. */
  readonly sslHint: string;
}

/**
 * Waits for the domain's DNS to point at bunny.net, then has the
 * certificate issued. DNS is looked at every five seconds for ten minutes;
 * now and then a certificate is tried without DNS being seen. Once DNS is
 * seen, three attempts ten seconds apart. With `dnsAlreadyLive` nothing is
 * looked at and the three attempts start at once.
 *
 * It succeeds when a certificate was issued, and says nothing itself.
 */
export const waitForCertificate = (
  input: WaitInput & { readonly dnsAlreadyLive: boolean },
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const progress = yield* Progress;
      const resolver = yield* DnsResolver;
      const waitText = `Waiting for DNS (${input.name} → ${input.cnameTarget})...`;
      const step = yield* progress.start(
        input.dnsAlreadyLive ? "Requesting free SSL certificate..." : waitText,
      );
      const tryIssue = Effect.either(attempt(input));
      const startedAt = yield* Clock.currentTimeMillis;
      const elapsed = Effect.map(
        Clock.currentTimeMillis,
        (now) => now - startedAt,
      );

      let dnsLive = input.dnsAlreadyLive;
      let issued = false;
      // The deadline is tested before each look: a look or an attempt that starts in time runs to its end.
      for (
        let tick = 0;
        !dnsLive && (yield* elapsed) < DNS_TIMEOUT_MS;
        tick++
      ) {
        if (yield* resolver.pointsAt(input.name, input.cnameTarget)) {
          dnsLive = true;
          break;
        }
        if (tick > 0 && tick % EARLY_ATTEMPT_EVERY === 0) {
          const tried = yield* tryIssue;
          if (Either.isRight(tried)) {
            issued = true;
            break;
          }
          if (stopsTheWait(tried.left)) return yield* Effect.fail(tried.left);
        }
        yield* step.relabel(`${waitText} ${formatElapsed(yield* elapsed)}`);
        yield* Effect.sleep(POLL_INTERVAL_MS);
      }

      if (issued) return;
      if (!dnsLive) {
        return yield* Effect.fail(
          new DnsNotPropagated({ name: input.name, sslHint: input.sslHint }),
        );
      }

      yield* step.relabel("DNS is live. Requesting free SSL certificate...");
      for (let made = 1; ; made++) {
        const tried = yield* tryIssue;
        if (Either.isRight(tried)) return;
        if (stopsTheWait(tried.left)) return yield* Effect.fail(tried.left);
        if (made === SSL_ATTEMPTS) {
          return yield* Effect.fail(
            new CertificateNotIssuedOnceLive({
              reason: attemptMessage(tried.left),
              sslHint: input.sslHint,
            }),
          );
        }
        yield* step.relabel(
          `Certificate not ready yet (attempt ${made}/${SSL_ATTEMPTS}) — retrying...`,
        );
        yield* Effect.sleep(SSL_RETRY_DELAY_MS);
      }
    }),
  );

/** The command to run for the certificate once DNS is live. */
export const printSslHint = (sslHint: string) =>
  Effect.gen(function* () {
    const output = yield* Output;
    yield* output.log("Then enable HTTPS once DNS is live:");
    yield* output.accent(`  ${sslHint}`);
  });

/**
 * Offers to wait for DNS and finish HTTPS in one go, and does it. True
 * when a certificate was issued; false when the person declined, after the
 * hint. `assumeYes` starts the wait unasked (`--wait`); `dnsAlreadyLive`
 * also skips the look at DNS; `json` keeps the summary off the output.
 */
export const offerWaitThenSsl = (
  input: WaitInput & {
    readonly assumeYes?: boolean;
    readonly dnsAlreadyLive?: boolean;
    readonly json?: boolean;
  },
) =>
  Effect.gen(function* () {
    const output = yield* Output;
    const dnsAlreadyLive = input.dnsAlreadyLive === true;
    const wait =
      dnsAlreadyLive ||
      input.assumeYes === true ||
      (yield* Effect.flatMap(Prompt, (prompt) =>
        prompt.offer({
          message: "Wait for DNS and enable HTTPS now?",
          initial: true,
        }),
      ));
    if (!wait) {
      yield* printSslHint(input.sslHint);
      return false;
    }
    if (!dnsAlreadyLive) {
      yield* output.dim(
        "  Checking every 5s — Ctrl+C to stop and finish later.",
      );
    }
    yield* waitForCertificate({ ...input, dnsAlreadyLive });
    if (input.json !== true) {
      yield* output.success("DNS is live.");
      yield* reportIssued(input.name, input.forceSsl);
    }
    return true;
  });

/**
 * When the domain is on Bunny DNS, offers to point a record at the pull
 * zone and then has the certificate issued, with no wait for DNS: the
 * record is live on bunny.net's nameservers at once.
 *
 * None means "go on with the CNAME instructions": the domain is not on
 * Bunny DNS, looking for it failed, or the person declined the zone or
 * the record.
 * Otherwise whether a certificate was issued, and the caller is done.
 *
 * Only looking for the zone falls back. Once the person has confirmed a
 * write, its failure is the command's, not a reason to print a CNAME.
 */
export const offerBunnyDnsThenSsl = (
  input: WaitInput & {
    readonly verbose: boolean;
    /** Link the working directory to the zone as soon as one is found, before the record is offered. */
    readonly linkDirectory?: boolean;
  },
) =>
  Effect.gen(function* () {
    const output = yield* Output;
    const dns = yield* BunnyDns;
    const looked = yield* Effect.either(
      Effect.gen(function* () {
        const zone = yield* dns.findZone(input.name);
        if (Option.isSome(zone)) {
          return { zone, candidate: Option.none<string>() };
        }
        const candidate = yield* Progress.step("Checking nameservers...")(
          dns.findDelegatedCandidate(input.name),
        );
        return { zone, candidate };
      }),
    );
    if (Either.isLeft(looked)) {
      if (input.verbose) {
        yield* output.dim(`  Bunny DNS check skipped: ${looked.left.reason}`);
      }
      return Option.none<boolean>();
    }
    const zone = Option.isSome(looked.right.zone)
      ? looked.right.zone
      : Option.isSome(looked.right.candidate)
        ? yield* dns.offerZone({
            hostname: input.name,
            domain: looked.right.candidate.value,
          })
        : Option.none<FoundDnsZone>();
    if (Option.isNone(zone)) return Option.none<boolean>();

    if (input.linkDirectory === true) yield* dns.linkDirectory(zone.value);

    const record = yield* dns.offerRecord({
      hostname: input.name,
      pullZone: input.zone,
      zone: zone.value,
    });
    if (record === "declined") return Option.none<boolean>();

    // A zone that is not delegated serves its record to nobody yet: no wait that could only time out.
    if (!zone.value.delegated) {
      yield* output.log();
      yield* output.warn(
        `${zone.value.domain} isn't delegated to bunny.net's nameservers yet.`,
      );
      yield* output.dim(
        "  The record is set, but won't resolve (or get a certificate) until your registrar points at bunny.net.",
      );
      yield* output.log();
      yield* output.log("Set these nameservers at your registrar:");
      for (const nameserver of zone.value.nameservers) {
        yield* output.accent(`  ${nameserver}`);
      }
      yield* output.log();
      yield* output.dim(
        `Check delegation later with:\n  bunny dns zones ns ${zone.value.domain}`,
      );
      yield* printSslHint(input.sslHint);
      return Option.some(false);
    }

    yield* output.log();
    return Option.some(
      yield* offerWaitThenSsl({ ...input, dnsAlreadyLive: true }),
    );
  });

/** How the setup flow, the wait or the Bunny DNS branch can fail once the name is on the zone. */
export type SetupFailure = Effect.Effect.Error<
  ReturnType<typeof offerBunnyDnsThenSsl>
>;

/** How the setup's own failures read, beside the ones every family shares, for a command that lets one through: the wait's, a certificate attempt's and a Bunny DNS write's. */
export const hostnameErrors = {
  ...pullZoneErrors,
  ...certificateErrors,
  ...waitErrors,
  BunnyDnsRefused: (failure: BunnyDnsRefused) => ({
    message: failure.message,
    hint: failure.hint,
  }),
  // A thrown exception on the old stack, which exits 2; the exit code stays.
  BunnyDnsFailed: (failure: BunnyDnsFailed) => ({
    message: bunnyDnsFailedMessage(failure),
    unexpected: true as const,
  }),
  DnsZoneLinkFailed: (failure: DnsZoneLinkFailed) => ({
    message: dnsZoneLinkFailedMessage(failure),
    unexpected: true as const,
  }),
};

/** A failure of the setup as a command would present it: its sentence and hint. */
export const setupFailurePresentation = (
  failure: SetupFailure,
): ErrorPresentation =>
  presentedBy({ ...sharedErrors, ...hostnameErrors }, failure);

/** A failure of the setup in one sentence, for the command that reports it as a warning and goes on. */
export const setupFailureMessage = (failure: SetupFailure): string =>
  setupFailurePresentation(failure).message;

/** A name that is on the zone, and whose zone could not be read afterwards, in one sentence: the same in the setup's warning and in a document. */
export const addedButUnreadMessage = (
  failure: HostnameAddedZoneUnread,
): string =>
  `Added ${failure.name} to pull zone ${failure.zone}, but couldn't read the zone afterwards: ${failureMessage(failure.cause)}`;

/**
 * The custom-domain setup of a resource just created (a script, a site, a
 * storage zone): puts the name on its pull zone, then wires up DNS and a
 * certificate. It is not
 * `domains add`: a failed add is a warning and ends the setup, the CNAME
 * line is written with `->`, and without a terminal it prints the hint and
 * stops.
 *
 * True when a certificate was issued. What fails after the add (the wait,
 * a Bunny DNS write) fails this effect: the caller turns it into its own
 * warning.
 */
export const setupHostname = (input: {
  readonly zone: PullZoneId;
  readonly name: DomainName;
  /** The command to run later for the certificate. */
  readonly sslHint: string;
  /** The command to run again when the add fails. */
  readonly retryHint: string;
  /** Someone reads the output: Bunny DNS is looked at and the wait is offered. */
  readonly interactive: boolean;
  readonly verbose: boolean;
  /** Link the working directory to the Bunny DNS zone, when one is found. */
  readonly linkDirectory: boolean;
}) =>
  Effect.gen(function* () {
    const output = yield* Output;
    const added = yield* Effect.either(
      Progress.step(`Adding ${input.name}...`)(
        addHostname(input.zone, input.name),
      ),
    );
    if (Either.isLeft(added)) {
      const failure = added.left;
      // The name is on the zone when only the read after the add failed: said as that, not as an add that failed.
      yield* output.warn(
        failure._tag === "HostnameAddedZoneUnread"
          ? addedButUnreadMessage(failure)
          : `Couldn't add ${input.name}: ${failureMessage(failure)}`,
      );
      yield* output.dim(`  Retry: ${input.retryHint}`);
      return false;
    }
    if (added.right.alreadyAttached) {
      yield* output.info(
        `${input.name} is already on pull zone ${input.zone}; finishing setup.`,
      );
    } else {
      yield* output.success(`Added ${input.name} to pull zone ${input.zone}.`);
    }
    if (Option.isNone(added.right.cnameTarget)) return false;

    const wait = {
      zone: input.zone,
      name: input.name,
      forceSsl: true,
      sslHint: input.sslHint,
      cnameTarget: added.right.cnameTarget.value,
    };
    if (input.interactive) {
      const viaBunnyDns = yield* offerBunnyDnsThenSsl({
        ...wait,
        verbose: input.verbose,
        linkDirectory: input.linkDirectory,
      });
      if (Option.isSome(viaBunnyDns)) return viaBunnyDns.value;
    }

    yield* output.log();
    yield* output.log("Point your DNS at bunny.net to activate it:");
    yield* output.accent(`  CNAME  ${input.name}  ->  ${wait.cnameTarget}`);
    yield* output.log();

    if (!input.interactive) {
      yield* printSslHint(input.sslHint);
      return false;
    }
    return yield* offerWaitThenSsl(wait);
  });
