import { Effect } from "effect";
import { refuse, sites, step } from "@/commands/sites/runtime.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { gateUnlessForced, requireConfirmable } from "@/core/effect/confirm.ts";
import { Output } from "@/core/effect/output.ts";
import { fetchPullZoneHostnames } from "@/core/hostnames/index.ts";
import { toLeaf } from "@/root/native.ts";
import {
  type DomainTargetArgs,
  domainGiven,
  domainSitePositional,
  recordSiteDomain,
  targetSite,
} from "./index.ts";

interface RemoveArgs extends DomainTargetArgs {
  domain?: string;
  force?: boolean;
}

type RemoveOutcome =
  | { hostname: string; pullZoneId: number; removed: true }
  | { cancelled: true };

export const sitesDomainsRemoveLeaf = toLeaf(
  sites.nativeFlow<RemoveArgs>()({
    command: "remove <domain> [site]",
    aliases: ["rm"],
    describe: "Remove a custom domain from a pull zone.",
    examples: [
      ["$0 sites domains remove shop.example.com", "Remove a custom domain"],
      ["$0 sites domains remove shop.example.com --force", "Skip confirmation"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const hostname = yield* domainGiven(args.domain);
        const output = yield* Output;
        const { site, coreClient, pullZoneId } = yield* targetSite(args);

        const hostnames = yield* step("Fetching hostnames...", () =>
          fetchPullZoneHostnames(coreClient, pullZoneId),
        );
        const match = hostnames.find(
          (h) => (h.Value ?? "").toLowerCase() === hostname.toLowerCase(),
        );
        if (!match) {
          return yield* refuse(
            `Domain "${hostname}" is not on pull zone ${pullZoneId}.`,
          );
        }
        if (match.IsSystemHostname) {
          return yield* refuse(
            `"${hostname}" is a bunny.net system hostname and cannot be removed.`,
          );
        }

        yield* requireConfirmable(args, {
          message: `Removing ${hostname} needs a confirmation prompt.`,
          hint: "Re-run with --force to remove it non-interactively.",
        });
        const confirmed = yield* gateUnlessForced(
          args.force,
          `Remove ${hostname}?`,
        );
        if (!confirmed) {
          yield* output.log("Cancelled.");
          return { cancelled: true } as RemoveOutcome;
        }

        yield* step(`Removing ${hostname}...`, () =>
          coreClient.DELETE("/pullzone/{id}/removeHostname", {
            params: { path: { id: pullZoneId } },
            body: { Hostname: hostname },
          }),
        );

        if (site.state.domain === hostname) {
          yield* Effect.promise(() => recordSiteDomain(site, undefined));
        }

        if (args.output !== "json") {
          yield* output.success(`Removed ${hostname}.`);
        }
        return { hostname, pullZoneId, removed: true } as RemoveOutcome;
      }),
    json: (result) => ("cancelled" in result ? undefined : result),
    errors: {},
  }),
  {
    positionals: {
      domain: {
        ...positional.string("domain", "Custom domain to remove"),
        required: true,
      },
      site: domainSitePositional,
    },
    flags: {
      force: flag.boolean("force", "Skip confirmation prompt", { alias: "f" }),
    },
  },
);
