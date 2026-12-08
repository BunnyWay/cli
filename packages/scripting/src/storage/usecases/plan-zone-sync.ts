import { Duration, Effect, Either } from "effect";
import type { StorageAccess } from "../domain/access.ts";
import { AssetsDirectory } from "../domain/assets-directory.ts";
import {
  type StorageFailure,
  ZoneMarkedForAnother,
  ZoneMarkerUnreadable,
} from "../domain/failures.ts";
import type { AssetsFailure } from "../domain/local-failures.ts";
import {
  type MarkedScript,
  type SyncStanding,
  standingOf,
} from "../domain/marker.ts";
import {
  type ConsentReason,
  consentOf,
  type SyncPlan,
} from "../domain/sync-plan.ts";
import type { LocalAssets } from "../ports/local-assets.ts";
import type { StoredAssets } from "../ports/stored-assets.ts";
import { ZoneMarker } from "../ports/zone-marker.ts";
import { planAssets } from "./plan-assets.ts";

const made = Symbol("PlannedSync");

/**
 * A sync that was planned: the zone it was planned for, the directory it
 * was planned from, the script it is for, what the zone's marker said of
 * that script, what it would do, and what of it must be consented to.
 * Only `planZoneSync` makes one, and `carryOutSync` refuses anything else
 * before it sends anything: a plan cannot be carried out on another zone,
 * a list made by hand cannot reach a removal, and a zone marked for
 * another script has no plan at all.
 *
 * Frozen down to its lists: what was planned stays what is carried out.
 */
export class PlannedSync {
  readonly #made = made;
  readonly access: StorageAccess;
  readonly directory: AssetsDirectory;
  /** The script the zone's files are synced for. */
  readonly script: MarkedScript;
  /** What the marker said when the sync was planned: the zone is this script's, or it has no marker. */
  readonly standing: SyncStanding;
  readonly plan: SyncPlan;
  /** What the sync would do that needs a yes first. Empty: nothing does. */
  readonly consent: ReadonlyArray<ConsentReason>;

  /** @internal */
  constructor(
    token: typeof made,
    given: {
      readonly access: StorageAccess;
      readonly directory: AssetsDirectory;
      readonly script: MarkedScript;
      readonly standing: SyncStanding;
      readonly plan: SyncPlan;
      readonly consent: ReadonlyArray<ConsentReason>;
    },
  ) {
    if (token !== this.#made) {
      throw new Error("A PlannedSync is made by planZoneSync.");
    }
    const { plan } = given;
    // Copies, so that freezing reaches nothing the caller still holds. The password is the redacted value itself: it is opaque, and stays so.
    this.access = Object.freeze({ ...given.access });
    this.directory = given.directory;
    this.script = given.script;
    this.standing = given.standing;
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
    this.consent = Object.freeze([...given.consent]);
    Object.freeze(this);
  }

  static is(value: unknown): value is PlannedSync {
    return typeof value === "object" && value !== null && #made in value;
  }
}

/**
 * Plan the sync of an assets directory to a storage zone, for one script.
 * It reads only.
 *
 * 1. The zone's marker is read. A zone marked for another script fails
 *    with `ZoneMarkedForAnother`, and a file at the marker's path that is
 *    no marker with `ZoneMarkerUnreadable`: **before the directory is
 *    walked and before any listing**, so nothing of another script's zone
 *    is listed. No confirmation answers either.
 * 2. The directory is walked and the zone listed (`planAssets`).
 * 3. What needs a yes is worked out from the two (`consentOf`).
 *
 * `access` is the zone: its name, its region and its password.
 *
 * What it does not promise: that the marker is the same when the plan is
 * carried out. Another deploy may mark the zone in between.
 */
export const planZoneSync = (
  access: StorageAccess,
  directory: AssetsDirectory,
  script: MarkedScript,
): Effect.Effect<
  PlannedSync,
  AssetsFailure | StorageFailure | ZoneMarkedForAnother | ZoneMarkerUnreadable,
  StoredAssets | LocalAssets | ZoneMarker
> => {
  if (!AssetsDirectory.is(directory)) {
    return Effect.dieMessage(
      "planZoneSync was given a directory judgedDirectory did not make.",
    );
  }
  return Effect.gen(function* () {
    const marker = yield* ZoneMarker;
    const read = standingOf(yield* marker.read(access), script);
    let standing: SyncStanding;
    switch (read) {
      case "another":
        return yield* Effect.fail(
          new ZoneMarkedForAnother({ zone: access.zone }),
        );
      case "unreadable":
        return yield* Effect.fail(
          new ZoneMarkerUnreadable({ zone: access.zone }),
        );
      case "ours":
      case "unmarked":
        standing = read;
    }
    const { plan, held } = yield* planAssets(access, directory);
    return new PlannedSync(made, {
      access,
      directory,
      script,
      standing,
      plan,
      consent: consentOf(standing, plan, held),
    });
  });
};

/** The waits between attempts to plan the sync of a zone this run created, in order: 31 s in all. A storage host was seen refusing a new zone's password at first and accepting it within about 10 s (2026-12-07). */
const CREATED_ZONE_WAITS: ReadonlyArray<Duration.Duration> = [
  1, 2, 4, 4, 4, 4, 4, 4, 4,
].map((seconds) => Duration.seconds(seconds));

const CREATED_ZONE_ATTEMPTS = CREATED_ZONE_WAITS.length + 1;

const CREATED_ZONE_TOTAL = CREATED_ZONE_WAITS.reduce(
  (total, wait) => Duration.sum(total, wait),
  Duration.zero,
);

/** Before a wait: the attempt that follows it (2 to 10) and how many there are. */
export interface CreatedZoneWait {
  readonly next: number;
  readonly attempts: number;
  readonly wait: Duration.Duration;
  /** The sum of CREATED_ZONE_WAITS: the most the attempts are waited for, in all. */
  readonly total: Duration.Duration;
}

/**
 * Plan the sync of a storage zone **the caller created in this run**, as
 * `planZoneSync` plans it, and try again while the storage host refuses the
 * new zone's password: a storage host was seen refusing it at first. Each
 * attempt is the whole of `planZoneSync` (the marker read, the walk, the
 * listing), which reads only. `ZonePasswordRefused` is tried again, after
 * each wait of `CREATED_ZONE_WAITS` in turn; any other failure, and the
 * refusal at the last attempt, is the failure.
 *
 * `onWait` is called before each wait, and only then: never when an
 * attempt succeeds, never after the last attempt, never for a failure that
 * stops. It is how the caller says that it waits; this prints nothing.
 *
 * The precondition is the caller's: a zone that existed before the run is
 * planned with `planZoneSync`. Given one, a refused password would be
 * waited on for 31 s before it failed.
 */
export const planCreatedZoneSync = (
  access: StorageAccess,
  directory: AssetsDirectory,
  script: MarkedScript,
  onWait: (wait: CreatedZoneWait) => Effect.Effect<void>,
): Effect.Effect<
  PlannedSync,
  AssetsFailure | StorageFailure | ZoneMarkedForAnother | ZoneMarkerUnreadable,
  StoredAssets | LocalAssets | ZoneMarker
> =>
  Effect.gen(function* () {
    // A loop and not Effect.retry: Schedule.tapOutput runs once more after the last attempt, and for a failure that is not retried.
    for (let attempt = 1; ; attempt += 1) {
      const planned = yield* Effect.either(
        planZoneSync(access, directory, script),
      );
      if (Either.isRight(planned)) return planned.right;
      const wait = CREATED_ZONE_WAITS[attempt - 1];
      if (planned.left._tag !== "ZonePasswordRefused" || wait === undefined) {
        return yield* Effect.fail(planned.left);
      }
      yield* onWait({
        next: attempt + 1,
        attempts: CREATED_ZONE_ATTEMPTS,
        wait,
        total: CREATED_ZONE_TOTAL,
      });
      yield* Effect.sleep(wait);
    }
  });
