import { Effect } from "effect";
import { flag } from "@/core/cli-spec/spec.ts";
import { requireConfirmable } from "@/core/effect/confirm.ts";
import { Output } from "@/core/effect/output.ts";
import { Prompt } from "@/core/effect/prompt.ts";
import { fetchPullZoneHostnames } from "@/core/hostnames/client.ts";
import { loadManifest, removeManifest } from "@/core/manifest.ts";
import { toLeaf } from "@/root/native.ts";
import { deleteSiteResources } from "./api.ts";
import { SITES_MANIFEST, type SiteManifest } from "./constants.ts";
import {
  type SiteSelectorArgs,
  selectSite,
  sitePositional,
} from "./interactive.ts";
import { coreClientFor, sites, step } from "./runtime.ts";

interface DeleteArgs extends SiteSelectorArgs {
  force?: boolean;
  keepStorage?: boolean;
}

type DeleteResult = Awaited<ReturnType<typeof deleteSiteResources>>;

type DeleteOutcome =
  | { name: string; deleted: boolean; results: DeleteResult }
  | { cancelled: true };

// Delete a site: its pull zone and (unless --keep-storage) the storage zone with every deploy; requires typing the name to confirm unless --force.
export const sitesDeleteLeaf = toLeaf(
  sites.nativeFlow<DeleteArgs>()({
    command: "delete [site]",
    describe: "Delete a site and its resources.",
    examples: [
      ["$0 sites delete my-site", "Interactive; double confirmation"],
      ["$0 sites delete my-site --force", "Skip confirmation"],
      [
        "$0 sites delete my-site --keep-storage",
        "Keep the storage zone (and all deploy files)",
      ],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const { force } = args;
        const output = yield* Output;
        const { coreClient } = yield* coreClientFor(args);
        const { site } = yield* selectSite(coreClient, {
          site: args.site,
          link: false,
          output: args.output,
          force,
        });
        const { state } = site;

        yield* requireConfirmable(args, {
          message: `Deleting "${state.name}" needs a confirmation prompt.`,
          hint: "Re-run with --force to delete non-interactively.",
        });
        if (!force) {
          const hostnames = (yield* step("Loading site details...", () =>
            fetchPullZoneHostnames(coreClient, state.pullZoneId).catch(
              () => [],
            ),
          )).flatMap((h) => (h.Value ? [h.Value] : []));
          yield* output.log("This deletes:");
          yield* output.log(`  pull zone ${state.pullZoneId}`);
          for (const host of hostnames) yield* output.log(`    ${host}`);
          if (args.keepStorage) {
            yield* output.log(
              `Keeps storage zone ${state.storageZoneId} (${site.storageZone.Name}) and its files.`,
            );
          } else {
            yield* output.log(
              `  storage zone ${state.storageZoneId} (${site.storageZone.Name}) and every file in it`,
            );
          }
          const prompt = yield* Prompt;
          const confirmed =
            (yield* prompt.gate({
              message: `Delete site "${state.name}"? This cannot be undone.`,
            })) && (yield* prompt.typedGate(state.name));
          if (!confirmed) {
            yield* output.log("Cancelled.");
            return { cancelled: true } as DeleteOutcome;
          }
        }

        const results = yield* step("Deleting site resources...", () =>
          deleteSiteResources({
            coreClient,
            state,
            keepStorage: args.keepStorage,
            connection: site.connection,
          }),
        );
        const failures = results.filter((r) => !r.deleted);

        // Only drop the local link when it pointed at this site, and keep it while a re-run still has work to do.
        const manifest = loadManifest<SiteManifest>(SITES_MANIFEST);
        if (failures.length === 0 && manifest.id === state.storageZoneId) {
          removeManifest(SITES_MANIFEST);
        }

        if (args.output !== "json") {
          for (const result of results) {
            if (result.deleted) {
              yield* output.success(`Deleted ${result.resource} ${result.id}.`);
            } else {
              yield* output.warn(
                `Couldn't delete ${result.resource} ${result.id}: ${result.error}`,
              );
            }
          }
          if (args.keepStorage) {
            yield* output.info(
              `Storage zone ${state.storageZoneId} was kept (including all deploy files) but is no longer registered as a site.`,
            );
          }
          if (failures.length > 0) {
            yield* output.dim(
              `  Re-run \`bunny sites delete ${state.storageZoneId}${args.keepStorage ? " --keep-storage" : ""}\` to retry the failed deletions.`,
            );
          }
        }
        return {
          name: state.name,
          deleted: failures.length === 0,
          results,
        } as DeleteOutcome;
      }),
    json: (result) => ("cancelled" in result ? undefined : result),
    exitCode: (result) => ("deleted" in result && !result.deleted ? 1 : 0),
    errors: {},
  }),
  {
    positionals: { site: sitePositional },
    flags: {
      force: flag.boolean("force", "Skip confirmation prompts", {
        alias: "f",
      }),
      keepStorage: flag.boolean(
        "keep-storage",
        "Delete the pull zone but keep the storage zone",
      ),
    },
  },
);
