import { Effect } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import { Output } from "@/core/effect/output.ts";
import { UserError } from "@/core/errors.ts";
import {
  fetchPullZoneHostnames,
  setForceSsl,
  systemHostname,
} from "@/core/hostnames/index.ts";
import { toLeaf } from "@/root/native.ts";
import {
  type SiteSelectorArgs,
  selectSite,
  sitePositional,
} from "./interactive.ts";
import { coreClientFor, sites, step } from "./runtime.ts";

interface SslArgs extends SiteSelectorArgs {
  forceSsl?: boolean;
}

// Toggle Force SSL (HTTP->HTTPS) on the site's `<name>.b-cdn.net` system host (always on bunny's wildcard cert, so no cert is issued); custom domains use `sites domains ssl`.
export const sitesSslLeaf = toLeaf(
  sites.nativeFlow<SslArgs>()({
    command: "ssl [site]",
    describe: "Force HTTPS on a site's <name>.b-cdn.net address.",
    examples: [
      ["$0 sites ssl", "Force HTTP→HTTPS on the linked site's system host"],
      [
        "$0 sites ssl my-site --no-force-ssl",
        "Allow plain HTTP on the system host",
      ],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const force = args.forceSsl !== false;
        const { coreClient } = yield* coreClientFor(args);
        const { site } = yield* selectSite(coreClient, {
          site: args.site,
          output: args.output,
        });
        const { state } = site;

        const hostname = yield* step("Updating Force SSL...", async () => {
          const hostnames = await fetchPullZoneHostnames(
            coreClient,
            state.pullZoneId,
          );
          const host = systemHostname(hostnames);
          if (!host) {
            throw new UserError(
              `Couldn't find the system hostname for "${state.name}".`,
            );
          }
          await setForceSsl(coreClient, state.pullZoneId, host, force);
          return host;
        });

        if (args.output !== "json") {
          const output = yield* Output;
          yield* output.success(
            force
              ? `${hostname} now redirects HTTP → HTTPS.`
              : `${hostname} now serves plain HTTP too.`,
          );
          yield* output.dim(
            "  Custom domains: bunny sites domains ssl <domain>",
          );
        }
        return { hostname, forceSSL: force };
      }),
    json: (result) => result,
    errors: {},
  }),
  {
    positionals: { site: sitePositional },
    flags: {
      forceSsl: {
        ...flag.boolean(
          "force-ssl",
          "Force HTTP→HTTPS on the system host (default: true). Use --no-force-ssl to allow HTTP.",
        ),
        default: true,
      },
    },
  },
);
