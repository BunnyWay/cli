import { Either, Option } from "effect";
import type {
  PullZone,
  PullZoneConsentReason,
  StorageOriginId,
} from "../domain/pull-zone.ts";
import {
  type RuleReadOnly,
  type RuleStep,
  rulePlan,
  type ScriptRule,
} from "../domain/script-rule.ts";

const made = Symbol("PullZonePlan");

/**
 * What a pull zone that exists needs, to serve a storage zone's files and
 * run a script: the zone as it was read, whether its origin is to be
 * replaced, the rule steps, the rules passed over, and what of it must be
 * consented to. Only `pullZonePlan` makes one, and `carryOutPullZone`
 * refuses anything else before it sends anything: a list of steps made by
 * hand cannot reach a zone, and a plan cannot be carried out for another
 * storage zone than the one it was made with.
 *
 * Frozen down to its lists: what was planned stays what is carried out.
 */
export class PullZonePlan {
  readonly #made = made;
  /** The zone, as it was read for the script. */
  readonly zone: PullZone;
  /** `use`: the zone serves from the storage zone already. `repoint`: its origin is to be replaced. */
  readonly origin: "use" | "repoint";
  /** The rule writes, in order. */
  readonly rules: ReadonlyArray<RuleStep>;
  /** Rules of a kind beside the one taken: left alone. */
  readonly duplicates: ReadonlyArray<ScriptRule>;
  /** What the plan would do that needs a yes first. Empty: nothing does. */
  readonly consent: ReadonlyArray<PullZoneConsentReason>;
  /** The storage zone the plan was made with; none when it did not exist yet. */
  readonly storageZone: Option.Option<StorageOriginId>;

  /** @internal */
  constructor(
    token: typeof made,
    given: {
      readonly zone: PullZone;
      readonly origin: "use" | "repoint";
      readonly rules: ReadonlyArray<RuleStep>;
      readonly duplicates: ReadonlyArray<ScriptRule>;
      readonly consent: ReadonlyArray<PullZoneConsentReason>;
      readonly storageZone: Option.Option<StorageOriginId>;
    },
  ) {
    if (token !== this.#made) {
      throw new Error("A PullZonePlan is made by pullZonePlan.");
    }
    const { zone } = given;
    // Copies, so that freezing reaches nothing the caller still holds.
    this.zone = Object.freeze({
      ...zone,
      origin: Object.freeze({ ...zone.origin }),
      hostname: Object.freeze({ ...zone.hostname }),
      rules: Object.freeze(
        zone.rules.map((rule) => Object.freeze({ ...rule })),
      ),
      readFor: Object.freeze({ ...zone.readFor }),
    });
    this.origin = given.origin;
    this.rules = Object.freeze(
      given.rules.map((step) =>
        Object.freeze({ ...step, script: Object.freeze({ ...step.script }) }),
      ),
    );
    this.duplicates = Object.freeze(
      given.duplicates.map((rule) => Object.freeze({ ...rule })),
    );
    this.consent = Object.freeze(
      given.consent.map((reason) => Object.freeze({ ...reason })),
    );
    this.storageZone = given.storageZone;
    Object.freeze(this);
  }

  static is(value: unknown): value is PullZonePlan {
    return typeof value === "object" && value !== null && #made in value;
  }
}

/**
 * Plan what a pull zone that exists needs. Pure: it reads nothing and
 * sends nothing. `zone` was read for the script (`readFor`), which is the
 * script its rules are planned for.
 *
 * `storageZone` is the storage zone the files are in, or none when it
 * does not exist yet. The zone is `use` when its origin is that storage
 * zone, and `repoint` for any other origin, and always when the storage
 * zone does not exist yet: whatever the zone serves from then, it is not
 * a zone that is still to be created.
 *
 * `consent` holds `repoints` for a zone to repoint, and `replaces-rule`
 * for each rule step that takes a rule over from another script. Adding a
 * rule, and updating a rule that already runs this script, need no yes.
 *
 * `RuleReadOnly` when a rule to update is one the API marks read-only: no
 * plan is made, so nothing of the zone is written.
 */
export const pullZonePlan = (
  zone: PullZone,
  storageZone: Option.Option<StorageOriginId>,
): Either.Either<PullZonePlan, RuleReadOnly> =>
  Either.map(rulePlan(zone.rules, zone.readFor), ({ steps, duplicates }) => {
    const origin =
      Option.isSome(storageZone) &&
      zone.origin.kind === "storage" &&
      zone.origin.id === storageZone.value
        ? "use"
        : "repoint";
    const consent: PullZoneConsentReason[] =
      origin === "repoint" ? [{ reason: "repoints" }] : [];
    for (const step of steps) {
      if (step.action === "update" && Option.isSome(step.replaces)) {
        consent.push({
          reason: "replaces-rule",
          kind: step.kind,
          otherScript: step.replaces.value,
        });
      }
    }
    return new PullZonePlan(made, {
      zone,
      origin,
      rules: steps,
      duplicates,
      consent,
      storageZone,
    });
  });
