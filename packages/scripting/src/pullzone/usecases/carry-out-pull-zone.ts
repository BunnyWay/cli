import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Data, Effect, Option } from "effect";
import type { PullZoneId, ZoneHostname } from "../domain/hostname.ts";
import type {
  PullZoneConsentReason,
  PullZoneName,
  StorageOriginId,
} from "../domain/pull-zone.ts";
import type { RuleStep } from "../domain/script-rule.ts";
import { PullZones } from "../ports/pull-zones.ts";
import { PullZonePlan } from "./plan-pull-zone.ts";

/**
 * The plan needs a yes it was not given. Nothing was sent: no origin, no
 * rule. `reasons` is the plan's own `consent`.
 */
export class PullZoneNotConsented extends Data.TaggedError(
  "PullZoneNotConsented",
)<{
  readonly reasons: ReadonlyArray<PullZoneConsentReason>;
}> {}

/** One write to a pull zone that worked: its origin replaced, or one rule step. */
export type PullZoneWrite =
  | { readonly write: "origin" }
  | { readonly write: "rule"; readonly step: RuleStep };

/**
 * A write to the pull zone failed, and the rest were not tried. The use
 * case's own failure: the port's failures have no field for what went
 * before, and a caller must be able to say how far the zone got.
 *
 * `done` is the writes that worked, in order: the origin, then each rule.
 * Empty when the first write is what failed. Only an error table reads
 * `cause`.
 */
export class PullZoneStopped extends Data.TaggedError("PullZoneStopped")<{
  readonly id: PullZoneId;
  /** What stopped it: a failure of the kit's, from which the adapter took every answer's body. */
  readonly cause: RemoteFailure;
  readonly done: ReadonlyArray<PullZoneWrite>;
}> {}

/** What setting a pull zone up did. */
export interface PullZoneOutcome {
  readonly id: PullZoneId;
  /** The zone's name, as the API has it. */
  readonly name: PullZoneName;
  /** The zone's system hostname: where it answers. */
  readonly hostname: ZoneHostname;
  /** The writes made, in order; empty for a zone that needed nothing. */
  readonly did: ReadonlyArray<PullZoneWrite>;
}

/**
 * Carry out a pull zone's plan, for the storage zone the files are in.
 *
 * Before anything is sent: a plan whose `consent` is not empty is carried
 * out only when `consented` is true, else it fails with
 * `PullZoneNotConsented`. Whoever passes `true` has asked, or was told to
 * answer yes; a plan with nothing to consent to takes either.
 *
 * Then `serveFrom`, when the plan repoints; then each rule step, one
 * after another in the plan's order. The first write that fails stops
 * the rest, as `PullZoneStopped` with what was done before it.
 *
 * What it is given must be what `pullZonePlan` made, and
 * `storageZoneId` the storage zone the plan was made with: anything else
 * is a defect, before anything is sent. A plan made when the storage
 * zone did not exist yet takes any: it repoints, whatever the id.
 *
 * What it does not promise: that the zone is as it was planned. A rule
 * added by another deploy in between is not seen, and a second rule of
 * the kind is then put beside it.
 */
export const carryOutPullZone = (
  plan: PullZonePlan,
  storageZoneId: StorageOriginId,
  given: { readonly consented: boolean },
): Effect.Effect<
  PullZoneOutcome,
  PullZoneNotConsented | PullZoneStopped,
  PullZones
> => {
  if (!PullZonePlan.is(plan)) {
    return Effect.dieMessage(
      "carryOutPullZone was given what pullZonePlan did not make.",
    );
  }
  if (
    Option.isSome(plan.storageZone) &&
    plan.storageZone.value !== storageZoneId
  ) {
    return Effect.dieMessage(
      "carryOutPullZone was given another storage zone than the one the plan was made with.",
    );
  }
  const { zone, origin, rules, consent } = plan;
  // Only `true` itself consents: a value that is merely truthy, past the types, does not.
  if (consent.length > 0 && given.consented !== true) {
    return Effect.fail(new PullZoneNotConsented({ reasons: consent }));
  }
  return Effect.gen(function* () {
    const zones = yield* PullZones;
    const done: PullZoneWrite[] = [];
    const stopped = (cause: RemoteFailure) =>
      new PullZoneStopped({ id: zone.id, cause, done: [...done] });
    if (origin === "repoint") {
      yield* Effect.mapError(zones.serveFrom(zone.id, storageZoneId), stopped);
      done.push({ write: "origin" });
    }
    yield* Effect.forEach(
      rules,
      (step) =>
        Effect.zipRight(
          Effect.mapError(zones.putRule(zone.id, step), stopped),
          Effect.sync(() => {
            done.push({ write: "rule", step });
          }),
        ),
      { concurrency: 1, discard: true },
    );
    return { id: zone.id, name: zone.name, hostname: zone.hostname, did: done };
  });
};
