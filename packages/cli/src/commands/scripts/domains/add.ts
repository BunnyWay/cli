import { Progress } from "@bunny.net/effect-kit";
import {
  addHostname,
  enableSsl,
  type HostnameAddedZoneUnread,
  HostnameNotOnZone,
} from "@bunny.net/scripting/pullzone";
import { Data, Effect, Either, Option } from "effect";
import { failurePresentation, scripts } from "@/commands/scripts/define.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { Interactivity } from "@/core/effect/interactivity.ts";
import { Output } from "@/core/effect/output.ts";
import {
  type BunnyDnsFailed,
  type BunnyDnsRefused,
  bunnyDnsFailedMessage,
  type DnsZoneLinkFailed,
  dnsZoneLinkFailedMessage,
} from "@/core/hostnames/bunny-dns.ts";
import {
  type AttemptFailure,
  attemptMessage,
  certificateErrors,
  offerBunnyDnsThenSsl,
  offerWaitThenSsl,
  printSslHint,
  waitErrors,
} from "@/core/hostnames/flow.ts";
import { reportIssued } from "@/core/hostnames/https-check.ts";
import type { GlobalArgs } from "@/core/types.ts";
import { toLeaf } from "@/root/native.ts";
import {
  type DomainTargetArgs,
  domainGiven,
  TARGET_FLAGS,
  TARGET_POSITIONALS,
  targetErrors,
  targetSuffix,
  targetZone,
} from "./target.ts";

const COMMAND = "add <domain> [id]";
const DESCRIPTION = "Add a custom domain to a pull zone.";

const ARG_DOMAIN = "domain";
const ARG_DOMAIN_DESCRIPTION = "Custom domain to add (e.g. shop.example.com)";
const ARG_SSL = "ssl";
const ARG_SSL_DESCRIPTION =
  "Issue a free SSL certificate now and force HTTPS (requires DNS to already point at bunny.net)";
const ARG_FORCE_SSL = "force-ssl";
const ARG_FORCE_SSL_DESCRIPTION =
  "Force HTTP→HTTPS when issuing SSL (default: true). Use --no-force-ssl to keep HTTP.";
const ARG_WAIT = "wait";
const ARG_WAIT_DESCRIPTION =
  "Wait for DNS to point at bunny.net (up to 10 minutes), then issue SSL automatically";

export interface AddArgs extends DomainTargetArgs {
  [ARG_DOMAIN]: string;
  [ARG_SSL]?: boolean;
  [ARG_FORCE_SSL]?: boolean;
  [ARG_WAIT]?: boolean;
}

/** `--ssl` was given, the certificate was not issued, and nothing offers to wait for it: the domain is on the zone, the command fails. */
export class CertificateNotIssuedYet extends Data.TaggedError(
  "CertificateNotIssuedYet",
)<{
  readonly name: string;
  readonly reason: string;
  readonly sslHint: string;
}> {}

/** What `domains add` leaves: the document `--output json` prints, and whether a certificate that was wanted is missing. */
export interface AddResult {
  readonly document: {
    readonly hostname: string;
    readonly pullZoneId: number;
    readonly cnameTarget: string | null;
    readonly ssl: boolean;
    readonly forceSSL: boolean;
    readonly sslError: string | null;
  };
  readonly exitCode: 0 | 1;
}

/**
 * `domains add`, as a function a test can run on in-memory ports and
 * scripted services.
 *
 * The name is put on the zone first, and everything after that is about
 * its certificate: asked for at once with `--ssl`, waited for with
 * `--wait` or when a person at the terminal accepts the offer, or left to
 * a later `domains ssl`, whose command line is printed. A failed
 * certificate does not undo the add.
 */
export const runAdd = (
  args: AddArgs & Pick<GlobalArgs, "output" | "verbose">,
) =>
  Effect.gen(function* () {
    const name = yield* domainGiven(args[ARG_DOMAIN]);
    const wantSsl = args[ARG_SSL] === true;
    const forceSsl = args[ARG_FORCE_SSL] !== false;
    const wait = args[ARG_WAIT] === true;
    const json = args.output === "json";

    const output = yield* Output;
    const interactive = yield* Effect.flatMap(Interactivity, (interactivity) =>
      interactivity.canPrompt(args.output),
    );
    const { zone } = yield* targetZone(args);

    const added = yield* Progress.step(`Adding ${name}...`)(
      addHostname(zone, name),
    );
    const cnameTarget = Option.getOrUndefined(added.cnameTarget);

    let issued = false;
    let sslError: string | undefined;
    if (wantSsl) {
      // A listing that does not show the name just added is reported as `domains ssl` would report it, and no certificate is asked for.
      const tried = yield* Progress.step("Requesting free SSL certificate...")(
        Effect.either(
          Option.isNone(added.attached)
            ? Effect.fail<AttemptFailure>(new HostnameNotOnZone({ zone, name }))
            : enableSsl(added.attached.value, forceSsl),
        ),
      );
      if (Either.isRight(tried)) issued = true;
      else sslError = attemptMessage(tried.left);
    }

    const sslHint = `bunny scripts domains ssl ${name}${targetSuffix(args)}`;
    /** What the wait and the Bunny DNS branch are given; there is neither without a CNAME target. */
    const waitFor = (target: string) => ({
      zone,
      name,
      forceSsl,
      sslHint,
      cnameTarget: target,
    });
    const document = (): AddResult["document"] => ({
      hostname: name,
      pullZoneId: zone,
      cnameTarget: cnameTarget ?? null,
      ssl: issued,
      forceSSL: issued && forceSsl,
      sslError: sslError ?? null,
    });
    /** In text mode a certificate that is missing is said in words, or is the command's error. */
    const done = (): AddResult => ({ document: document(), exitCode: 0 });

    if (json) {
      // With --wait the document says how the wait ended; nobody is asked anything.
      if (cnameTarget !== undefined && wait && !issued) {
        const waited = yield* Effect.either(
          offerWaitThenSsl({
            ...waitFor(cnameTarget),
            assumeYes: true,
            json: true,
          }),
        );
        if (Either.isRight(waited)) {
          issued = waited.right;
          if (issued) sslError = undefined;
        } else {
          sslError = waitFailureMessage(waited.left);
        }
      }
      // The add itself worked: the exit code says whether a certificate that was asked for is there.
      const wanted = wantSsl || (wait && cnameTarget !== undefined);
      const exitCode = wanted && !issued ? 1 : 0;
      return { document: document(), exitCode } satisfies AddResult;
    }

    if (added.alreadyAttached) {
      yield* output.info(
        `${name} is already on pull zone ${zone}; finishing setup.`,
      );
    } else {
      yield* output.success(`Added ${name} to pull zone ${zone}.`);
    }

    if (issued) {
      yield* output.log();
      yield* reportIssued(name, forceSsl);
      return done();
    }

    const offerWait = cnameTarget !== undefined && (wait || interactive);
    if (sslError !== undefined && offerWait) {
      yield* output.warn(`Couldn't issue a certificate yet: ${sslError}`);
      yield* output.dim("  This is normal until DNS propagates.");
    }

    // A domain on Bunny DNS can have its record set here, and its certificate at once.
    if (cnameTarget !== undefined && interactive) {
      const viaBunnyDns = yield* offerBunnyDnsThenSsl({
        ...waitFor(cnameTarget),
        verbose: args.verbose,
      });
      if (Option.isSome(viaBunnyDns)) {
        issued = viaBunnyDns.value;
        if (issued) sslError = undefined;
        return done();
      }
    }

    if (cnameTarget !== undefined) {
      yield* output.log();
      yield* output.log("Point your DNS at bunny.net to activate it:");
      yield* output.accent(`  CNAME  ${name}  →  ${cnameTarget}`);
    }
    yield* output.log();

    if (cnameTarget !== undefined && offerWait) {
      issued = yield* offerWaitThenSsl({
        ...waitFor(cnameTarget),
        assumeYes: wait,
      });
      if (issued) sslError = undefined;
      return done();
    }

    if (sslError !== undefined) {
      return yield* Effect.fail(
        new CertificateNotIssuedYet({ name, reason: sslError, sslHint }),
      );
    }
    yield* printSslHint(sslHint);
    return done();
  });

type WaitFailure = Effect.Effect.Error<ReturnType<typeof offerWaitThenSsl>>;

/** How a wait that ended without a certificate reads as `sslError`: the wait's own two sentences, else the sentence of the failure that stopped it. */
const waitFailureMessage = (failure: WaitFailure): string => {
  switch (failure._tag) {
    case "DnsNotPropagated":
      return waitErrors.DnsNotPropagated(failure).message;
    case "CertificateNotIssuedOnceLive":
      return waitErrors.CertificateNotIssuedOnceLive(failure).message;
    default:
      return attemptMessage(failure);
  }
};

/** How the failures of `domains add` read, beside the family's. */
export const addErrors = {
  ...targetErrors,
  ...certificateErrors,
  ...waitErrors,
  CertificateNotIssuedYet: (failure: CertificateNotIssuedYet) => ({
    message: `Couldn't issue a certificate for ${failure.name} yet: ${failure.reason}`,
    hint: `This is normal until DNS propagates. Once it's live, run: ${failure.sslHint}`,
  }),
  // The read's own failure, as every command words it, and one thing more: the add before it worked.
  HostnameAddedZoneUnread: (failure: HostnameAddedZoneUnread) => {
    const read = failurePresentation(failure.cause);
    const added = `${failure.name} was added to pull zone ${failure.zone} before this error.`;
    return {
      ...read,
      hint: read.hint === undefined ? added : `${added} ${read.hint}`,
    };
  },
  // Not reached: `domains add` never links the directory to a DNS zone. Worded for the table to be whole.
  DnsZoneLinkFailed: (failure: DnsZoneLinkFailed) => ({
    message: dnsZoneLinkFailedMessage(failure),
    unexpected: true as const,
  }),
  BunnyDnsRefused: (failure: BunnyDnsRefused) => ({
    message: failure.message,
    hint: failure.hint,
  }),
  // A thrown exception on the old stack, which exits 2; the exit code stays.
  BunnyDnsFailed: (failure: BunnyDnsFailed) => ({
    message: bunnyDnsFailedMessage(failure),
    unexpected: true as const,
  }),
};

/**
 * Add a custom domain to an Edge Script's pull zone, and optionally have
 * its certificate issued: now with `--ssl`, or once DNS points at
 * bunny.net with `--wait`.
 *
 * @example
 * ```bash
 * bunny scripts domains add shop.example.com
 * bunny scripts domains add shop.example.com --wait
 * ```
 */
export const scriptsDomainsAddLeaf = toLeaf(
  scripts.nativeFlow<AddArgs>()({
    command: COMMAND,
    describe: DESCRIPTION,
    examples: [
      ["$0 scripts domains add shop.example.com", "Add a domain (no SSL)"],
      [
        "$0 scripts domains add shop.example.com --ssl",
        "Add and request SSL now",
      ],
      [
        "$0 scripts domains add shop.example.com --wait",
        "Add, wait for DNS, then enable HTTPS",
      ],
      [
        "$0 scripts domains add shop.example.com 12345",
        "Target an explicit id",
      ],
    ],

    run: runAdd,

    json: (result) => result.document,
    exitCode: (result) => result.exitCode,

    errors: addErrors,
  }),
  {
    positionals: {
      [ARG_DOMAIN]: {
        ...positional.string(ARG_DOMAIN, ARG_DOMAIN_DESCRIPTION),
        required: true,
      },
      ...TARGET_POSITIONALS,
    },
    flags: {
      [ARG_SSL]: flag.boolean(ARG_SSL, ARG_SSL_DESCRIPTION),
      [ARG_FORCE_SSL]: {
        ...flag.boolean(ARG_FORCE_SSL, ARG_FORCE_SSL_DESCRIPTION),
        default: true,
      },
      [ARG_WAIT]: flag.boolean(ARG_WAIT, ARG_WAIT_DESCRIPTION),
      ...TARGET_FLAGS,
    },
  },
);
