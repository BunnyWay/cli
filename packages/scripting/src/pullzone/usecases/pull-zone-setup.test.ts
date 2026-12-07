import { describe, expect } from "bun:test";
import { ApiRejected, ApiUnreachable } from "@bunny.net/effect-kit/api";
import { effectTest } from "@bunny.net/effect-kit/testing";
import {
  Cause,
  Deferred,
  Effect,
  Either,
  Exit,
  Fiber,
  Layer,
  Option,
} from "effect";
import {
  SEEDED_ZONES,
  seededAccount,
  seededPullZones,
  seededZoneSettings,
} from "../../testing/account.ts";
import { IDS } from "../../testing/fake-api/seed.ts";
import { createFakeStorage } from "../../testing/fake-api/storage.ts";
import { memoryStore } from "../../testing/memory/account.ts";
import { memoryPullZonesPort } from "../../testing/memory/pull-zones.ts";
import {
  type PullZone,
  PullZoneUnread,
  pullZoneNameFrom,
  storageOriginIdFrom,
} from "../domain/pull-zone.ts";
import {
  RuleUnreadable,
  ruleScriptFrom,
  type StatedRule,
  scriptRule,
} from "../domain/script-rule.ts";
import { PullZones, type PullZonesService } from "../ports/pull-zones.ts";
import {
  carryOutPullZone,
  PullZoneNotConsented,
  PullZoneStopped,
} from "./carry-out-pull-zone.ts";
import { createPullZone, PullZoneCreatedUnread } from "./create-pull-zone.ts";
import { PullZonePlan, pullZonePlan } from "./plan-pull-zone.ts";

/**
 * `createPullZone` and `carryOutPullZone` on the in-memory port, over the
 * seeded account's zones and the fake storage host's store, with nothing
 * listening.
 */

const SCRIPT = Option.getOrThrow(ruleScriptFrom(IDS.alpha, "alpha-standalone"));
const OTHER = Option.getOrThrow(ruleScriptFrom(IDS.beta, "beta-middleware"));
const STORAGE = Option.getOrThrow(storageOriginIdFrom(IDS.storageZone));
const FRESH = Option.getOrThrow(pullZoneNameFrom("my-script"));
const ZONE = SEEDED_ZONES.alpha;

/** A second storage zone of the account, for a zone that serves from another. An invented id. */
const ELSEWHERE = Option.getOrThrow(storageOriginIdFrom(IDS.storageZone + 1));

const world = () => {
  const storage = createFakeStorage();
  const assets = storage.state.zones.get("assets");
  if (assets === undefined) throw new Error("the seed holds no storage zone");
  storage.state.zones.set("elsewhere", { ...assets, id: ELSEWHERE });
  const store = memoryStore(
    seededAccount(),
    seededPullZones(),
    seededZoneSettings(),
  );
  const memory = memoryPullZonesPort(store, storage.state);
  /** Gives the seeded zone these rules, past the port. */
  const rules = (given: ReadonlyArray<StatedRule>) => {
    const settings = store.zoneSettings.get(ZONE);
    if (settings === undefined) throw new Error("the seed holds no zone");
    store.zoneSettings = new Map(store.zoneSettings).set(ZONE, {
      ...settings,
      rules: given,
    });
  };
  return {
    store,
    memory,
    rules,
    layer: Layer.succeed(PullZones, memory.zones),
    /** The seeded zone, as the port reads it now for the script. */
    read: Effect.orDie(memory.zones.byId(ZONE, SCRIPT)),
  };
};

type World = ReturnType<typeof world>;

const refused = (status: number) =>
  new ApiRejected({
    operation: "refused by the test",
    status,
    message: "Refused by the test.",
  });

/** The writes made, in order: the calls that are no read. */
const writes = (w: World) =>
  w.memory.calls.filter((call) => call !== "byId" && call !== "byName");

describe("createPullZone", () => {
  const create = (w: World, port: PullZonesService = w.memory.zones) =>
    Effect.provide(
      createPullZone(FRESH, STORAGE, SCRIPT),
      Layer.succeed(PullZones, port),
    );

  effectTest(
    "adds the zone, then finds it by its name: the zone answered is read for the script, serves from the storage zone and has no rule",
    () =>
      Effect.gen(function* () {
        const w = world();
        const zone = yield* create(w);
        expect(w.memory.calls).toEqual(["add", "byName"]);
        expect(zone).toMatchObject({
          name: FRESH,
          origin: { kind: "storage", id: STORAGE },
          rules: [],
          otherRules: 0,
          readFor: SCRIPT,
        });
        expect(zone.hostname.name).toBe("my-script.b-cdn.test");
        // Its plan for that storage zone holds no reason: only the two rules to add.
        const plan = Either.getOrThrow(
          pullZonePlan(zone, Option.some(STORAGE)),
        );
        expect(plan.origin).toBe("use");
        expect(plan.consent).toEqual([]);
        expect(plan.rules.map((step) => step.action)).toEqual(["add", "add"]);
      }),
  );

  effectTest(
    "an add that fails is the add's own failure: nothing says a zone exists, and nothing is read",
    () =>
      Effect.gen(function* () {
        const w = world();
        w.memory.faults.push({ operation: "add", failure: refused(400) });
        expect(yield* Effect.flip(create(w))).toEqual(refused(400));
        expect(w.memory.calls).toEqual(["add"]);
        // The port's own refusal, of a name in use, passes the same way.
        const taken = yield* Effect.flip(
          Effect.provide(
            createPullZone(
              Option.getOrThrow(pullZoneNameFrom("alpha-zone")),
              STORAGE,
              SCRIPT,
            ),
            w.layer,
          ),
        );
        expect(taken).toMatchObject({ _tag: "ApiRejected", status: 400 });
      }),
  );

  effectTest(
    "refused: the read after the add finds no zone of the name. PullZoneCreatedUnread, with no cause",
    () =>
      Effect.gen(function* () {
        const w = world();
        const port: PullZonesService = {
          ...w.memory.zones,
          byName: () => Effect.succeed([]),
        };
        expect(yield* Effect.flip(create(w, port))).toEqual(
          new PullZoneCreatedUnread({ zone: FRESH, cause: Option.none() }),
        );
        // The zone was added all the same.
        expect(writes(w)).toEqual(["add"]);
      }),
  );

  effectTest(
    "refused: the read after the add fails. PullZoneCreatedUnread, with the read's failure as its cause, whatever it is",
    () =>
      Effect.gen(function* () {
        for (const cause of [
          refused(500),
          new ApiUnreachable({ operation: "GET /pullzone" }),
          new PullZoneUnread({ missing: "hostname" }),
          new RuleUnreadable({ kind: "404" }),
        ]) {
          const w = world();
          const port: PullZonesService = {
            ...w.memory.zones,
            byName: () => Effect.fail(cause),
          };
          expect(yield* Effect.flip(create(w, port))).toEqual(
            new PullZoneCreatedUnread({
              zone: FRESH,
              cause: Option.some(cause),
            }),
          );
          expect(writes(w)).toEqual(["add"]);
        }
      }),
  );

  /** A port whose find answers these zones, after the real add. */
  const finding = (w: World, found: (added: PullZone) => PullZone[]) => ({
    ...w.memory.zones,
    byName: (...given: Parameters<PullZonesService["byName"]>) =>
      Effect.map(w.memory.zones.byName(...given), (zones) => {
        const [added] = zones;
        if (added === undefined) throw new Error("the zone was not added");
        return found(added);
      }),
  });

  effectTest(
    "refused: the zone found under the name has another origin. It is passed over, never taken",
    () =>
      Effect.gen(function* () {
        for (const origin of [
          { kind: "other" } as const,
          { kind: "storage", id: ELSEWHERE } as const,
        ]) {
          const w = world();
          const port = finding(w, (added) => [{ ...added, origin }]);
          expect(yield* Effect.flip(create(w, port))).toEqual(
            new PullZoneCreatedUnread({ zone: FRESH, cause: Option.none() }),
          );
        }
      }),
  );

  effectTest(
    "refused: two zones of the name have this storage origin. Neither is taken",
    () =>
      Effect.gen(function* () {
        const w = world();
        const port = finding(w, (added) => [added, { ...added }]);
        expect(yield* Effect.flip(create(w, port))).toEqual(
          new PullZoneCreatedUnread({ zone: FRESH, cause: Option.none() }),
        );
      }),
  );

  effectTest(
    "a zone of another origin under the name is passed over, and the one zone of this origin beside it is taken",
    () =>
      Effect.gen(function* () {
        const w = world();
        const port = finding(w, (added) => [
          { ...added, origin: { kind: "other" } },
          added,
          { ...added, origin: { kind: "storage", id: ELSEWHERE } },
        ]);
        const zone = yield* create(w, port);
        expect(zone.origin).toEqual({ kind: "storage", id: STORAGE });
      }),
  );

  effectTest(
    "refused: a zone of this origin under another name is not the zone sent, whatever the port answered",
    () =>
      Effect.gen(function* () {
        const w = world();
        const port = finding(w, (added) => [
          {
            ...added,
            name: Option.getOrThrow(pullZoneNameFrom("my-script-2")),
          },
        ]);
        expect(yield* Effect.flip(create(w, port))).toEqual(
          new PullZoneCreatedUnread({ zone: FRESH, cause: Option.none() }),
        );
      }),
  );

  effectTest(
    "interrupted after the add, while the read is under way: the read still answers before the interrupt lands",
    () =>
      Effect.gen(function* () {
        const w = world();
        const added = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const answered: string[] = [];
        const port: PullZonesService = {
          ...w.memory.zones,
          add: (zone) =>
            Effect.zipLeft(
              w.memory.zones.add(zone),
              Effect.zipRight(
                Deferred.succeed(added, undefined),
                Deferred.await(release),
              ),
            ),
          byName: (...given) =>
            Effect.tap(w.memory.zones.byName(...given), (zones) =>
              Effect.sync(() => {
                answered.push(...zones.map((zone) => zone.name));
              }),
            ),
        };
        const fiber = yield* Effect.fork(create(w, port));
        yield* Deferred.await(added);
        // The interrupt is asked for while the add has answered and the read has not begun.
        const interrupting = yield* Effect.fork(Fiber.interrupt(fiber));
        yield* Effect.yieldNow();
        expect(w.memory.calls).toEqual(["add"]);
        yield* Deferred.succeed(release, undefined);
        const exit = yield* Fiber.join(interrupting);
        expect(w.memory.calls).toEqual(["add", "byName"]);
        expect(answered).toEqual([FRESH]);
        // The fiber ends interrupted once the region is through: what it read is lost to its caller, unless the caller runs it in a region of its own.
        expect(Exit.isInterrupted(exit)).toBe(true);
      }),
  );

  effectTest(
    "inside a caller's own uninterruptible region, the zone read is handed over and what follows runs, interrupt or not",
    () =>
      Effect.gen(function* () {
        const w = world();
        const added = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const recorded: Array<PullZone["id"]> = [];
        const port: PullZonesService = {
          ...w.memory.zones,
          add: (zone) =>
            Effect.zipLeft(
              w.memory.zones.add(zone),
              Effect.zipRight(
                Deferred.succeed(added, undefined),
                Deferred.await(release),
              ),
            ),
        };
        const fiber = yield* Effect.fork(
          Effect.uninterruptible(
            Effect.tap(create(w, port), (zone) =>
              Effect.sync(() => {
                recorded.push(zone.id);
              }),
            ),
          ),
        );
        yield* Deferred.await(added);
        const interrupting = yield* Effect.fork(Fiber.interrupt(fiber));
        yield* Effect.yieldNow();
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(interrupting);
        expect(
          recorded.map((id) => w.store.zoneSettings.get(id)?.name),
        ).toEqual([FRESH]);
      }),
  );
});

describe("carryOutPullZone", () => {
  /** The seeded zone's plan for the storage zone, as it stands. */
  const planned = (w: World, storage = Option.some(STORAGE)) =>
    Effect.map(w.read, (zone) =>
      Either.getOrThrow(pullZonePlan(zone, storage)),
    );

  const carryOut = (
    w: World,
    plan: PullZonePlan,
    consented = false,
    storage = STORAGE,
  ) => Effect.provide(carryOutPullZone(plan, storage, { consented }), w.layer);

  const ADD_404 = { action: "add", kind: "404", script: SCRIPT } as const;
  const ADD_POST = { action: "add", kind: "POST", script: SCRIPT } as const;

  effectTest(
    "a zone of another origin with no rule, consented: the origin first, then the 404 rule, then the POST rule, and it answers what it did",
    () =>
      Effect.gen(function* () {
        const w = world();
        const plan = yield* planned(w);
        expect(plan.consent).toEqual([{ reason: "repoints" }]);
        const before = w.memory.calls.length;
        const outcome = yield* carryOut(w, plan, true);
        expect(w.memory.calls.slice(before)).toEqual([
          "serveFrom",
          "putRule",
          "putRule",
        ]);
        expect(outcome).toEqual({
          id: ZONE,
          name: Option.getOrThrow(pullZoneNameFrom("alpha-zone")),
          hostname: plan.zone.hostname,
          did: [
            { write: "origin" },
            { write: "rule", step: ADD_404 },
            { write: "rule", step: ADD_POST },
          ],
        });
        // Applied to its own result, the plan is empty.
        const again = yield* planned(w);
        expect(again.origin).toBe("use");
        expect(again.rules).toEqual([]);
        expect(again.consent).toEqual([]);
        const sent = w.memory.calls.length;
        expect((yield* carryOut(w, again)).did).toEqual([]);
        expect(w.memory.calls.length).toBe(sent);
      }),
  );

  effectTest(
    "without consent, a plan that repoints sends nothing: PullZoneNotConsented with the plan's reasons",
    () =>
      Effect.gen(function* () {
        const w = world();
        const plan = yield* planned(w);
        const sent = w.memory.calls.length;
        expect(yield* Effect.flip(carryOut(w, plan, false))).toEqual(
          new PullZoneNotConsented({ reasons: [{ reason: "repoints" }] }),
        );
        expect(w.memory.calls.length).toBe(sent);
        expect((yield* w.read).origin).toEqual({ kind: "other" });
      }),
  );

  effectTest(
    "without consent, a plan that only takes a rule over sends nothing either, and names the rule's kind and the other script",
    () =>
      Effect.gen(function* () {
        const w = world();
        yield* Effect.orDie(w.memory.zones.serveFrom(ZONE, STORAGE));
        w.rules([
          {
            ...scriptRule("404", OTHER),
            Guid: "00000000-0000-4000-8000-000000000001",
          },
        ]);
        const plan = yield* planned(w);
        expect(plan.origin).toBe("use");
        const sent = w.memory.calls.length;
        expect(yield* Effect.flip(carryOut(w, plan, false))).toEqual(
          new PullZoneNotConsented({
            reasons: [
              { reason: "replaces-rule", kind: "404", otherScript: OTHER.id },
            ],
          }),
        );
        expect(w.memory.calls.length).toBe(sent);
        // The control: consented, the rule is taken over under its Guid and the second is added.
        const outcome = yield* carryOut(w, plan, true);
        expect(outcome.did).toMatchObject([
          { write: "rule", step: { action: "update", kind: "404" } },
          { write: "rule", step: ADD_POST },
        ]);
        expect((yield* w.read).rules).toMatchObject([
          { kind: "404", script: SCRIPT.id, exact: true },
          { kind: "POST", script: SCRIPT.id, exact: true },
        ]);
      }),
  );

  effectTest(
    "only true consents: a truthy value that is not true, past the types, sends nothing",
    () =>
      Effect.gen(function* () {
        const w = world();
        const plan = yield* planned(w);
        const sent = w.memory.calls.length;
        // Read from JSON, as an answer that was never checked would arrive: the cast hides that it is a string.
        const answer = JSON.parse('"yes"') as boolean;
        const failure = yield* Effect.flip(carryOut(w, plan, answer));
        expect(failure._tag).toBe("PullZoneNotConsented");
        expect(w.memory.calls.length).toBe(sent);
      }),
  );

  effectTest(
    "a plan with nothing to consent to is carried out whether or not consent is given: the rules of a zone that serves from this storage zone already",
    () =>
      Effect.gen(function* () {
        const w = world();
        yield* Effect.orDie(w.memory.zones.serveFrom(ZONE, STORAGE));
        const plan = yield* planned(w);
        expect(plan.consent).toEqual([]);
        const before = w.memory.calls.length;
        const outcome = yield* carryOut(w, plan, false);
        expect(w.memory.calls.slice(before)).toEqual(["putRule", "putRule"]);
        expect(outcome.did).toEqual([
          { write: "rule", step: ADD_404 },
          { write: "rule", step: ADD_POST },
        ]);
      }),
  );

  const dies = (
    w: World,
    effect: Effect.Effect<unknown, unknown>,
    saying: string,
  ) =>
    Effect.gen(function* () {
      const sent = w.memory.calls.length;
      const exit = yield* Effect.exit(effect);
      expect(Exit.isFailure(exit) && Cause.isDie(exit.cause)).toBe(true);
      expect(Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "").toContain(
        saying,
      );
      // Nothing was sent, and the zone is as it was.
      expect(w.memory.calls.length).toBe(sent);
    });

  effectTest(
    "it dies on a storage zone other than the one the plan was made with, consented or not, before anything is sent",
    () =>
      Effect.gen(function* () {
        const w = world();
        const plan = yield* planned(w);
        for (const consented of [true, false]) {
          yield* dies(
            w,
            carryOut(w, plan, consented, ELSEWHERE),
            "another storage zone than the one the plan was made with",
          );
        }
        expect((yield* w.read).origin).toEqual({ kind: "other" });
      }),
  );

  effectTest(
    "a plan made when the storage zone did not exist yet takes any: it repoints to the one it is given",
    () =>
      Effect.gen(function* () {
        for (const storage of [STORAGE, ELSEWHERE]) {
          const w = world();
          const plan = yield* planned(w, Option.none());
          expect(plan.origin).toBe("repoint");
          yield* carryOut(w, plan, true, storage);
          expect((yield* w.read).origin).toEqual({
            kind: "storage",
            id: storage,
          });
        }
      }),
  );

  effectTest(
    "a forged plan is refused where it is spent: an object of the same shape, cast, with a step made by hand, dies before anything is sent",
    () =>
      Effect.gen(function* () {
        const w = world();
        const made = yield* planned(w);
        const shape: Pick<
          PullZonePlan,
          "zone" | "origin" | "rules" | "duplicates" | "consent" | "storageZone"
        > = {
          zone: made.zone,
          origin: "repoint",
          rules: [ADD_404],
          duplicates: [],
          consent: [],
          storageZone: Option.some(STORAGE),
        };
        // The cast is the forgery: it hides that the object has no private field, which is what carryOutPullZone checks.
        const forged = shape as PullZonePlan;
        yield* dies(w, carryOut(w, forged, true), "pullZonePlan did not make");
        // A copy of a real plan with its consent emptied is no plan either.
        const copied = Object.assign(Object.create(PullZonePlan.prototype), {
          ...made,
          consent: [],
        });
        yield* dies(w, carryOut(w, copied, true), "pullZonePlan did not make");
        expect((yield* w.read).origin).toEqual({ kind: "other" });
      }),
  );

  describe("a write that fails stops the rest, and says how far the zone got", () => {
    const failure = refused(500);

    effectTest(
      "the origin, the first write: PullZoneStopped with nothing done, and no rule is tried",
      () =>
        Effect.gen(function* () {
          const w = world();
          const plan = yield* planned(w);
          w.memory.faults.push({ operation: "serveFrom", failure });
          const before = w.memory.calls.length;
          expect(yield* Effect.flip(carryOut(w, plan, true))).toEqual(
            new PullZoneStopped({ id: ZONE, cause: failure, done: [] }),
          );
          expect(w.memory.calls.slice(before)).toEqual(["serveFrom"]);
          expect((yield* w.read).rules).toEqual([]);
        }),
    );

    effectTest(
      "the first rule: the origin is done, and the second rule is not tried",
      () =>
        Effect.gen(function* () {
          const w = world();
          const plan = yield* planned(w);
          w.memory.faults.push({ operation: "putRule", failure, times: 1 });
          const before = w.memory.calls.length;
          expect(yield* Effect.flip(carryOut(w, plan, true))).toEqual(
            new PullZoneStopped({
              id: ZONE,
              cause: failure,
              done: [{ write: "origin" }],
            }),
          );
          expect(w.memory.calls.slice(before)).toEqual([
            "serveFrom",
            "putRule",
          ]);
          const zone = yield* w.read;
          expect(zone.origin).toEqual({ kind: "storage", id: STORAGE });
          expect(zone.rules).toEqual([]);
        }),
    );

    effectTest(
      "the second rule: the origin and the first rule are done, in that order",
      () =>
        Effect.gen(function* () {
          const w = world();
          const plan = yield* planned(w);
          w.memory.faults.push({ operation: "putRule", failure, after: 1 });
          expect(yield* Effect.flip(carryOut(w, plan, true))).toEqual(
            new PullZoneStopped({
              id: ZONE,
              cause: failure,
              done: [{ write: "origin" }, { write: "rule", step: ADD_404 }],
            }),
          );
          expect((yield* w.read).rules).toMatchObject([{ kind: "404" }]);
        }),
    );

    effectTest(
      "the first write of a plan that does not repoint is a rule: PullZoneStopped with nothing done",
      () =>
        Effect.gen(function* () {
          const w = world();
          yield* Effect.orDie(w.memory.zones.serveFrom(ZONE, STORAGE));
          const plan = yield* planned(w);
          w.memory.faults.push({ operation: "putRule", failure });
          const before = w.memory.calls.length;
          expect(yield* Effect.flip(carryOut(w, plan))).toEqual(
            new PullZoneStopped({ id: ZONE, cause: failure, done: [] }),
          );
          expect(w.memory.calls.slice(before)).toEqual(["putRule"]);
        }),
    );

    effectTest(
      "the port's own refusal stops it the same way: a rule that became read-only after the plan was made",
      () =>
        Effect.gen(function* () {
          const w = world();
          yield* Effect.orDie(w.memory.zones.serveFrom(ZONE, STORAGE));
          const guid = "00000000-0000-4000-8000-000000000001";
          w.rules([{ ...scriptRule("404", OTHER), Guid: guid }]);
          const plan = yield* planned(w);
          w.rules([
            { ...scriptRule("404", OTHER), Guid: guid, ReadOnly: true },
          ]);
          const stopped = yield* Effect.flip(carryOut(w, plan, true));
          expect(stopped).toMatchObject({
            _tag: "PullZoneStopped",
            id: ZONE,
            cause: { _tag: "ApiRejected", status: 400 },
            done: [],
          });
        }),
    );
  });

  effectTest(
    "RuleReadOnly and RuleUnreadable surface before any write: the first when the plan is made, the second when the zone is read",
    () =>
      Effect.gen(function* () {
        const w = world();
        const guid = "00000000-0000-4000-8000-000000000001";
        w.rules([{ ...scriptRule("404", OTHER), Guid: guid, ReadOnly: true }]);
        expect(pullZonePlan(yield* w.read, Option.some(STORAGE))).toMatchObject(
          { _tag: "Left", left: { _tag: "RuleReadOnly", kind: "404" } },
        );
        w.rules([{ ...scriptRule("POST", OTHER), Guid: "not-a-uuid" }]);
        expect(yield* Effect.flip(w.memory.zones.byId(ZONE, SCRIPT))).toEqual(
          new RuleUnreadable({ kind: "POST" }),
        );
        expect(writes(w)).toEqual([]);
      }),
  );
});
