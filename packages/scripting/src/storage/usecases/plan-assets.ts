import { Effect } from "effect";
import type { StorageAccess } from "../domain/access.ts";
import { ownsName, ownsPath } from "../domain/asset.ts";
import { AssetsDirectory } from "../domain/assets-directory.ts";
import type { StorageFailure } from "../domain/failures.ts";
import type { AssetsFailure } from "../domain/local-failures.ts";
import { type SyncPlan, syncPlan } from "../domain/sync-plan.ts";
import { LocalAssets } from "../ports/local-assets.ts";
import { StoredAssets } from "../ports/stored-assets.ts";

/** What the walk and the listing gave: the plan, and how much the zone holds. */
export interface PlannedAssets {
  readonly plan: SyncPlan;
  /** How many files the zone holds that the sync owns: those a sync may remove or write over. */
  readonly held: number;
}

/**
 * The plan that makes a storage zone hold an assets directory. It reads
 * only: the directory is walked, then the zone is listed, each under the
 * one rule of what the sync owns (`ownsName`), and the two are compared
 * (`syncPlan`). Nothing is sent to the zone but the listing's requests.
 *
 * A step of `planZoneSync`, which reads the zone's marker first and makes
 * the `PlannedSync`: this answers a plan nothing can carry out.
 */
export const planAssets = (
  access: StorageAccess,
  directory: AssetsDirectory,
): Effect.Effect<
  PlannedAssets,
  AssetsFailure | StorageFailure,
  StoredAssets | LocalAssets
> => {
  if (!AssetsDirectory.is(directory)) {
    return Effect.dieMessage(
      "planAssets was given a directory judgedDirectory did not make.",
    );
  }
  return Effect.gen(function* () {
    const local = yield* LocalAssets;
    const stored = yield* StoredAssets;
    // The directory first: a walk that fails has cost no listing.
    const mine = yield* local.walk(directory, ownsName);
    const theirs = yield* stored.list(access, ownsName);
    return {
      plan: syncPlan(mine, theirs),
      held: theirs.filter((asset) => ownsPath(asset.path)).length,
    };
  });
};
