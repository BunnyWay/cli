import { Effect } from "effect";
import type { StorageAccess } from "../domain/access.ts";
import { ownsName } from "../domain/asset.ts";
import type { StorageFailure } from "../domain/failures.ts";
import type {
  AssetsDirectory,
  AssetsFailure,
} from "../domain/local-failures.ts";
import { type SyncPlan, syncPlan } from "../domain/sync-plan.ts";
import { LocalAssets } from "../ports/local-assets.ts";
import { StoredAssets } from "../ports/stored-assets.ts";

const made = Symbol("PlannedSync");

/**
 * A sync that was planned: the zone it was planned for, the directory it
 * was planned from, and what it would do. Only `planAssets` makes one, and
 * `carryOutSync` refuses anything else before it sends anything: a plan
 * cannot be carried out on another zone, and a list made by hand cannot
 * reach a removal.
 *
 * Frozen down to its lists: what was planned stays what is carried out.
 */
export class PlannedSync {
  readonly #made = made;
  readonly access: StorageAccess;
  readonly directory: AssetsDirectory;
  readonly plan: SyncPlan;

  /** @internal */
  constructor(
    token: typeof made,
    access: StorageAccess,
    directory: AssetsDirectory,
    plan: SyncPlan,
  ) {
    if (token !== this.#made) {
      throw new Error("A PlannedSync is made by planAssets.");
    }
    // Copies, so that freezing reaches nothing the caller still holds. The password is the redacted value itself: it is opaque, and stays so.
    this.access = Object.freeze({ ...access });
    this.directory = directory;
    this.plan = Object.freeze({
      upload: Object.freeze(
        plan.upload.map((asset) => Object.freeze({ ...asset })),
      ),
      remove: Object.freeze([...plan.remove]),
      unchanged: Object.freeze([...plan.unchanged]),
      keptForFolding: Object.freeze([...plan.keptForFolding]),
      keptAsDirectory: Object.freeze([...plan.keptAsDirectory]),
      foldedTogether: Object.freeze(
        plan.foldedTogether.map((group) => Object.freeze([...group])),
      ),
    });
    Object.freeze(this);
  }

  static is(value: unknown): value is PlannedSync {
    return typeof value === "object" && value !== null && #made in value;
  }
}

/**
 * Plan the sync of an assets directory to a storage zone. It reads only:
 * the directory is walked, then the zone is listed, each under the one
 * rule of what the sync owns (`ownsName`), and the two are compared
 * (`syncPlan`). Nothing is sent to the zone but the listing's requests.
 */
export const planAssets = (
  access: StorageAccess,
  directory: AssetsDirectory,
): Effect.Effect<
  PlannedSync,
  AssetsFailure | StorageFailure,
  StoredAssets | LocalAssets
> =>
  Effect.gen(function* () {
    const local = yield* LocalAssets;
    const stored = yield* StoredAssets;
    // The directory first: a walk that fails has cost no request.
    const mine = yield* local.walk(directory, ownsName);
    const theirs = yield* stored.list(access, ownsName);
    return new PlannedSync(made, access, directory, syncPlan(mine, theirs));
  });
