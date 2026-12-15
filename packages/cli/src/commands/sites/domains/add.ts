import { Effect } from "effect";
import { canPrompt, refuse, sites, step } from "@/commands/sites/runtime.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { errorMessage } from "@/core/errors.ts";
import {
  addHostname,
  enableSsl,
  offerBunnyDnsThenSsl,
  offerDnsWaitAndSsl,
  printSslHint,
  reportIssuedCertificate,
} from "@/core/hostnames/index.ts";
import { toLeaf } from "@/root/native.ts";
import {
  type DomainTargetArgs,
  domainGiven,
  domainSitePositional,
  recordSiteDomain,
  siteSuffix,
  targetSite,
} from "./index.ts";

interface AddArgs extends DomainTargetArgs {
  domain?: string;
  ssl?: boolean;
  forceSsl?: boolean;
  wait?: boolean;
}

interface AddResult {
  readonly hostname: string;
  readonly pullZoneId: number;
  readonly cnameTarget: string | null;
  readonly ssl: boolean;
  readonly forceSSL: boolean;
  readonly sslError: string | null;
  /** Under JSON: a certificate was asked for (--ssl, or --wait with a CNAME target) and not issued. */
  readonly sslMissing: boolean;
}

export const sitesDomainsAddLeaf = toLeaf(
  sites.nativeFlow<AddArgs>()({
    command: "add <domain> [site]",
    describe: "Add a custom domain to a pull zone.",
    examples: [
      ["$0 sites domains add shop.example.com", "Add a domain (no SSL)"],
      [
        "$0 sites domains add shop.example.com --ssl",
        "Add and request SSL now",
      ],
      [
        "$0 sites domains add shop.example.com --wait",
        "Add, wait for DNS, then enable HTTPS",
      ],
      [
        "$0 sites domains add shop.example.com 12345",
        "Target an explicit site",
      ],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const hostname = yield* domainGiven(args.domain);
        const requestSsl = args.ssl === true;
        const force = args.forceSsl !== false;
        const json = args.output === "json";
        const interactive = yield* canPrompt(args.output);
        const output = yield* Output;

        const { site, coreClient, pullZoneId } = yield* targetSite(args);

        const { hostnames, cnameTarget, alreadyAttached } = yield* step(
          `Adding ${hostname}...`,
          () => addHostname(coreClient, pullZoneId, hostname),
        );

        // The hostname is attached at this point, so the site's bookkeeping runs even when the DNS/SSL flow below fails or returns early.
        const onAdded = Effect.gen(function* () {
          // A wildcard is never a site's production URL.
          if (hostname.startsWith("*.")) return;
          // The first custom domain becomes the site's production URL.
          if (!site.state.domain) {
            yield* Effect.promise(() => recordSiteDomain(site, hostname));
          }
          // A domain on a site with nothing published serves the no-deploys page; say so instead of letting the first visit read as breakage.
          if (!json && site.state.current === undefined) {
            yield* output.dim(
              "  Nothing is published yet, so this domain serves a 404: publish with `bunny sites deploy`.",
            );
          }
        });

        const flow = Effect.gen(function* () {
          let sslIssued = false;
          let sslError: string | undefined;
          if (requestSsl) {
            const attempt = yield* step(
              "Requesting free SSL certificate...",
              () =>
                enableSsl(coreClient, pullZoneId, hostname, force, hostnames)
                  .then(() => undefined)
                  .catch((err: unknown) => errorMessage(err)),
            );
            if (attempt === undefined) sslIssued = true;
            else sslError = attempt;
          }

          const sslHint = `bunny sites domains ssl ${hostname}${siteSuffix(args)}`;
          // A requested certificate that failed to issue is a command error, like `ssl`.
          const sslFailed = requestSsl && sslError != null;

          const result = (): AddResult => ({
            hostname,
            pullZoneId,
            cnameTarget: cnameTarget ?? null,
            ssl: sslIssued,
            forceSSL: sslIssued && force,
            sslError: sslError ?? null,
            sslMissing:
              json &&
              (requestSsl || (args.wait === true && cnameTarget != null)) &&
              !sslIssued,
          });

          if (json) {
            // With --wait, finish the DNS/SSL flow first so the JSON reflects the real certificate outcome.
            if (cnameTarget && args.wait === true && !sslIssued) {
              const waited = yield* fromLegacy(() =>
                offerDnsWaitAndSsl({
                  coreClient,
                  pullZoneId,
                  hostname,
                  cnameTarget,
                  forceSsl: force,
                  sslHint,
                  assumeYes: true,
                  json: true,
                }),
              ).pipe(
                Effect.map((issued) => ({ issued, error: undefined })),
                Effect.catchAll((failure) =>
                  Effect.succeed({ issued: false, error: failure.message }),
                ),
                Effect.catchAllDefect((defect) =>
                  Effect.succeed({
                    issued: false,
                    error: errorMessage(defect),
                  }),
                ),
              );
              sslIssued = waited.issued;
              if (waited.issued) sslError = undefined;
              else if (waited.error !== undefined) sslError = waited.error;
            }
            return result();
          }

          if (alreadyAttached) {
            yield* output.info(
              `${hostname} is already on pull zone ${pullZoneId}; finishing setup.`,
            );
          } else {
            yield* output.success(
              `Added ${hostname} to pull zone ${pullZoneId}.`,
            );
          }

          if (sslIssued) {
            yield* output.log();
            yield* fromLegacy(() => reportIssuedCertificate(hostname, force));
            return result();
          }

          // Offer to wait for DNS and finish HTTPS in one go (or just do it with --wait).
          const offerWait =
            cnameTarget != null && (args.wait === true || interactive);

          if (sslFailed && offerWait) {
            yield* output.warn(`Couldn't issue a certificate yet: ${sslError}`);
            yield* output.dim("  This is normal until DNS propagates.");
          }

          // If the domain is on Bunny DNS, offer to add the record (prompted) so SSL can issue right away.
          if (cnameTarget && interactive) {
            const issued = yield* fromLegacy(() =>
              offerBunnyDnsThenSsl({
                coreClient,
                hostname,
                pullZoneId,
                cnameTarget,
                forceSsl: force,
                sslHint,
                verbose: args.verbose,
              }),
            );
            if (issued !== null) return result();
          }

          if (cnameTarget) {
            yield* output.log();
            yield* output.log("Point your DNS at bunny.net to activate it:");
            yield* output.accent(`  CNAME  ${hostname}  →  ${cnameTarget}`);
          }
          yield* output.log();

          if (cnameTarget && offerWait) {
            yield* fromLegacy(() =>
              offerDnsWaitAndSsl({
                coreClient,
                pullZoneId,
                hostname,
                cnameTarget,
                forceSsl: force,
                sslHint,
                assumeYes: args.wait === true,
              }),
            );
            return result();
          }

          if (sslFailed) {
            return yield* refuse(
              `Couldn't issue a certificate for ${hostname} yet: ${sslError}`,
              `This is normal until DNS propagates. Once it's live, run: ${sslHint}`,
            );
          }

          printSslHint(sslHint);
          return result();
        });

        return yield* Effect.ensuring(flow, onAdded);
      }),
    json: ({ sslMissing: _, ...result }) => result,
    // Emit the full result for agents and CI, then signal a missing certificate with a non-zero exit.
    exitCode: (result) => (result.sslMissing ? 1 : 0),
    errors: {},
  }),
  {
    positionals: {
      domain: {
        ...positional.string(
          "domain",
          "Custom domain to add (e.g. shop.example.com)",
        ),
        required: true,
      },
      site: domainSitePositional,
    },
    flags: {
      ssl: flag.boolean(
        "ssl",
        "Issue a free SSL certificate now and force HTTPS (requires DNS to already point at bunny.net)",
      ),
      forceSsl: {
        ...flag.boolean(
          "force-ssl",
          "Force HTTP→HTTPS when issuing SSL (default: true). Use --no-force-ssl to keep HTTP.",
        ),
        default: true,
      },
      wait: flag.boolean(
        "wait",
        "Wait for DNS to point at bunny.net (up to 10 minutes), then issue SSL automatically",
      ),
    },
  },
);
