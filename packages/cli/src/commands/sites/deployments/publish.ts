import { Effect } from "effect";
import {
  promoteDeploy,
  rereadRemoteState,
  warnAfterPromote,
  writeRemoteState,
} from "@/commands/sites/api.ts";
import { findDeploy, markCurrent } from "@/commands/sites/constants.ts";
import {
  linkOption,
  type SiteSelectorArgs,
  selectSite,
  siteOption,
} from "@/commands/sites/interactive.ts";
import {
  coreClientFor,
  refuse,
  sites,
  step,
} from "@/commands/sites/runtime.ts";
import { flag, positional } from "@/core/cli-spec/spec.ts";
import { gateUnlessForced, requireConfirmable } from "@/core/effect/confirm.ts";
import { Output } from "@/core/effect/output.ts";
import { UserError } from "@/core/errors.ts";
import { toLeaf } from "@/root/native.ts";

interface PublishArgs extends SiteSelectorArgs {
  id?: string;
  previous?: boolean;
  force?: boolean;
}

type PublishResult =
  | { site: string; id: string; published: false; unchanged: true }
  | { site: string; id: string; published: true; live: boolean }
  | { cancelled: true };

// Publish (promote) a past deploy as production: retargets the rewrite rule and purges the cache, no files move (instant rollback).
export const sitesDeploymentsPublishLeaf = toLeaf(
  sites.nativeFlow<PublishArgs>()({
    command: "publish [id]",
    aliases: ["promote"],
    describe: "Publish (roll back to) a past deploy.",
    examples: [
      ["$0 sites deployments publish a1b2c3d4", "Promote a deploy by ID"],
      ["$0 sites deployments publish --previous", "Instant rollback"],
      ["$0 sites deployments publish a1b2c3d4 --force", "Skip confirmation"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const output = yield* Output;
        const { coreClient } = yield* coreClientFor(args);
        const { site, offerLink } = yield* selectSite(coreClient, {
          site: args.site,
          link: args.link,
          output: args.output,
          force: args.force,
        });
        // No etag kept from this read: the destructive phase re-reads state and writes with the fresh one.
        const { state, connection } = site;

        let targetId = args.id;
        if (args.previous) {
          if (targetId) {
            return yield* refuse(
              "Pass either a deploy ID or --previous, not both.",
            );
          }
          if (!state.previous) {
            return yield* refuse(
              "No previous deploy to roll back to.",
              "See `bunny sites deployments list` for available deploys.",
            );
          }
          targetId = state.previous;
        }
        if (!targetId) {
          return yield* refuse(
            "A deploy ID is required.",
            "Pass an ID from `bunny sites deployments list`, or --previous to roll back.",
          );
        }
        const id = targetId;

        const { deploy, caseVariant } = findDeploy(state.deploys, id);
        if (!deploy) {
          return yield* refuse(
            `Deploy ${id} not found for site ${state.name}.`,
            caseVariant
              ? `Did you mean ${caseVariant.id}? Deploy IDs are case-sensitive.`
              : "Run `bunny sites deployments list` to see available deploys.",
          );
        }
        if (state.current === id) {
          if (args.output !== "json") {
            yield* output.info(`Deploy ${id} is already live.`);
          }
          return {
            site: state.name,
            id,
            published: false,
            unchanged: true,
          } satisfies PublishResult as PublishResult;
        }

        yield* requireConfirmable(args, {
          message: `Publishing ${id} needs a confirmation prompt.`,
          hint: "Re-run with --force to publish non-interactively.",
        });
        const proceed = yield* gateUnlessForced(
          args.force,
          `Publish deploy ${id} as production for ${state.name}?`,
        );
        if (!proceed) {
          yield* output.log("Cancelled.");
          return { cancelled: true } as PublishResult;
        }

        const promoted = yield* step("Publishing...", async () => {
          // Revalidate on fresh state right before promoting: the confirmation window is long enough for a concurrent replace to have dropped this deploy's record and started rewriting its files.
          const { state: latest, etag: latestEtag } = await rereadRemoteState(
            connection,
            "Retry the publish; nothing was changed.",
          );
          if (!latest.deploys.some((d) => d.id === id)) {
            throw new UserError(
              `Deploy ${id} is gone from ${latest.name} (a concurrent replace or delete?) and can't be published.`,
              "Run `bunny sites deployments list` and retry.",
            );
          }
          const result = await promoteDeploy({
            coreClient,
            state: latest,
            deployId: id,
          });
          markCurrent(latest, id);
          await writeRemoteState(connection, latest, latestEtag, {
            promotedTo: id,
          });
          return result;
        });
        warnAfterPromote(promoted, id);

        if (args.output !== "json") {
          yield* output.success(
            promoted.confirmed
              ? `Deploy ${id} is now live.`
              : `Published deploy ${id}.`,
          );
          if (state.domain) {
            yield* output.info(`Production: https://${state.domain}`);
          }
          yield* offerLink;
        }
        return {
          site: state.name,
          id,
          published: true,
          live: promoted.confirmed,
        } as PublishResult;
      }),
    // A declined confirmation printed "Cancelled." and nothing else, as before.
    json: (result) => ("cancelled" in result ? undefined : result),
    errors: {},
  }),
  {
    positionals: {
      id: positional.string(
        "id",
        "Deploy ID to publish (see `sites deployments list`)",
      ),
    },
    flags: {
      site: siteOption,
      link: linkOption,
      previous: flag.boolean(
        "previous",
        "Publish the previous deploy (instant rollback)",
      ),
      force: flag.boolean("force", "Skip the confirmation prompt", {
        alias: "f",
      }),
    },
  },
);
