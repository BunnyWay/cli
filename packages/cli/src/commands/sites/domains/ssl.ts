import { Effect } from "effect";
import { sites, step } from "@/commands/sites/runtime.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { errorMessage, UserError } from "@/core/errors.ts";
import { enableSsl, reportIssuedCertificate } from "@/core/hostnames/index.ts";
import { toLeaf } from "@/root/native.ts";
import {
  type DomainTargetArgs,
  domainGiven,
  domainSitePositional,
  targetSite,
} from "./index.ts";

interface SslArgs extends DomainTargetArgs {
  domain?: string;
  forceSsl?: boolean;
}

export const sitesDomainsSslLeaf = toLeaf(
  sites.nativeFlow<SslArgs>()({
    command: "ssl <domain> [site]",
    describe: "Request a free SSL certificate for a custom domain.",
    examples: [
      [
        "$0 sites domains ssl shop.example.com",
        "Issue a free certificate and force HTTPS",
      ],
      [
        "$0 sites domains ssl shop.example.com --no-force-ssl",
        "Issue without forcing HTTPS",
      ],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const hostname = yield* domainGiven(args.domain);
        const force = args.forceSsl !== false;
        const { coreClient, pullZoneId } = yield* targetSite(args);

        yield* step("Requesting free SSL certificate...", async () => {
          try {
            await enableSsl(coreClient, pullZoneId, hostname, force);
          } catch (err) {
            if (err instanceof UserError) throw err;
            throw new UserError(
              `Couldn't issue a certificate for ${hostname}: ${errorMessage(err)}`,
              "Make sure the domain's DNS points at bunny.net, then try again.",
            );
          }
        });

        if (args.output !== "json") {
          yield* fromLegacy(() => reportIssuedCertificate(hostname, force));
        }
        return { hostname, pullZoneId, ssl: true, forceSSL: force };
      }),
    json: (result) => result,
    errors: {},
  }),
  {
    positionals: {
      domain: {
        ...positional.string(
          "domain",
          "Custom domain to secure (e.g. shop.example.com)",
        ),
        required: true,
      },
      site: domainSitePositional,
    },
    flags: {
      forceSsl: {
        ...flag.boolean(
          "force-ssl",
          "Force HTTP→HTTPS after issuing the certificate (default: true). Use --no-force-ssl to keep HTTP.",
        ),
        default: true,
      },
    },
  },
);
