import { describe, expect, test } from "bun:test";
import { Either, Option } from "effect";
import { HostnameId } from "../domain/hostname.ts";
import {
  type PullZone,
  type PullZoneFacts,
  pullZoneFrom,
  storageOriginIdFrom,
} from "../domain/pull-zone.ts";
import {
  RuleReadOnly,
  ruleScriptFrom,
  type StatedRule,
  scriptRule,
} from "../domain/script-rule.ts";
import { PullZonePlan, pullZonePlan } from "./plan-pull-zone.ts";

/** Invented scripts and storage zones. */
const SCRIPT = Option.getOrThrow(ruleScriptFrom(1001, "my-script"));
const OTHER = Option.getOrThrow(ruleScriptFrom(1002, "another"));
const STORAGE = Option.getOrThrow(storageOriginIdFrom(7001));
const ELSEWHERE = Option.getOrThrow(storageOriginIdFrom(7002));

const guid = (last: number) =>
  `00000000-0000-4000-8000-${String(last).padStart(12, "0")}`;

/** The two rules as the deploy put them for a script, as a zone states them. */
const rulesFor = (script = SCRIPT): StatedRule[] => [
  { ...scriptRule("404", script), Guid: guid(1) },
  { ...scriptRule("POST", script), Guid: guid(2) },
];

/** A zone read for `SCRIPT`, as the port answers one. */
const zone = (change: Partial<PullZoneFacts> = {}): PullZone =>
  Either.getOrThrow(
    pullZoneFrom(
      {
        id: 2100,
        name: "my-zone",
        originType: 2,
        storageZoneId: STORAGE,
        hostname: Option.some({
          id: HostnameId.make(6100),
          name: "my-zone.b-cdn.test",
          system: true,
          managed: false,
          certified: true,
          certificateStated: true,
          forceSsl: false,
          provision: "managed",
          key: "ecdsa",
        }),
        rules: rulesFor(),
        ...change,
      },
      SCRIPT,
    ),
  );

const plan = (given: PullZone, storage: Option.Option<typeof STORAGE>) =>
  Either.getOrThrow(pullZonePlan(given, storage));

/** What a plan says, without the zone it holds. */
const said = ({
  origin,
  rules,
  duplicates,
  consent,
  storageZone,
}: PullZonePlan) => ({
  origin,
  rules,
  duplicates,
  consent,
  storageZone,
});

describe("pullZonePlan", () => {
  test("this origin, with both rules as the deploy puts them: use, no step, nothing to consent to. The plan is empty", () => {
    const made = plan(zone(), Option.some(STORAGE));
    expect(said(made)).toEqual({
      origin: "use",
      rules: [],
      duplicates: [],
      consent: [],
      storageZone: Option.some(STORAGE),
    });
    expect(made.zone).toEqual(zone());
  });

  test("this origin and no rule: use, and both rules added, which needs no yes", () => {
    expect(said(plan(zone({ rules: [] }), Option.some(STORAGE)))).toEqual({
      origin: "use",
      rules: [
        { action: "add", kind: "404", script: SCRIPT },
        { action: "add", kind: "POST", script: SCRIPT },
      ],
      duplicates: [],
      consent: [],
      storageZone: Option.some(STORAGE),
    });
  });

  test.each<[string, Partial<PullZoneFacts>]>([
    ["another storage zone", { storageZoneId: ELSEWHERE }],
    ["a URL", { originType: 0, storageZoneId: undefined }],
    ["a script, with this storage zone's id left stale", { originType: 4 }],
    ["no type stated", { originType: undefined }],
  ])("another origin (%s): repoint, which needs a yes", (_what, change) => {
    expect(said(plan(zone(change), Option.some(STORAGE)))).toMatchObject({
      origin: "repoint",
      rules: [],
      consent: [{ reason: "repoints" }],
      storageZone: Option.some(STORAGE),
    });
  });

  test("no storage zone yet makes an existing zone repoint, whatever it serves from, and the plan holds none", () => {
    for (const given of [
      zone(),
      zone({ storageZoneId: ELSEWHERE }),
      zone({ originType: 0 }),
    ]) {
      expect(said(plan(given, Option.none()))).toMatchObject({
        origin: "repoint",
        consent: [{ reason: "repoints" }],
        storageZone: Option.none(),
      });
    }
  });

  test("a rule that runs another script: its update is in the plan, and consent names the kind and the other script, after repoints", () => {
    const [first, second] = rulesFor(OTHER);
    if (first === undefined || second === undefined) throw new Error("two");
    expect(
      said(
        plan(
          zone({ originType: 0, rules: [first, second] }),
          Option.some(STORAGE),
        ),
      ),
    ).toMatchObject({
      origin: "repoint",
      rules: [
        { action: "update", kind: "404", replaces: Option.some(OTHER.id) },
        { action: "update", kind: "POST", replaces: Option.some(OTHER.id) },
      ],
      consent: [
        { reason: "repoints" },
        { reason: "replaces-rule", kind: "404", otherScript: OTHER.id },
        { reason: "replaces-rule", kind: "POST", otherScript: OTHER.id },
      ],
    });
  });

  test("an update of a rule that already runs this script needs no yes: disabled, or renamed", () => {
    const [first, second] = rulesFor();
    if (first === undefined || second === undefined) throw new Error("two");
    const made = plan(
      zone({
        rules: [
          { ...first, Enabled: false },
          { ...second, ActionParameter2: "an-older-name" },
        ],
      }),
      Option.some(STORAGE),
    );
    expect(made.rules.map((step) => [step.action, step.kind])).toEqual([
      ["update", "404"],
      ["update", "POST"],
    ]);
    expect(made.consent).toEqual([]);
  });

  test("the rules passed over are in the plan as duplicates", () => {
    const [first, second] = rulesFor();
    if (first === undefined || second === undefined) throw new Error("two");
    const made = plan(
      zone({ rules: [first, { ...first, Guid: guid(3) }, second] }),
      Option.some(STORAGE),
    );
    expect(made.rules).toEqual([]);
    expect(made.duplicates.map((rule) => `${rule.guid}`)).toEqual([guid(3)]);
  });

  test("a read-only rule that needs an update is RuleReadOnly: no plan is made", () => {
    const [first, second] = rulesFor(OTHER);
    if (first === undefined || second === undefined) throw new Error("two");
    expect(
      pullZonePlan(
        zone({ rules: [{ ...first, ReadOnly: true }, second] }),
        Option.some(STORAGE),
      ),
    ).toEqual(Either.left(new RuleReadOnly({ kind: "404" })));
  });

  test("the rules are planned for the script the zone was read for", () => {
    const made = plan(zone({ rules: [] }), Option.some(STORAGE));
    expect(made.rules.map((step) => step.script)).toEqual([SCRIPT, SCRIPT]);
    expect(made.zone.readFor).toEqual(SCRIPT);
  });
});

describe("a PullZonePlan", () => {
  const made = () =>
    plan(zone({ originType: 0, rules: [] }), Option.some(STORAGE));

  test("is frozen down to its lists, and holds copies: the zone it was made from can change without it", () => {
    const given = zone({ originType: 0, rules: rulesFor(OTHER) });
    const held = plan(given, Option.some(STORAGE));
    for (const part of [
      held,
      held.zone,
      held.zone.origin,
      held.zone.hostname,
      held.zone.rules,
      held.zone.rules[0],
      held.zone.readFor,
      held.rules,
      held.rules[0],
      held.rules[0]?.script,
      held.duplicates,
      held.consent,
      held.consent[0],
    ]) {
      expect(part).toBeDefined();
      expect(Object.isFrozen(part)).toBe(true);
    }
    expect(held.zone).not.toBe(given);
    expect(held.zone.rules).not.toBe(given.rules);
    expect(held.zone).toEqual(given);
  });

  test("is what pullZonePlan made, and nothing else is: a spread, a clone, an assignment and an object on its prototype are not", () => {
    const plan = made();
    expect(PullZonePlan.is(plan)).toBe(true);
    for (const copy of [
      { ...plan },
      structuredClone({ ...plan, storageZone: undefined }),
      Object.assign({}, plan),
      Object.assign(Object.create(PullZonePlan.prototype), plan),
      undefined,
      null,
      "a plan",
    ]) {
      expect(PullZonePlan.is(copy)).toBe(false);
    }
  });

  test("cannot be made by calling its constructor: the token is the module's own", () => {
    const {
      zone: held,
      origin,
      rules,
      duplicates,
      consent,
      storageZone,
    } = made();
    expect(() =>
      Reflect.construct(PullZonePlan, [
        Symbol("PullZonePlan"),
        { zone: held, origin, rules, duplicates, consent, storageZone },
      ]),
    ).toThrow("A PullZonePlan is made by pullZonePlan.");
  });
});
