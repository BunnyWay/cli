import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Context, type Effect } from "effect";
import type { PullZoneId, PullZoneNotFound } from "../domain/hostname.ts";
import type {
  PullZone,
  PullZoneName,
  PullZoneUnread,
  StorageOriginId,
} from "../domain/pull-zone.ts";
import type {
  RuleScript,
  RuleStep,
  RuleUnreadable,
} from "../domain/script-rule.ts";

/**
 * The pull zones of the account, as a deploy with assets needs them: read
 * for a script, added, made to serve from a storage zone, and given the
 * rules that run the script.
 *
 * A read takes the script the zone is read for: a zone's rules are
 * compared with that script where they are read, and what is answered
 * holds the comparison, never a rule's text.
 *
 * What the port does not promise, because it cannot know it: that a name
 * no zone was found under is free, that a write is for the state the zone
 * was read in, and that a storage zone a pull zone is pointed at holds
 * anything. Over the API each write to a zone or a rule that is not
 * there, or that the API will not change, is the API's refusal, as it
 * sent it.
 */
export interface PullZonesService {
  /**
   * The zone of this id, read for `script`. `PullZoneNotFound` when the
   * account has no zone under the id; `PullZoneUnread` when the API
   * answers a zone with no id, no name or no system hostname;
   * `RuleUnreadable` when one of its rules is ours in kind and cannot be
   * read.
   */
  readonly byId: (
    id: PullZoneId,
    script: RuleScript,
  ) => Effect.Effect<
    PullZone,
    PullZoneNotFound | PullZoneUnread | RuleUnreadable | RemoteFailure
  >;
  /**
   * Every zone of exactly this name (`named`), each read for `script`,
   * in the API's order; none when no zone has the name. A zone whose
   * name starts with it or holds it is another zone. For the read after
   * an `add`, which answers no id: the caller tells its zone from
   * another of the same name by its origin.
   *
   * Only the API's first page of a search for the name is looked at: a
   * zone beyond it is not found.
   */
  readonly byName: (
    name: PullZoneName,
    script: RuleScript,
  ) => Effect.Effect<
    ReadonlyArray<PullZone>,
    PullZoneUnread | RuleUnreadable | RemoteFailure
  >;
  /**
   * Adds a zone of this name that serves from this storage zone. It
   * answers nothing, as the API does: a `byName` of the name then finds
   * the zone, with that storage zone as its origin and no rule.
   */
  readonly add: (zone: {
    readonly name: PullZoneName;
    readonly storageZoneId: StorageOriginId;
  }) => Effect.Effect<void, RemoteFailure>;
  /** Makes the zone serve from this storage zone, whatever it served from. A `byId` of the zone then shows that storage zone as its origin. */
  readonly serveFrom: (
    id: PullZoneId,
    storageZoneId: StorageOriginId,
  ) => Effect.Effect<void, RemoteFailure>;
  /**
   * Carries out one rule step on the zone: adds the rule of the step's
   * kind for its script, or makes the rule of the step's `Guid` that
   * rule. A `byId` of the zone for that script then shows the rule,
   * enabled and exact; an update keeps the rule's `Guid`.
   */
  readonly putRule: (
    id: PullZoneId,
    step: RuleStep,
  ) => Effect.Effect<void, RemoteFailure>;
}

/** The pull zones of the account, their origin and their rules. */
export class PullZones extends Context.Tag("@bunny.net/scripting/PullZones")<
  PullZones,
  PullZonesService
>() {}
