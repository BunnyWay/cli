import { describe, expect, test } from "bun:test";
import { Either, Option } from "effect";
import {
  type RuleGuid,
  type RuleKind,
  RuleReadOnly,
  type RuleScript,
  type RuleStep,
  RuleUnreadable,
  ruleGuidFrom,
  rulePlan,
  ruleScriptFrom,
  ruleScriptIdFrom,
  ruleToPut,
  type ScriptRule,
  type StatedRule,
  scriptRule,
  scriptRuleOf,
} from "./script-rule.ts";

/** Invented scripts: the one a zone is read for, and another. */
const SCRIPT: RuleScript = Option.getOrThrow(ruleScriptFrom(1001, "my-script"));
const OTHER: RuleScript = Option.getOrThrow(ruleScriptFrom(1002, "another"));

const guid = (last: number): RuleGuid =>
  Option.getOrThrow(
    ruleGuidFrom(`00000000-0000-4000-8000-${String(last).padStart(12, "0")}`),
  );
const GUID = guid(1);

/** The rule of a kind as the deploy puts it, as a zone then states it: with a `Guid`. */
const put = (kind: RuleKind, script: RuleScript = SCRIPT): StatedRule => ({
  ...scriptRule(kind, script),
  Guid: GUID,
});

describe("the two rules, as the deploy puts them", () => {
  test("the 404 rule, whole: one trigger on the status code 404, the action that runs the script by its id as text and its name, one extra action, enabled, an empty description", () => {
    expect(scriptRule("404", SCRIPT)).toEqual({
      ActionType: 21,
      ActionParameter1: "1001",
      ActionParameter2: "my-script",
      Triggers: [{ Type: 8, PatternMatches: ["404"], PatternMatchingType: 0 }],
      ExtraActions: [{ ActionType: 24 }],
      TriggerMatchingType: 0,
      Description: "",
      Enabled: true,
    });
  });

  test("the POST rule, whole: the same action and extra action, on one trigger for the request method POST", () => {
    expect(scriptRule("POST", SCRIPT)).toEqual({
      ...scriptRule("404", SCRIPT),
      Triggers: [{ Type: 9, PatternMatches: ["POST"], PatternMatchingType: 0 }],
    });
  });

  test("neither sets an order, a Guid or a read-only mark; a step that updates sends the rule with the Guid, and one that adds sends it without", () => {
    for (const kind of ["404", "POST"] as const) {
      const rule = scriptRule(kind, SCRIPT);
      expect(rule).not.toHaveProperty("OrderIndex");
      expect(rule).not.toHaveProperty("Guid");
      expect(rule).not.toHaveProperty("ReadOnly");
      expect(ruleToPut({ action: "add", kind, script: SCRIPT })).toEqual(rule);
      expect(
        ruleToPut({
          action: "update",
          kind,
          script: SCRIPT,
          guid: GUID,
          replaces: Option.some(OTHER.id),
        }),
      ).toEqual({ ...rule, Guid: GUID });
    }
  });

  test("a script's id is a positive safe integer, and a Guid is written as a UUID", () => {
    for (const id of [0, -1, 1.5, Number.NaN, 2 ** 53, Infinity]) {
      expect(ruleScriptIdFrom(id)).toEqual(Option.none());
      expect(ruleScriptFrom(id, "x")).toEqual(Option.none());
    }
    expect(Option.isSome(ruleScriptIdFrom(1))).toBe(true);
    expect(Option.isSome(ruleScriptIdFrom(2 ** 53 - 1))).toBe(true);
    for (const text of [
      "",
      "not-a-uuid",
      "00000000-0000-4000-8000-00000000000",
      "00000000-0000-4000-8000-0000000000001",
      "0000000000004000800000000000001",
      " 00000000-0000-4000-8000-000000000001",
      "g0000000-0000-4000-8000-000000000001",
    ]) {
      expect(ruleGuidFrom(text)).toEqual(Option.none());
    }
    expect(
      Option.isSome(ruleGuidFrom("ABCDEF00-0000-4000-8000-000000000001")),
    ).toBe(true);
  });
});

describe("scriptRuleOf", () => {
  const ours = (kind: RuleKind, rest: Partial<ScriptRule> = {}) =>
    Either.right(
      Option.some({
        guid: GUID,
        kind,
        script: SCRIPT.id,
        enabled: true,
        readOnly: false,
        exact: true,
        ...rest,
      }),
    );
  const other = Either.right(Option.none());

  test("the rule of each kind, as the deploy put it, is ours, enabled and exact", () => {
    expect(scriptRuleOf(put("404"), SCRIPT)).toEqual(ours("404"));
    expect(scriptRuleOf(put("POST"), SCRIPT)).toEqual(ours("POST"));
  });

  test.each<[string, StatedRule]>([
    ["another action", { ...put("404"), ActionType: 15 }],
    ["no action stated", { ...put("404"), ActionType: undefined }],
    ["no trigger", { ...put("404"), Triggers: [] }],
    ["triggers of null", { ...put("404"), Triggers: null }],
    [
      "a second trigger",
      {
        ...put("404"),
        Triggers: [
          { Type: 8, PatternMatches: ["404"], PatternMatchingType: 0 },
          { Type: 9, PatternMatches: ["POST"], PatternMatchingType: 0 },
        ],
      },
    ],
    [
      "the same trigger twice",
      {
        ...put("404"),
        Triggers: [
          { Type: 8, PatternMatches: ["404"] },
          { Type: 8, PatternMatches: ["404"] },
        ],
      },
    ],
    [
      "another status code",
      { ...put("404"), Triggers: [{ Type: 8, PatternMatches: ["403"] }] },
    ],
    [
      "a second pattern",
      {
        ...put("404"),
        Triggers: [{ Type: 8, PatternMatches: ["404", "410"] }],
      },
    ],
    ["no pattern", { ...put("404"), Triggers: [{ Type: 8 }] }],
    [
      "the status code trigger with the method's pattern",
      { ...put("404"), Triggers: [{ Type: 8, PatternMatches: ["POST"] }] },
    ],
    [
      "the method trigger with the status code's pattern",
      { ...put("POST"), Triggers: [{ Type: 9, PatternMatches: ["404"] }] },
    ],
    [
      "another method",
      { ...put("POST"), Triggers: [{ Type: 9, PatternMatches: ["PUT"] }] },
    ],
    [
      "the method in lower case",
      { ...put("POST"), Triggers: [{ Type: 9, PatternMatches: ["post"] }] },
    ],
    [
      "another trigger type with the pattern 404",
      { ...put("404"), Triggers: [{ Type: 0, PatternMatches: ["404"] }] },
    ],
  ])("%s is another's rule: none, whatever else it holds", (_what, rule) => {
    expect(scriptRuleOf(rule, SCRIPT)).toEqual(other);
    // Not ours in kind, so nothing of it is looked at: no Guid and no script id make it unreadable.
    expect(
      scriptRuleOf({ ...rule, Guid: "x", ActionParameter1: "x" }, SCRIPT),
    ).toEqual(other);
  });

  test.each<[string, Partial<StatedRule>]>([
    ["the script's name differs", { ActionParameter2: "renamed" }],
    ["the script's name is left out", { ActionParameter2: undefined }],
    ["the script's name is null", { ActionParameter2: null }],
    ["there is no extra action", { ExtraActions: [] }],
    ["the extra actions are null", { ExtraActions: null }],
    [
      "there are two extra actions",
      { ExtraActions: [{ ActionType: 24 }, { ActionType: 24 }] },
    ],
    ["the extra action is another", { ExtraActions: [{ ActionType: 16 }] }],
    ["the triggers must all match", { TriggerMatchingType: 1 }],
    ["no trigger may match", { TriggerMatchingType: 2 }],
    [
      "the pattern must not match",
      {
        Triggers: [
          { Type: 8, PatternMatches: ["404"], PatternMatchingType: 2 },
        ],
      },
    ],
    ["it has a description", { Description: "kept by hand" }],
  ])("ours and not exact when %s", (_what, change) => {
    expect(scriptRuleOf({ ...put("404"), ...change }, SCRIPT)).toEqual(
      ours("404", { exact: false }),
    );
  });

  test.each<[string, Partial<StatedRule>]>([
    ["a description of null", { Description: null }],
    ["no description", { Description: undefined }],
    ["no matching type on the rule", { TriggerMatchingType: undefined }],
    [
      "no matching type on the trigger",
      { Triggers: [{ Type: 8, PatternMatches: ["404"] }] },
    ],
    ["a third parameter", { ActionParameter3: "" }],
    [
      "parameters on the extra action",
      { ExtraActions: [{ ActionType: 24, ActionParameter1: "" }] },
    ],
  ])("still exact with %s: what the API fills in for what was left out", (_what, change) => {
    expect(scriptRuleOf({ ...put("404"), ...change }, SCRIPT)).toEqual(
      ours("404"),
    );
  });

  test("a rule the API does not say is enabled is not, and one it marks read-only is", () => {
    expect(scriptRuleOf({ ...put("404"), Enabled: false }, SCRIPT)).toEqual(
      ours("404", { enabled: false }),
    );
    expect(scriptRuleOf({ ...put("404"), Enabled: undefined }, SCRIPT)).toEqual(
      ours("404", { enabled: false }),
    );
    expect(scriptRuleOf({ ...put("POST"), ReadOnly: true }, SCRIPT)).toEqual(
      ours("POST", { readOnly: true }),
    );
  });

  test("a rule that runs another script holds that script's id, and is compared with the name of the script it is read for", () => {
    expect(scriptRuleOf(put("404", OTHER), SCRIPT)).toEqual(
      ours("404", { script: OTHER.id, exact: false }),
    );
    // Read for the other script, the same rule is that script's, exactly.
    expect(scriptRuleOf(put("404", OTHER), OTHER)).toEqual(
      ours("404", { script: OTHER.id }),
    );
  });

  test.each<[string, Partial<StatedRule>]>([
    ["a Guid that is not a UUID", { Guid: "not-a-uuid" }],
    ["a Guid of null", { Guid: null }],
    ["no Guid", { Guid: undefined }],
    ["an empty Guid", { Guid: "" }],
    ["a script id that is words", { ActionParameter1: "my-script" }],
    ["a script id with a fraction", { ActionParameter1: "1001.5" }],
    ["a script id of 0", { ActionParameter1: "0" }],
    ["a negative script id", { ActionParameter1: "-1001" }],
    ["a script id with a leading zero", { ActionParameter1: "01001" }],
    ["a script id with a space", { ActionParameter1: " 1001" }],
    ["a script id in another notation", { ActionParameter1: "1e3" }],
    [
      "a script id past the safe integers",
      { ActionParameter1: "9007199254740993" },
    ],
    ["an empty script id", { ActionParameter1: "" }],
    ["a script id of null", { ActionParameter1: null }],
    ["no script id", { ActionParameter1: undefined }],
  ])("a rule of ours in kind with %s is RuleUnreadable, of its kind", (_what, change) => {
    for (const kind of ["404", "POST"] as const) {
      expect(scriptRuleOf({ ...put(kind), ...change }, SCRIPT)).toEqual(
        Either.left(new RuleUnreadable({ kind })),
      );
    }
  });

  test("the model of a rule holds no text of it: its keys, whole", () => {
    const read = Option.getOrThrow(
      Either.getOrThrow(
        scriptRuleOf(
          {
            ...put("404"),
            Description: "a description",
            ActionParameter3: "a third parameter",
          },
          SCRIPT,
        ),
      ),
    );
    expect(Object.keys(read).sort()).toEqual([
      "enabled",
      "exact",
      "guid",
      "kind",
      "readOnly",
      "script",
    ]);
    expect(JSON.stringify(read)).not.toContain("my-script");
  });
});

describe("rulePlan", () => {
  const rule = (
    kind: RuleKind,
    last: number,
    rest: Partial<ScriptRule> = {},
  ): ScriptRule => ({
    guid: guid(last),
    kind,
    script: SCRIPT.id,
    enabled: true,
    readOnly: false,
    exact: true,
    ...rest,
  });
  const add = (kind: RuleKind): RuleStep => ({
    action: "add",
    kind,
    script: SCRIPT,
  });
  const update = (
    kind: RuleKind,
    last: number,
    replaces: Option.Option<RuleScript["id"]> = Option.none(),
  ): RuleStep => ({
    action: "update",
    kind,
    script: SCRIPT,
    guid: guid(last),
    replaces,
  });
  const plan = (rules: ReadonlyArray<ScriptRule>) =>
    Either.getOrThrow(rulePlan(rules, SCRIPT));

  test("none: both rules are added, the 404 rule first", () => {
    expect(plan([])).toEqual({
      steps: [add("404"), add("POST")],
      duplicates: [],
    });
  });

  test("exact: nothing, whatever the order the zone lists the two in", () => {
    expect(plan([rule("404", 1), rule("POST", 2)])).toEqual({
      steps: [],
      duplicates: [],
    });
    expect(plan([rule("POST", 2), rule("404", 1)])).toEqual({
      steps: [],
      duplicates: [],
    });
  });

  test("one kind there and exact: the other is added", () => {
    expect(plan([rule("POST", 2)]).steps).toEqual([add("404")]);
    expect(plan([rule("404", 1)]).steps).toEqual([add("POST")]);
  });

  test("disabled: updated by its Guid, taking over nothing", () => {
    expect(plan([rule("404", 1, { enabled: false }), rule("POST", 2)])).toEqual(
      { steps: [update("404", 1)], duplicates: [] },
    );
  });

  test("renamed, or otherwise not exact: updated by its Guid, taking over nothing", () => {
    expect(plan([rule("404", 1), rule("POST", 2, { exact: false })])).toEqual({
      steps: [update("POST", 2)],
      duplicates: [],
    });
  });

  test("another script: updated by its Guid, naming the script it is taken from; its exactness is not looked at", () => {
    for (const exact of [true, false]) {
      expect(
        plan([rule("404", 1, { script: OTHER.id, exact }), rule("POST", 2)]),
      ).toEqual({
        steps: [update("404", 1, Option.some(OTHER.id))],
        duplicates: [],
      });
    }
  });

  test("the first runs another script and a later one this script exactly: the later one is taken, nothing is written, and the first is a duplicate", () => {
    const others = rule("404", 1, { script: OTHER.id });
    expect(plan([others, rule("404", 3), rule("POST", 2)])).toEqual({
      steps: [],
      duplicates: [others],
    });
  });

  test("two of one kind that both run this script: the first is taken, and the second is a duplicate whatever its state", () => {
    const second = rule("404", 3, { enabled: false, exact: false });
    expect(plan([rule("404", 1), second, rule("POST", 2)])).toEqual({
      steps: [],
      duplicates: [second],
    });
    // The first is the one updated when it needs it, not the second, which is exact.
    const stale = rule("POST", 4, { exact: false });
    const exact = rule("POST", 5);
    expect(plan([rule("404", 1), stale, exact])).toEqual({
      steps: [update("POST", 4)],
      duplicates: [exact],
    });
  });

  test("two of one kind that both run other scripts: the first is taken over, the second left", () => {
    const first = rule("404", 1, { script: OTHER.id });
    const second = rule("404", 3, {
      script: Option.getOrThrow(ruleScriptIdFrom(1003)),
    });
    expect(plan([first, second, rule("POST", 2)])).toEqual({
      steps: [update("404", 1, Option.some(OTHER.id))],
      duplicates: [second],
    });
  });

  test("read-only and in need of an update: RuleReadOnly of its kind, and no step at all", () => {
    for (const change of [
      { enabled: false },
      { exact: false },
      { script: OTHER.id },
    ]) {
      expect(
        rulePlan(
          [rule("404", 1), rule("POST", 2, { readOnly: true, ...change })],
          SCRIPT,
        ),
      ).toEqual(Either.left(new RuleReadOnly({ kind: "POST" })));
    }
  });

  test("read-only and exact needs nothing; a read-only duplicate is left alone like any other", () => {
    expect(
      plan([rule("404", 1, { readOnly: true }), rule("POST", 2)]).steps,
    ).toEqual([]);
    const duplicate = rule("404", 3, { readOnly: true, enabled: false });
    expect(plan([rule("404", 1), duplicate, rule("POST", 2)])).toEqual({
      steps: [],
      duplicates: [duplicate],
    });
  });

  test("the steps are in the order of the kinds, whatever the zone's order, and each kind is planned apart", () => {
    expect(
      plan([
        rule("POST", 2, { script: OTHER.id }),
        rule("404", 1, { enabled: false }),
      ]).steps,
    ).toEqual([update("404", 1), update("POST", 2, Option.some(OTHER.id))]);
  });
});
