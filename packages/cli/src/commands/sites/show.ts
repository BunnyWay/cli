import { Effect } from "effect";
import { Output } from "@/core/effect/output.ts";
import { formatDateTime, formatKeyValue, formatTable } from "@/core/format.ts";
import {
  fetchPullZoneHostnames,
  hostnameUrl,
  toSafeHostname,
} from "@/core/hostnames/index.ts";
import { toLeaf } from "@/root/native.ts";
import {
  linkOption,
  type SiteSelectorArgs,
  selectSite,
  sitePositional,
} from "./interactive.ts";
import { coreClientFor, sites, step } from "./runtime.ts";

export const sitesShowLeaf = toLeaf(
  sites.nativeFlow<SiteSelectorArgs>()({
    command: "show [site]",
    describe: "Show a site's resources, domains, and current deploy.",
    examples: [
      ["$0 sites show", "Show the linked site"],
      ["$0 sites show my-site", "Show a specific site"],
      ["$0 sites show --output json", "JSON output"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const { coreClient } = yield* coreClientFor(args);
        const { site, offerLink } = yield* selectSite(coreClient, {
          site: args.site,
          link: args.link,
          output: args.output,
        });
        const { state } = site;

        // Hostnames are informational; a fetch failure shouldn't hide the site.
        const hostnames = yield* step("Fetching hostnames...", () =>
          fetchPullZoneHostnames(coreClient, state.pullZoneId).catch(() => []),
        );
        const result = { ...state, hostnames: hostnames.map(toSafeHostname) };
        if (args.output === "json") return result;

        const output = yield* Output;
        const current = state.deploys.find((d) => d.id === state.current);
        yield* output.log(
          formatKeyValue(
            [
              { key: "Site", value: state.name },
              { key: "Storage zone", value: String(state.storageZoneId) },
              { key: "Pull zone", value: String(state.pullZoneId) },
              { key: "Domain", value: state.domain ?? "-" },
              { key: "Current deploy", value: state.current ?? "-" },
              {
                key: "Deployed",
                value: current ? formatDateTime(current.createdAt) : "-",
              },
              {
                key: "Not found",
                value:
                  current?.notFound === "spa"
                    ? "index.html (client-side routing)"
                    : current?.notFound === "404"
                      ? "404.html"
                      : "storage 404 page",
              },
              { key: "Previous deploy", value: state.previous ?? "-" },
              { key: "Deploys", value: String(state.deploys.length) },
            ],
            args.output,
          ),
        );

        if (hostnames.length > 0) {
          yield* output.log();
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
        }

        yield* offerLink;
        return result;
      }),
    json: (result) => result,
    errors: {},
  }),
  { positionals: { site: sitePositional }, flags: { link: linkOption } },
);
