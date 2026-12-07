import { Effect } from "effect";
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
          new ZoneMarkedForAnother({ zone: access.zone, script }),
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
