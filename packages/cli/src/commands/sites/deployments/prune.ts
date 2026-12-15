import { Effect } from "effect";
import {
  deleteDeployFiles,
  rereadRemoteState,
  writeRemoteState,
} from "@/commands/sites/api.ts";
import { loadSiteConfig } from "@/commands/sites/config.ts";
import {
  AUTO_PRUNE_KEEP,
  type DeployRecord,
  isValidDeployId,
  pruneVictims,
} from "@/commands/sites/constants.ts";
import {
  type SiteSelectorArgs,
  selectSite,
  sitePositional,
} from "@/commands/sites/interactive.ts";
import {
  coreClientFor,
  sites,
  withProgress,
} from "@/commands/sites/runtime.ts";
import type { StorageZone } from "@/commands/storage/files-api.ts";
import { flag } from "@/core/cli-spec/spec.ts";
import { gateUnlessForced, requireConfirmable } from "@/core/effect/confirm.ts";
import { fromLegacy } from "@/core/effect/legacy.ts";
import { Output } from "@/core/effect/output.ts";
import { errorMessage, UserError } from "@/core/errors.ts";
import { toLeaf } from "@/root/native.ts";

interface PruneArgs extends SiteSelectorArgs {
  keep?: number;
  force?: boolean;
}

// A fractional or negative `--keep` would slip through pruneVictims' `Math.max(0, keep)` and mark the wrong deploys for deletion.
export function resolveKeepCount(keep: number): number {
  if (!Number.isInteger(keep) || keep < 0) {
    throw new UserError(
      "--keep must be a whole number of deploys to keep, 0 or more.",
      "Omit it to use sites.keep or the site's saved setting.",
    );
  }
  return keep;
}

export interface PruneResult {
  pruned: string[];
  kept: string[];
  failures: Array<{ id: string; error: string }>;
}

// Thrown when deploy files were deleted but the deploy list couldn't be updated and callers must surface it
export class PruneStateWriteError extends UserError {}

export async function pruneDeploys(
  connection: StorageZone,
  victims: DeployRecord[],
  keep: number,
  onProgress?: (text: string) => void,
): Promise<PruneResult> {
  const failures: PruneResult["failures"] = [];
  const pruned = new Set<string>();
  const kept: string[] = [];

  const { state: latest, etag: latestEtag } = await rereadRemoteState(
    connection,
    "Retry the prune; nothing was deleted.",
  );

  const stillVictims = new Set(
    pruneVictims(latest.deploys, keep, latest.current, latest.previous).map(
      (d) => d.id,
    ),
  );

  for (const [index, victim] of victims.entries()) {
    onProgress?.(`Pruning ${victim.id} (${index + 1}/${victims.length})...`);

    if (!stillVictims.has(victim.id)) {
      // A deploy deleted concurrently is already gone
      if (latest.deploys.some((d) => d.id === victim.id)) {
        kept.push(victim.id);
      }
      continue;
    }

    try {
      if (!isValidDeployId(victim.id)) {
        failures.push({ id: victim.id, error: "Invalid deploy ID." });
        continue;
      }

      await deleteDeployFiles(connection, victim.id);

      pruned.add(victim.id);
    } catch (err) {
      failures.push({ id: victim.id, error: errorMessage(err) });
    }
  }
  latest.deploys = latest.deploys.filter((d) => !pruned.has(d.id));

  try {
    await writeRemoteState(connection, latest, latestEtag, {
      removedIds: [...pruned],
    });
  } catch (err) {
    if (pruned.size === 0) throw err;

    throw new PruneStateWriteError(
      `Deleted ${[...pruned].join(", ")} but couldn't update the deploy list: ${errorMessage(err)}`,
      "Re-run bunny sites deployments prune to finish; don't publish those deploys.",
    );
  }

  return { pruned: [...pruned], kept, failures };
}

type PruneOutcome =
  | {
      site: string;
      pruned: string[];
      kept?: string[];
      failures?: PruneResult["failures"];
    }
  | { cancelled: true };

export const sitesDeploymentsPruneLeaf = toLeaf(
  sites.nativeFlow<PruneArgs>()({
    command: "prune [site]",
    describe: "Delete old deploys, keeping the most recent ones.",
    examples: [
      [
        "$0 sites deployments prune",
        "Prune to sites.keep or the site's saved setting (default: live and previous)",
      ],
      ["$0 sites deployments prune --keep 10", "Keep the 10 newest deploys"],
      ["$0 sites deployments prune my-site", "Prune a specific site"],
      ["$0 sites deployments prune --force", "Skip confirmation"],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const output = yield* Output;
        const flagKeep = yield* fromLegacy(() =>
          args.keep === undefined ? undefined : resolveKeepCount(args.keep),
        );
        const { coreClient } = yield* coreClientFor(args);
        const { site } = yield* selectSite(coreClient, {
          site: args.site,
          link: false,
          output: args.output,
          force: args.force,
        });
        const { state, connection } = site;

        // An explicit prune of a keep-everything site falls back to live and previous; the confirmation lists what goes.
        const saved =
          (yield* fromLegacy(() => loadSiteConfig()))?.config.keep ??
          state.keep;
        const keep =
          flagKeep ?? (typeof saved === "number" ? saved : AUTO_PRUNE_KEEP);

        const victims = pruneVictims(
          state.deploys,
          keep,
          state.current,
          state.previous,
        );

        if (victims.length === 0) {
          if (args.output !== "json") yield* output.info("Nothing to prune.");
          return { site: state.name, pruned: [] } as PruneOutcome;
        }

        yield* requireConfirmable(args, {
          message: `Pruning ${victims.length} deploy(s) needs a confirmation prompt.`,
          hint: "Re-run with --force to prune non-interactively.",
        });
        const proceed = yield* gateUnlessForced(
          args.force,
          `Delete ${victims.length} old deploy(s) from ${state.name} (${victims
            .map((v) => v.id)
            .join(", ")})?`,
        );
        if (!proceed) {
          yield* output.log("Cancelled.");
          return { cancelled: true } as PruneOutcome;
        }

        const { pruned, kept, failures } = yield* withProgress(
          "Pruning deploys...",
          (relabel) => pruneDeploys(connection, victims, keep, relabel),
        );

        if (args.output !== "json") {
          if (pruned.length > 0) {
            yield* output.success(
              `Pruned ${pruned.length} deploy(s): ${pruned.join(", ")}.`,
            );
          }
          if (kept.length > 0) {
            yield* output.info(
              `Kept ${kept.join(", ")}: no longer prunable after a concurrent change.`,
            );
          }
          for (const failure of failures) {
            yield* output.warn(
              `Couldn't prune ${failure.id}: ${failure.error}`,
            );
          }
        }
        return { site: state.name, pruned, kept, failures } as PruneOutcome;
      }),
    json: (result) => ("cancelled" in result ? undefined : result),
    exitCode: (result) =>
      "failures" in result && (result.failures?.length ?? 0) > 0 ? 1 : 0,
    errors: {},
  }),
  {
    positionals: { site: sitePositional },
    flags: {
      keep: flag.number(
        "keep",
        "Number of recent deploys to keep (current and previous are always kept); defaults to sites.keep, then the site's saved setting",
      ),
      force: flag.boolean("force", "Skip the confirmation prompt", {
        alias: "f",
      }),
    },
  },
);
