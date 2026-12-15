import { Effect } from "effect";
import {
  deleteDeployFiles,
  rereadRemoteState,
  writeRemoteState,
} from "@/commands/sites/api.ts";
import {
  findDeploy,
  isValidDeployId,
  type RemoteSiteState,
} from "@/commands/sites/constants.ts";
import {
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

interface DeleteArgs extends SiteSelectorArgs {
  id?: string;
  force?: boolean;
}

type DeleteOutcome =
  | { site: string; id: string; deleted: boolean }
  | { cancelled: true };

// The guard that makes `delete` safe to automate: the live deploy and the rollback target are never deletable, and `--force` only skips the confirmation, never this.
export function deleteBlocker(
  state: Pick<RemoteSiteState, "current" | "previous">,
  id: string,
): string | undefined {
  if (id === state.current) return "the live production deploy";
  if (id === state.previous) return "the rollback target";
  return undefined;
}

// Delete one deploy: its files, then its record. Deleting an ID that's already gone is a no-op success, so re-runs converge. Retention cleanup stays with `prune`.
export const sitesDeploymentsDeleteLeaf = toLeaf(
  sites.nativeFlow<DeleteArgs>()({
    command: "delete [id]",
    describe: "Delete a deploy.",
    examples: [
      ["$0 sites deployments delete a1b2c3d4", "Delete a deploy by ID"],
      [
        "$0 sites deployments delete a1b2c3d4 --site my-site --force",
        "Non-interactive deletion",
      ],
    ],
    run: (args) =>
      Effect.gen(function* () {
        const output = yield* Output;
        const id = args.id;
        if (!id) {
          return yield* refuse(
            "A deploy ID is required.",
            "Pass an ID from `bunny sites deployments list`.",
          );
        }
        // Never interpolate an unvalidated ID into a storage path.
        if (!isValidDeployId(id)) {
          return yield* refuse(
            `Invalid deploy ID: ${id}`,
            "See `bunny sites deployments list` for available deploys.",
          );
        }

        const { coreClient } = yield* coreClientFor(args);
        const { site } = yield* selectSite(coreClient, {
          site: args.site,
          link: false,
          output: args.output,
          force: args.force,
        });
        // No etag here: the destructive phase re-reads state and writes with the fresh one.
        const { state, connection } = site;

        const { deploy: record, caseVariant } = findDeploy(state.deploys, id);
        if (!record) {
          // Idempotent for CI: a retry after a successful delete still exits 0.
          if (args.output !== "json") {
            yield* output.info(
              `Deploy ${id} not found on ${state.name}; nothing to delete.`,
            );
            // A case typo would otherwise look like a successful no-op.
            if (caseVariant) {
              yield* output.dim(
                `  Did you mean ${caseVariant.id}? Deploy IDs are case-sensitive.`,
              );
            }
          }
          return { site: state.name, id, deleted: false } as DeleteOutcome;
        }

        const blocker = deleteBlocker(state, id);
        if (blocker) {
          return yield* refuse(
            `Deploy ${id} is ${blocker} and can't be deleted.`,
            "Publish another deploy first, or use `sites deployments prune` for retention cleanup.",
          );
        }

        yield* requireConfirmable(args, {
          message: `Deleting deploy ${id} needs a confirmation prompt.`,
          hint: "Re-run with --force to delete non-interactively.",
        });
        const proceed = yield* gateUnlessForced(
          args.force,
          `Delete deploy ${id} from ${state.name}?`,
        );
        if (!proceed) {
          yield* output.log("Cancelled.");
          return { cancelled: true } as DeleteOutcome;
        }

        const deleted = yield* step(`Deleting deploy ${id}...`, async () => {
          // Revalidate on fresh state right before anything destructive: the confirmation window is long enough for a concurrent deploy to make this one live.
          const { state: latest, etag: latestEtag } = await rereadRemoteState(
            connection,
            "Retry the delete; nothing was deleted.",
          );
          const freshRecord = latest.deploys.find((d) => d.id === id);
          if (!freshRecord) return false; // gone since the first read; same no-op as above
          const freshBlocker = deleteBlocker(latest, id);
          if (freshBlocker) {
            throw new UserError(
              `Deploy ${id} became ${freshBlocker} and can't be deleted.`,
              "Publish another deploy first, or use `sites deployments prune` for retention cleanup.",
            );
          }

          await deleteDeployFiles(connection, id);
          latest.deploys = latest.deploys.filter((d) => d.id !== id);
          await writeRemoteState(connection, latest, latestEtag, {
            removedIds: [id],
          });
          return true;
        });

        if (args.output !== "json") {
          if (deleted) {
            yield* output.success(`Deleted deploy ${id}.`);
          } else {
            yield* output.info(
              `Deploy ${id} not found on ${state.name}; nothing to delete.`,
            );
          }
        }
        return { site: state.name, id, deleted } as DeleteOutcome;
      }),
    json: (result) => ("cancelled" in result ? undefined : result),
    errors: {},
  }),
  {
    positionals: {
      id: positional.string(
        "id",
        "Deploy ID to delete (see `sites deployments list`)",
      ),
    },
    flags: {
      site: siteOption,
      force: flag.boolean("force", "Skip the confirmation prompt", {
        alias: "f",
      }),
    },
  },
);
