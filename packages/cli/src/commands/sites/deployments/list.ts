import { Effect } from "effect";
import type { DeployRecord } from "@/commands/sites/constants.ts";
import {
  linkOption,
  type SiteSelectorArgs,
  selectSite,
  sitePositional,
} from "@/commands/sites/interactive.ts";
import { coreClientFor, sites } from "@/commands/sites/runtime.ts";
import { Output } from "@/core/effect/output.ts";
import { formatBytes, formatDateTime, formatTable } from "@/core/format.ts";
import { toLeaf } from "@/root/native.ts";

// How a deploy got its ID, for the Source column. A custom ID still shows the git sha when one was recorded, since that's the only provenance it carries.
function deploySource(d: DeployRecord): string {
  if (d.source === "git") return `git ${d.gitSha ?? d.id}`;
  if (d.source === "custom") {
    return d.gitSha ? `custom (git ${d.gitSha})` : "custom";
  }
  return `content${d.dirty ? " (dirty tree)" : ""}`;
}

export const sitesDeploymentsListLeaf = toLeaf(
  sites.nativeFlow<SiteSelectorArgs>()({
    command: "list [site]",
    aliases: ["ls"],
    describe: "List a site's deploys.",
    examples: [
      ["$0 sites deployments list", "List deploys for the linked site"],
      ["$0 sites deployments list my-site", "List deploys for a specific site"],
      ["$0 sites deployments list --output json", "JSON output"],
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
        const result = {
          site: state.name,
          current: state.current ?? null,
          previous: state.previous ?? null,
          deploys: state.deploys,
        };
        if (args.output === "json") return result;

        const output = yield* Output;
        if (state.deploys.length === 0) {
          yield* output.info("No deploys yet.");
          yield* output.dim("  Deploy with `bunny sites deploy <dir>`.");
          yield* offerLink;
          return result;
        }

        yield* output.info(`Deploys for ${state.name}:`);
        yield* output.log();
        yield* output.log(
          formatTable(
            ["ID", "Status", "Created", "Source", "Files", "Size"],
            state.deploys.map((d) => [
              d.id,
              d.id === state.current
                ? "● Live"
                : d.id === state.previous
                  ? "○ Previous"
                  : "○",
              formatDateTime(d.createdAt),
              deploySource(d),
              String(d.files),
              formatBytes(d.bytes),
            ]),
            args.output,
          ),
        );
        yield* offerLink;
        return result;
      }),
    json: (result) => result,
    errors: {},
  }),
  { positionals: { site: sitePositional }, flags: { link: linkOption } },
);
