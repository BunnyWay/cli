import { Progress } from "@bunny.net/effect-kit";
import {
  type DomainName,
  enableSsl,
  findAttached,
  type PullZoneId,
} from "@bunny.net/scripting/pullzone";
import { Data, Effect } from "effect";
import { failureMessage, scripts } from "@/commands/scripts/family.ts";
import { Output } from "@/core/effect/output.ts";
import { checkHttps, issuedLine } from "./https-check.ts";
import {
  type DomainTargetArgs,
  domainGiven,
  domainTargetBuilder,
  targetErrors,
  targetZone,
} from "./target.ts";

const COMMAND = "ssl <domain> [id]";
const DESCRIPTION = "Request a free SSL certificate for a custom domain.";

const ARG_DOMAIN = "domain";
const ARG_DOMAIN_DESCRIPTION =
  "Custom domain to secure (e.g. shop.example.com)";
const ARG_FORCE_SSL = "force-ssl";
const ARG_FORCE_SSL_DESCRIPTION =
  "Force HTTP→HTTPS after issuing the certificate (default: true). Use --no-force-ssl to keep HTTP.";

interface SslArgs extends DomainTargetArgs {
  [ARG_DOMAIN]: string;
  [ARG_FORCE_SSL]?: boolean;
}

/**
 * The certificate step got no answer it could read as the API's: the API
 * was not reached, or it sent JSON that does not parse. `reason` is the
 * family's sentence for that failure.
 */
class CertificateStepFailed extends Data.TaggedError("CertificateStepFailed")<{
  readonly name: string;
  readonly reason: string;
}> {}

/** The two failures of the certificate step that are not an answer of the API's, as the family's wording takes them. */
type NoAnswer = Extract<
  Parameters<typeof failureMessage>[0],
  { readonly _tag: "ApiUnreachable" | "ApiGarbled" }
>;

/**
 * Rewords two failures of the certificate step as `Couldn't issue a
 * certificate…`, with the DNS hint and exit 1, since their usual cause is
 * DNS that does not point at bunny.net yet: an API that was not reached,
 * and a success status whose JSON body does not parse (over HTTP, only the
 * zone's read).
 *
 * Left as the family words them: an error status whose body does not
 * parse, which is the API's refusal and keeps its `status`
 * (`domains-ssl/certificate-400-broken-json`); a success status whose
 * body is not JSON at all, a proxy's page on the zone's read
 * (`domains-ssl/zone-read-text-json`); and a write answered 2xx with text
 * or JSON cut short, which the adapter reports as `ApiDrift`.
 * The old command reworded that last case too;
 * `domains-ssl/certificate-broken-json` and `force-ssl-broken-json` hold
 * the new wording.
 */
const wrapped = (name: string) => (failure: NoAnswer) =>
  failure._tag === "ApiGarbled" &&
  (failure.status >= 300 || !/json/i.test(failure.contentType))
    ? Effect.fail(failure)
    : Effect.fail(
        new CertificateStepFailed({ name, reason: failureMessage(failure) }),
      );

/**
 * The certificate step: the zone read that finds the hostname, the
 * certificate, force SSL. The wrap covers these requests and no other: the
 * script's read, before them, fails as on every command.
 */
export const certificateStep = (input: {
  readonly zone: PullZoneId;
  readonly name: DomainName;
  readonly forceSsl: boolean;
}) =>
  Progress.step("Requesting free SSL certificate...")(
    Effect.flatMap(findAttached(input.zone, input.name), (attached) =>
      enableSsl(attached, input.forceSsl),
    ),
  ).pipe(
    Effect.catchTags({
      ApiUnreachable: wrapped(input.name),
      ApiGarbled: wrapped(input.name),
    }),
    Effect.as(input),
  );

/**
 * Request a free certificate for a custom domain of an Edge Script's pull
 * zone, then set whether it forces HTTPS. The zone is read first: a domain
 * that is not on it is refused, since the certificate request is keyed by
 * the hostname alone, across the account.
 *
 * @example
 * ```bash
 * bunny scripts domains ssl shop.example.com
 * bunny scripts domains ssl shop.example.com --no-force-ssl
 * ```
 */
export const scriptsDomainsSslCommand = scripts.staged<SslArgs>()({
  command: COMMAND,
  describe: DESCRIPTION,
  examples: [
    [
      "$0 scripts domains ssl shop.example.com",
      "Issue a free certificate and force HTTPS",
    ],
    [
      "$0 scripts domains ssl shop.example.com --no-force-ssl",
      "Issue without forcing HTTPS",
    ],
  ],

  builder: (yargs) =>
    domainTargetBuilder(
      yargs
        .positional(ARG_DOMAIN, {
          type: "string",
          describe: ARG_DOMAIN_DESCRIPTION,
          demandOption: true,
        })
        .option(ARG_FORCE_SSL, {
          type: "boolean",
          default: true,
          describe: ARG_FORCE_SSL_DESCRIPTION,
        }),
    ),

  prepare: (args) =>
    Effect.gen(function* () {
      const name = yield* domainGiven(args[ARG_DOMAIN]);
      const { zone } = yield* targetZone(args);
      return { zone, name, forceSsl: args[ARG_FORCE_SSL] !== false };
    }),

  program: certificateStep,

  render: ({ name, forceSsl }) =>
    Effect.flatMap(Output, (output) =>
      output.success(issuedLine(name, forceSsl)),
    ),

  json: ({ zone, name, forceSsl }) => ({
    hostname: name,
    pullZoneId: zone,
    ssl: true,
    forceSSL: forceSsl,
  }),

  // In text only: under JSON nothing is probed.
  after: ({ name }) => checkHttps(name),

  errors: {
    ...targetErrors,
    HostnameNotOnZone: (failure) => ({
      message: `"${failure.name}" is not on pull zone ${failure.zone}.`,
      hint: "Add it first, then request a certificate.",
    }),
    CertificateNotIssued: (failure) => ({
      message: `bunny.net accepted the request, but no certificate is active on "${failure.name}" yet.`,
      hint: "Retry in a minute; if it keeps happening, check for a wildcard hostname on another pull zone that overlaps this name.",
    }),
    CertificateStepFailed: (failure) => ({
      message: `Couldn't issue a certificate for ${failure.name}: ${failure.reason}`,
      hint: "Make sure the domain's DNS points at bunny.net, then try again.",
    }),
  },
});
