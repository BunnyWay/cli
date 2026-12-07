import { Data, Effect, Either, Ref } from "effect";
import { type LocalAsset, ownsName } from "../domain/asset.ts";
import { type AssetPath, byPath } from "../domain/asset-path.ts";
import type {
  StorageEndpointRefused,
  StorageFailure,
  StorageRegionUnsupported,
  ZonePasswordRefused,
} from "../domain/failures.ts";
import type { AssetsFailure } from "../domain/local-failures.ts";
import { unverified } from "../domain/sync-plan.ts";
import { LocalAssets } from "../ports/local-assets.ts";
import { StoredAssets } from "../ports/stored-assets.ts";
import { PlannedSync } from "./plan-assets.ts";

/** How many uploads, and then how many removals, are under way at one time. */
export const SYNC_CONCURRENCY = 8;

/**
 * The sync stopped before it was through: on a failure that every further
 * request would meet too, or on the listing that verifies the uploads.
 * The use case's own failure: the port's failures have no field for what
 * went before, and a caller must be able to say that files went up.
 *
 * `accepted` is a lower bound: uploads under way when the sync stops are
 * interrupted, and may have arrived. Uploads that had failed before the
 * stop, for another reason, are not said here: the stop is what the
 * caller reports. Only an error table reads `cause`.
 */
export class SyncStopped extends Data.TaggedError("SyncStopped")<{
  /** What stopped it: a failure of storage's, which itself keeps nothing of a request. */
  readonly cause: StorageFailure;
  /** The uploads storage had accepted by then, in order of path. Nothing was removed. */
  readonly accepted: ReadonlyArray<AssetPath>;
}> {}

export interface FailedUpload {
  readonly path: AssetPath;
  readonly failure: AssetsFailure | StorageFailure;
}

export interface FailedRemoval {
  readonly path: AssetPath;
  readonly failure: StorageFailure;
}

/** What a sync did. Every list is in order of path. */
export interface SyncOutcome {
  /** The uploads storage accepted. Accepted is not stored: see `unverified`. */
  readonly uploaded: ReadonlyArray<AssetPath>;
  /**
   * The accepted uploads that the listing made afterwards does not show
   * with their length and checksum. Not empty: nothing was removed. When
   * `failedUploads` is not empty no such listing was made, and this is
   * empty for that reason alone.
   */
  readonly unverified: ReadonlyArray<AssetPath>;
  /** The uploads that failed, each with why. Not empty: nothing was listed again and nothing was removed. */
  readonly failedUploads: ReadonlyArray<FailedUpload>;
  /** The removals storage answered for. Nothing verifies them. */
  readonly removed: ReadonlyArray<AssetPath>;
  /** The removals that found nothing there. */
  readonly alreadyGone: ReadonlyArray<AssetPath>;
  readonly failedRemovals: ReadonlyArray<FailedRemoval>;
  readonly unchanged: ReadonlyArray<AssetPath>;
  /** Stored paths that were not removed because they equal a kept path under `folded`: a stale copy may remain. */
  readonly keptForFolding: ReadonlyArray<AssetPath>;
  /** Stored files that were not removed because their path is a directory of something kept. */
  readonly keptAsDirectory: ReadonlyArray<AssetPath>;
  /** Local paths that are equal under `folded`, in groups. */
  readonly foldedTogether: ReadonlyArray<ReadonlyArray<AssetPath>>;
}

/** The failures every further request to the zone would meet too: the sync stops on the first. */
type Stopping =
  | ZonePasswordRefused
  | StorageEndpointRefused
  | StorageRegionUnsupported;

const stopping = (
  failure: AssetsFailure | StorageFailure,
): failure is Stopping =>
  failure._tag === "ZonePasswordRefused" ||
  failure._tag === "StorageEndpointRefused" ||
  failure._tag === "StorageRegionUnsupported";

const inOrder = (paths: ReadonlyArray<AssetPath>): ReadonlyArray<AssetPath> =>
  [...paths].sort(byPath);

/**
 * Carry out a planned sync.
 *
 * 1. The uploads, `SYNC_CONCURRENCY` at a time. Each failure is kept and
 *    the others are tried, except a failure every upload would meet (the
 *    zone's password refused, the endpoint refused, the region
 *    unsupported): that stops the rest, as `SyncStopped`.
 * 2. Any failed upload: no second listing, nothing removed.
 * 3. The zone is listed again. An upload it does not show with its length
 *    and checksum is in `unverified`, and nothing is removed; a listing
 *    that fails is `SyncStopped`, with every upload in `accepted`. A plan
 *    with nothing to upload lists nothing again and goes straight to its
 *    removals.
 * 4. The removals, `SYNC_CONCURRENCY` at a time, every one tried.
 *
 * **Nothing is removed from a zone until a listing shows every uploaded
 * file there with its checksum.** Interrupted: the uploads under way are
 * cut, and nothing is removed.
 *
 * What it is given must be what `planAssets` made: anything else is a
 * defect, before anything is sent.
 */
export const carryOutSync = (
  planned: PlannedSync,
): Effect.Effect<SyncOutcome, SyncStopped, StoredAssets | LocalAssets> => {
  if (!PlannedSync.is(planned)) {
    return Effect.dieMessage(
      "carryOutSync was given what planAssets did not make.",
    );
  }
  const { access, directory, plan } = planned;
  return Effect.gen(function* () {
    const local = yield* LocalAssets;
    const stored = yield* StoredAssets;

    const accepted = yield* Ref.make<ReadonlyArray<AssetPath>>([]);
    const failed = yield* Ref.make<ReadonlyArray<FailedUpload>>([]);
    const upload = (asset: LocalAsset): Effect.Effect<void, Stopping> =>
      stored.upload(access, asset, local.read(directory, asset)).pipe(
        Effect.zipRight(Ref.update(accepted, (held) => [...held, asset.path])),
        Effect.catchAll((failure) =>
          stopping(failure)
            ? Effect.fail(failure)
            : Ref.update(failed, (held) => [
                ...held,
                { path: asset.path, failure },
              ]),
        ),
      );
    // A stopping failure fails the whole: the uploads under way are interrupted, and have ended, before it is answered.
    yield* Effect.forEach(plan.upload, upload, {
      concurrency: SYNC_CONCURRENCY,
      discard: true,
    }).pipe(
      Effect.catchAll((cause) =>
        Effect.flatMap(Ref.get(accepted), (held) =>
          Effect.fail(new SyncStopped({ cause, accepted: inOrder(held) })),
        ),
      ),
    );

    const uploaded = inOrder(yield* Ref.get(accepted));
    const failedUploads = [...(yield* Ref.get(failed))].sort((a, b) =>
      byPath(a.path, b.path),
    );
    const outcome = (
      rest: Pick<
        SyncOutcome,
        "unverified" | "removed" | "alreadyGone" | "failedRemovals"
      >,
    ): SyncOutcome => ({
      uploaded,
      failedUploads,
      unchanged: plan.unchanged,
      keptForFolding: plan.keptForFolding,
      keptAsDirectory: plan.keptAsDirectory,
      foldedTogether: plan.foldedTogether,
      ...rest,
    });
    const nothingRemoved = {
      removed: [],
      alreadyGone: [],
      failedRemovals: [],
    };
    if (failedUploads.length > 0) {
      return outcome({ unverified: [], ...nothingRemoved });
    }

    if (plan.upload.length > 0) {
      const listed = yield* Effect.mapError(
        stored.list(access, ownsName),
        (cause) => new SyncStopped({ cause, accepted: uploaded }),
      );
      const missing = unverified(plan.upload, listed).map(({ path }) => path);
      if (missing.length > 0) {
        return outcome({ unverified: inOrder(missing), ...nothingRemoved });
      }
    }

    const answers = yield* Effect.forEach(
      plan.remove,
      (path) =>
        Effect.map(Effect.either(stored.remove(access, path)), (answer) => ({
          path,
          answer,
        })),
      { concurrency: SYNC_CONCURRENCY },
    );
    return outcome({
      unverified: [],
      removed: answers.flatMap(({ path, answer }) =>
        Either.isRight(answer) && answer.right ? [path] : [],
      ),
      alreadyGone: answers.flatMap(({ path, answer }) =>
        Either.isRight(answer) && !answer.right ? [path] : [],
      ),
      failedRemovals: answers.flatMap(({ path, answer }) =>
        Either.isLeft(answer) ? [{ path, failure: answer.left }] : [],
      ),
    });
  });
};
