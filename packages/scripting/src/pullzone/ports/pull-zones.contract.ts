import { expect } from "bun:test";
import { defineContract } from "@bunny.net/effect-kit/testing";
import { Effect, Option } from "effect";
import type { PullZoneId, ZoneHostname } from "../domain/hostname.ts";
import {
  type PullZone,
  type PullZoneName,
  PullZoneUnread,
  pullZoneNameFrom,
  type StorageOriginId,
} from "../domain/pull-zone.ts";
import {
  type RuleScript,
  RuleUnreadable,
  ruleGuidFrom,
  type ScriptRule,
} from "../domain/script-rule.ts";
import type { PullZonesService } from "./pull-zones.ts";

/** What a `PullZones` contract case is handed. */
export interface PullZonesSubject {
  readonly zones: PullZonesService;
  /** A zone the account has: its id, its name (longer than one letter) and its system hostname, as the port is to answer them. It serves from no storage zone and has no rule. */
  readonly existing: {
    readonly id: PullZoneId;
    readonly name: PullZoneName;
    readonly hostname: ZoneHostname;
  };
  /** An id the account has no pull zone under. */
  readonly missing: PullZoneId;
  /** A storage zone the account has, and an id it has none under. */
  readonly storageZone: StorageOriginId;
  readonly missingStorageZone: StorageOriginId;
  /** Two scripts: the one the zones are read for, and another. */
  readonly script: RuleScript;
  readonly otherScript: RuleScript;
  /** Takes the existing zone's system hostname away, past the port. */
  readonly withoutSystemHostname: Effect.Effect<void>;
  /** Gives the existing zone a rule that is not ours in kind, past the port. */
  readonly plantOtherRule: Effect.Effect<void>;
  /** Gives the existing zone a rule of ours in kind whose `Guid` is no UUID, past the port. */
  readonly plantUnreadableRule: Effect.Effect<void>;
  /** Marks every rule of the existing zone read-only, past the port. */
  readonly markRulesReadOnly: Effect.Effect<void>;
}

const zoneNamed = (text: string): PullZoneName =>
  Option.getOrThrow(pullZoneNameFrom(text));

const FRESH = zoneNamed("fresh-pull-zone");

/** A `Guid` in the UUID grammar that no implementation gives a rule: theirs hold decimal digits only. */
const ABSENT = Option.getOrThrow(
  ruleGuidFrom("00000000-0000-4000-8000-00000000ffff"),
);

/** A rule as the deploy put it for a script, whatever its `Guid`. */
const putFor = (
  kind: ScriptRule["kind"],
  script: RuleScript,
  rest: Partial<ScriptRule> = {},
) => ({
  kind,
  script: script.id,
  enabled: true,
  readOnly: false,
  exact: true,
  ...rest,
});

/** The zone's rules without their `Guid`s, which each implementation makes its own way. */
const rulesOf = (zone: PullZone) =>
  zone.rules.map(({ guid: _guid, ...rest }) => rest);

/** The one rule of a kind, or a defect. */
const ruleOf = (zone: PullZone, kind: ScriptRule["kind"]): ScriptRule => {
  const found = zone.rules.filter((rule) => rule.kind === kind);
  const [only] = found;
  if (only === undefined || found.length !== 1) {
    throw new Error(`the zone has ${found.length} rules of kind ${kind}`);
  }
  return only;
};

export const pullZonesContract = defineContract<PullZonesSubject>("PullZones", {
  "a zone is read by its id for a script: its name, its system hostname, an origin that is no storage zone, and no rule":
    (s) =>
      Effect.gen(function* () {
        expect(yield* s.zones.byId(s.existing.id, s.script)).toEqual({
          id: s.existing.id,
          name: s.existing.name,
          origin: { kind: "other" },
          hostname: s.existing.hostname,
          rules: [],
          otherRules: 0,
          readFor: s.script,
        });
      }),

  "an id the account has no zone under is PullZoneNotFound, naming the id": (
    s,
  ) =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(s.zones.byId(s.missing, s.script));
      expect(failure).toMatchObject({
        _tag: "PullZoneNotFound",
        zone: s.missing,
      });
    }),

  "a zone with no system hostname is PullZoneUnread, read by its id or found by its name":
    (s) =>
      Effect.gen(function* () {
        yield* s.withoutSystemHostname;
        const unread = new PullZoneUnread({ missing: "hostname" });
        expect(
          yield* Effect.flip(s.zones.byId(s.existing.id, s.script)),
        ).toEqual(unread);
        expect(
          yield* Effect.flip(s.zones.byName(s.existing.name, s.script)),
        ).toEqual(unread);
      }),

  "a zone is found by its whole name, and is the zone its id reads": (s) =>
    Effect.gen(function* () {
      const found = yield* s.zones.byName(s.existing.name, s.script);
      expect(found).toEqual([yield* s.zones.byId(s.existing.id, s.script)]);
    }),

  "the start of a name, a longer name and the name in other letter case are not found":
    (s) =>
      Effect.gen(function* () {
        const name = s.existing.name;
        for (const other of [
          name.slice(0, -1),
          name.slice(1),
          `${name}s`,
          `x${name}`,
          name.toUpperCase(),
        ]) {
          expect(other).not.toBe(name);
          expect(yield* s.zones.byName(zoneNamed(other), s.script)).toEqual([]);
        }
      }),

  "a zone added is then found by its name: one zone, with the storage zone as its origin, a system hostname of its own and no rule":
    (s) =>
      Effect.gen(function* () {
        expect(yield* s.zones.byName(FRESH, s.script)).toEqual([]);
        expect(
          yield* s.zones.add({ name: FRESH, storageZoneId: s.storageZone }),
        ).toBeUndefined();
        const found = yield* s.zones.byName(FRESH, s.script);
        expect(found).toHaveLength(1);
        const [zone] = found;
        if (zone === undefined) throw new Error("the zone was not found");
        expect(zone).toMatchObject({
          name: FRESH,
          origin: { kind: "storage", id: s.storageZone },
          rules: [],
          otherRules: 0,
          readFor: s.script,
        });
        expect(zone.id).not.toBe(s.existing.id);
        expect(zone.hostname).toMatchObject({
          name: `${FRESH}.b-cdn.test`,
          system: true,
        });
        // Read by the id it was given, it is the same zone; and the zone that was there is as it was.
        expect(yield* s.zones.byId(zone.id, s.script)).toEqual(zone);
        expect((yield* s.zones.byId(s.existing.id, s.script)).origin).toEqual({
          kind: "other",
        });
      }),

  "a name in use is the API's refusal, a 400, and nothing is added": (s) =>
    Effect.gen(function* () {
      expect(
        yield* Effect.flip(
          s.zones.add({ name: s.existing.name, storageZoneId: s.storageZone }),
        ),
      ).toMatchObject({ _tag: "ApiRejected", status: 400 });
      const found = yield* s.zones.byName(s.existing.name, s.script);
      expect(found.map((zone) => zone.id)).toEqual([s.existing.id]);
    }),

  "a storage zone that is not there is the API's refusal, a 400, for an add and for serveFrom, and nothing is written":
    (s) =>
      Effect.gen(function* () {
        expect(
          yield* Effect.flip(
            s.zones.add({ name: FRESH, storageZoneId: s.missingStorageZone }),
          ),
        ).toMatchObject({ _tag: "ApiRejected", status: 400 });
        expect(yield* s.zones.byName(FRESH, s.script)).toEqual([]);
        expect(
          yield* Effect.flip(
            s.zones.serveFrom(s.existing.id, s.missingStorageZone),
          ),
        ).toMatchObject({ _tag: "ApiRejected", status: 400 });
        expect((yield* s.zones.byId(s.existing.id, s.script)).origin).toEqual({
          kind: "other",
        });
      }),

  "serveFrom makes the zone's origin the storage zone, by its type and its id, and changes nothing else of it":
    (s) =>
      Effect.gen(function* () {
        const before = yield* s.zones.byId(s.existing.id, s.script);
        expect(
          yield* s.zones.serveFrom(s.existing.id, s.storageZone),
        ).toBeUndefined();
        expect(yield* s.zones.byId(s.existing.id, s.script)).toEqual({
          ...before,
          origin: { kind: "storage", id: s.storageZone },
        });
        // A second time changes nothing.
        yield* s.zones.serveFrom(s.existing.id, s.storageZone);
        expect((yield* s.zones.byId(s.existing.id, s.script)).origin).toEqual({
          kind: "storage",
          id: s.storageZone,
        });
      }),

  "a write to a zone that is not there is the API's refusal, a 404: serveFrom, and a rule":
    (s) =>
      Effect.gen(function* () {
        expect(
          yield* Effect.flip(s.zones.serveFrom(s.missing, s.storageZone)),
        ).toMatchObject({ _tag: "ApiRejected", status: 404 });
        expect(
          yield* Effect.flip(
            s.zones.putRule(s.missing, {
              action: "add",
              kind: "404",
              script: s.script,
            }),
          ),
        ).toMatchObject({ _tag: "ApiRejected", status: 404 });
      }),

  "a rule added is then read, enabled and exact for its script; the second kind is added beside it":
    (s) =>
      Effect.gen(function* () {
        const { id } = s.existing;
        expect(
          yield* s.zones.putRule(id, {
            action: "add",
            kind: "404",
            script: s.script,
          }),
        ).toBeUndefined();
        expect(rulesOf(yield* s.zones.byId(id, s.script))).toEqual([
          putFor("404", s.script),
        ]);
        yield* s.zones.putRule(id, {
          action: "add",
          kind: "POST",
          script: s.script,
        });
        const zone = yield* s.zones.byId(id, s.script);
        expect(rulesOf(zone)).toEqual([
          putFor("404", s.script),
          putFor("POST", s.script),
        ]);
        expect(zone.otherRules).toBe(0);
        expect(ruleOf(zone, "404").guid).not.toBe(ruleOf(zone, "POST").guid);
        // Read for another script, the same rules run the first, and are not that script's.
        expect(rulesOf(yield* s.zones.byId(id, s.otherScript))).toEqual([
          putFor("404", s.script, { exact: false }),
          putFor("POST", s.script, { exact: false }),
        ]);
      }),

  "a rule updated by its Guid then runs the script of the update, under the same Guid, and no rule is added":
    (s) =>
      Effect.gen(function* () {
        const { id } = s.existing;
        yield* s.zones.putRule(id, {
          action: "add",
          kind: "404",
          script: s.otherScript,
        });
        yield* s.zones.putRule(id, {
          action: "add",
          kind: "POST",
          script: s.otherScript,
        });
        const before = yield* s.zones.byId(id, s.script);
        expect(rulesOf(before)).toEqual([
          putFor("404", s.otherScript, { exact: false }),
          putFor("POST", s.otherScript, { exact: false }),
        ]);
        const taken = ruleOf(before, "404");
        expect(
          yield* s.zones.putRule(id, {
            action: "update",
            kind: "404",
            script: s.script,
            guid: taken.guid,
            replaces: Option.some(s.otherScript.id),
          }),
        ).toBeUndefined();
        const after = yield* s.zones.byId(id, s.script);
        expect(after.rules).toEqual([
          { ...putFor("404", s.script), guid: taken.guid },
          ruleOf(before, "POST"),
        ]);
      }),

  "an update of a rule the zone does not have is the API's refusal, a 404, and the zone's rules are as they were":
    (s) =>
      Effect.gen(function* () {
        const { id } = s.existing;
        yield* s.zones.putRule(id, {
          action: "add",
          kind: "404",
          script: s.script,
        });
        const before = yield* s.zones.byId(id, s.script);
        expect(before.rules.map((rule) => rule.guid)).not.toContain(ABSENT);
        expect(
          yield* Effect.flip(
            s.zones.putRule(id, {
              action: "update",
              kind: "404",
              script: s.otherScript,
              guid: ABSENT,
              replaces: Option.none(),
            }),
          ),
        ).toMatchObject({ _tag: "ApiRejected", status: 404 });
        expect(yield* s.zones.byId(id, s.script)).toEqual(before);
      }),

  "a rule that is not ours in kind is counted and not kept; a rule of ours beside it is read":
    (s) =>
      Effect.gen(function* () {
        yield* s.plantOtherRule;
        const { id } = s.existing;
        expect(yield* s.zones.byId(id, s.script)).toMatchObject({
          rules: [],
          otherRules: 1,
        });
        yield* s.zones.putRule(id, {
          action: "add",
          kind: "POST",
          script: s.script,
        });
        const zone = yield* s.zones.byId(id, s.script);
        expect(rulesOf(zone)).toEqual([putFor("POST", s.script)]);
        expect(zone.otherRules).toBe(1);
      }),

  "a rule of ours in kind that cannot be read is RuleUnreadable, read by the zone's id or found by its name":
    (s) =>
      Effect.gen(function* () {
        yield* s.plantUnreadableRule;
        const unreadable = new RuleUnreadable({ kind: "404" });
        expect(
          yield* Effect.flip(s.zones.byId(s.existing.id, s.script)),
        ).toEqual(unreadable);
        expect(
          yield* Effect.flip(s.zones.byName(s.existing.name, s.script)),
        ).toEqual(unreadable);
      }),

  "a rule marked read-only is read as such, and an update of it is the API's refusal, a 400, that leaves it as it was":
    (s) =>
      Effect.gen(function* () {
        const { id } = s.existing;
        yield* s.zones.putRule(id, {
          action: "add",
          kind: "404",
          script: s.otherScript,
        });
        yield* s.markRulesReadOnly;
        const before = yield* s.zones.byId(id, s.script);
        expect(rulesOf(before)).toEqual([
          putFor("404", s.otherScript, { readOnly: true, exact: false }),
        ]);
        expect(
          yield* Effect.flip(
            s.zones.putRule(id, {
              action: "update",
              kind: "404",
              script: s.script,
              guid: ruleOf(before, "404").guid,
              replaces: Option.some(s.otherScript.id),
            }),
          ),
        ).toMatchObject({ _tag: "ApiRejected", status: 400 });
        expect(yield* s.zones.byId(id, s.script)).toEqual(before);
      }),
});
