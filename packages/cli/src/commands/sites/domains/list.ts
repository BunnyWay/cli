import { Effect } from "effect";
import { sites, step } from "@/commands/sites/runtime.ts";
import { Output } from "@/core/effect/output.ts";
import { formatTable } from "@/core/format.ts";
import {
  fetchPullZoneHostnames,
  hostnameUrl,
  toSafeHostname,
} from "@/core/hostnames/index.ts";
import { toLeaf } from "@/root/native.ts";
import {
  type DomainTargetArgs,
  domainSitePositional,
  targetSite,
} from "./index.ts";

export const sitesDomainsListLeaf = toLeaf(
  sites.nativeFlow<DomainTargetArgs>()({
    command: "list [site]",
    aliases: ["ls"],
    describe: "List the domains on a pull zone.",
    examples: [
      ["$0 sites domains list", "List domains"],
      ["$0 sites domains list --output json", "JSON output"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const { coreClient, pullZoneId } = yield* targetSite(args);
        const hostnames = yield* step("Fetching hostnames...", () =>
          fetchPullZoneHostnames(coreClient, pullZoneId),
        );
        if (args.output === "json") return hostnames;

        const output = yield* Output;
        if (hostnames.length === 0) {
          yield* output.info("No domains found.");
          return hostnames;
        }
        yield* output.log(
          formatTable(
            ["Domain", "Type", "SSL", "Force SSL"],
            hostnames.map((h) => [
              hostnameUrl(h.Value ?? "", {
                hasCertificate: h.HasCertificate,
                forceSSL: h.ForceSSL,
              }),
              h.IsSystemHostname ? "System" : "Custom",
              h.HasCertificate ? "Yes" : "No",
              h.ForceSSL ? "Yes" : "No",
            ]),
            args.output,
          ),
        );
        return hostnames;
      }),
    json: (hostnames) => hostnames.map(toSafeHostname),
    errors: {},
  }),
  { positionals: { site: domainSitePositional } },
);
