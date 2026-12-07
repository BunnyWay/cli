import { Brand, Data, Either, Option } from "effect";

/**
 * The two edge rules that make a pull zone run a script, as values, and
 * the reading of a zone's rules against them. Pure: nothing here sends or
 * decodes.
 *
 * The numbers are the API's codes. The generated core client admits them
 * in its closed lists and names none of them; `adapters/core-pull-zones.ts`
 * holds each to the generated type it belongs to, so a code the client
 * stops admitting does not compile there.
 */

/** The action "run edge script". */
export const RUN_EDGE_SCRIPT = 21;
/** The extra action "retry origin". */
export const RETRY_ORIGIN = 24;
/** The trigger "status code". */
export const STATUS_CODE_TRIGGER = 8;
/** The trigger "request method". */
export const REQUEST_METHOD_TRIGGER = 9;
/** "Match any": of a trigger's patterns, and of a rule's triggers. The first of each list, which is what a rule with one trigger and one pattern needs. */
export const MATCH_ANY = 0;

/** Which of the two rules: the one for a path that is no file (the origin answers 404), or the one for a `POST`. */
export type RuleKind = "404" | "POST";

/** Both kinds, in the order the deploy puts them. */
export const RULE_KINDS: ReadonlyArray<RuleKind> = ["404", "POST"];

/** The trigger of each kind: its type, and its one pattern. */
const TRIGGER_OF = {
  "404": { Type: STATUS_CODE_TRIGGER, pattern: "404" },
  POST: { Type: REQUEST_METHOD_TRIGGER, pattern: "POST" },
} as const;

/**
 * A script's id, as the pull-zone context holds it: the script a rule
 * runs. The context's own brand: it imports nothing of the scripting
 * model, and a command converts a script's id into this one.
 */
export type RuleScriptId = number & Brand.Brand<"RuleScriptId">;
const RuleScriptId = Brand.nominal<RuleScriptId>();

/** A script's id when it is a positive safe integer; none for anything else. */
export const ruleScriptIdFrom = (id: number): Option.Option<RuleScriptId> =>
  Number.isSafeInteger(id) && id > 0
    ? Option.some(RuleScriptId(id))
    : Option.none();

/** The script a rule is to run: its id, and its name as the API has it, which a rule carries beside the id. */
export interface RuleScript {
  readonly id: RuleScriptId;
  readonly name: string;
}

/** The script of an id and a name; none when the id is no positive safe integer. */
export const ruleScriptFrom = (
  id: number,
  name: string,
): Option.Option<RuleScript> =>
  Option.map(ruleScriptIdFrom(id), (made) => ({ id: made, name }));

/** What identifies a rule on its zone, in the UUID grammar. */
export type RuleGuid = string & Brand.Brand<"RuleGuid">;
const RuleGuid = Brand.nominal<RuleGuid>();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A rule's `Guid` when it is written as a UUID; none for anything else. */
export const ruleGuidFrom = (text: string): Option.Option<RuleGuid> =>
  UUID.test(text) ? Option.some(RuleGuid(text)) : Option.none();

/** A trigger as an answer states it: the wire's own keys, each as loose as an answer can be. */
export interface StatedTrigger {
  readonly Type?: number;
  readonly PatternMatches?: ReadonlyArray<string> | null;
  readonly PatternMatchingType?: number;
  readonly Parameter1?: string | null;
}

/** An extra action as an answer states it. */
export interface StatedAction {
  readonly ActionType?: number;
  readonly ActionParameter1?: string | null;
  readonly ActionParameter2?: string | null;
  readonly ActionParameter3?: string | null;
}

/**
 * An edge rule as an answer states it: the context's own plain shape of a
 * wire rule, under the wire's keys, so that a rule the generated client
 * decoded is one as it is. Nothing of it is kept: `scriptRuleOf` reads it,
 * and the model holds the reading.
 */
export interface StatedRule extends StatedAction {
  readonly Guid?: string | null;
  readonly Triggers?: ReadonlyArray<StatedTrigger> | null;
  readonly ExtraActions?: ReadonlyArray<StatedAction> | null;
  readonly TriggerMatchingType?: number;
  readonly Description?: string | null;
  readonly Enabled?: boolean;
  readonly ReadOnly?: boolean;
}

/**
 * **The rule of a kind, as the deploy puts it for a script.** One trigger
 * with one pattern; the action "run edge script" with the script's id as
 * text in its first parameter and the script's name in its second; one
 * extra action, "retry origin"; enabled; an empty description. No
 * `OrderIndex`: where the rule goes among the zone's rules is the API's.
 *
 * What it leaves out is left to the API: the action's third parameter,
 * the trigger's parameter and the extra action's parameters, none of
 * which this rule has a value for.
 */
export const scriptRule = (kind: RuleKind, script: RuleScript) => {
  const trigger = TRIGGER_OF[kind];
  return {
    ActionType: RUN_EDGE_SCRIPT,
    ActionParameter1: String(script.id),
    ActionParameter2: script.name,
    Triggers: [
      {
        Type: trigger.Type,
        PatternMatches: [trigger.pattern],
        PatternMatchingType: MATCH_ANY,
      },
    ],
    ExtraActions: [{ ActionType: RETRY_ORIGIN }],
    TriggerMatchingType: MATCH_ANY,
    Description: "",
    Enabled: true,
  } as const satisfies StatedRule;
};

/** A rule of ours in kind cannot be read: its `Guid` is not written as a UUID, or the script it runs is not a positive safe integer in digits. Nothing of the rule is kept but its kind. */
export class RuleUnreadable extends Data.TaggedError("RuleUnreadable")<{
  readonly kind: RuleKind;
}> {}

/** The rule of this kind that the deploy would change is one the API marks read-only. */
export class RuleReadOnly extends Data.TaggedError("RuleReadOnly")<{
  readonly kind: RuleKind;
}> {}

/**
 * A rule of a zone that is ours in kind, as the model holds it: which of
 * the two, the script it runs, and whether it is as the deploy would put
 * it. **No name and no text of the rule is here**: the script's name was
 * compared where the rule was read, and `exact` is the answer.
 */
export interface ScriptRule {
  readonly guid: RuleGuid;
  readonly kind: RuleKind;
  /** The script the rule runs. */
  readonly script: RuleScriptId;
  readonly enabled: boolean;
  readonly readOnly: boolean;
  /**
   * Whether the rule is as `scriptRule` builds it for the script it was
   * read for: that script's name, the one extra action, the two matching
   * types, an empty description. A rule that runs another script is
   * compared with that same name, so it is exact only by coincidence, and
   * nothing reads it then.
   */
  readonly exact: boolean;
}

/** Text an answer leaves out or sends as `null` is empty text. */
const textOf = (stated: string | null | undefined): string => stated ?? "";

/** The kind a rule's triggers make it: exactly one trigger, of one of the two types, with that kind's single pattern. */
const kindOf = (rule: StatedRule): Option.Option<RuleKind> => {
  const triggers = rule.Triggers ?? [];
  const [trigger] = triggers;
  if (trigger === undefined || triggers.length !== 1) return Option.none();
  const patterns = trigger.PatternMatches ?? [];
  if (patterns.length !== 1) return Option.none();
  return Option.fromNullable(
    RULE_KINDS.find(
      (kind) =>
        TRIGGER_OF[kind].Type === trigger.Type &&
        TRIGGER_OF[kind].pattern === patterns[0],
    ),
  );
};

/** The id a rule's first parameter holds: digits with no sign, no space and no leading zero, of a positive safe integer. */
const scriptIn = (parameter: string | null | undefined) =>
  typeof parameter === "string" && /^[1-9]\d*$/.test(parameter)
    ? ruleScriptIdFrom(Number(parameter))
    : Option.none<RuleScriptId>();

/**
 * **The one reading of a zone's rule.** `script` is the script the zone
 * is read for.
 *
 * A rule is ours in kind when its action is "run edge script" and it has
 * exactly one trigger, one of the two with its single pattern. Any other
 * rule is none: another's, counted and not kept. A rule of ours in kind
 * whose `Guid` is no UUID, or whose first parameter is not a script's id
 * in digits, is `RuleUnreadable`: it cannot be updated or told apart, and
 * a deploy that passed over it would add a second rule beside it.
 *
 * A flag an answer leaves out is off, and a matching type it leaves out
 * is the first of its list.
 */
export const scriptRuleOf = (
  rule: StatedRule,
  script: RuleScript,
): Either.Either<Option.Option<ScriptRule>, RuleUnreadable> => {
  if (rule.ActionType !== RUN_EDGE_SCRIPT) return Either.right(Option.none());
  const kind = kindOf(rule);
  if (Option.isNone(kind)) return Either.right(Option.none());
  const guid = Option.flatMap(Option.fromNullable(rule.Guid), ruleGuidFrom);
  const runs = scriptIn(rule.ActionParameter1);
  if (Option.isNone(guid) || Option.isNone(runs)) {
    return Either.left(new RuleUnreadable({ kind: kind.value }));
  }
  const extras = rule.ExtraActions ?? [];
  const exact =
    rule.ActionParameter2 === script.name &&
    extras.length === 1 &&
    extras[0]?.ActionType === RETRY_ORIGIN &&
    (rule.TriggerMatchingType ?? MATCH_ANY) === MATCH_ANY &&
    (rule.Triggers?.[0]?.PatternMatchingType ?? MATCH_ANY) === MATCH_ANY &&
    textOf(rule.Description) === "";
  return Either.right(
    Option.some({
      guid: guid.value,
      kind: kind.value,
      script: runs.value,
      enabled: rule.Enabled === true,
      readOnly: rule.ReadOnly === true,
      exact,
    }),
  );
};

/** One write of a rule: a rule of a kind added for a script, or the rule of a `Guid` made to be that rule. */
export type RuleStep =
  | {
      readonly action: "add";
      readonly kind: RuleKind;
      readonly script: RuleScript;
    }
  | {
      readonly action: "update";
      readonly kind: RuleKind;
      readonly script: RuleScript;
      readonly guid: RuleGuid;
      /** The other script the rule runs today, when it runs one: the update takes the rule over. */
      readonly replaces: Option.Option<RuleScriptId>;
    };

/** The rule a step sends: the kind's rule for the script, with the `Guid` of the rule to change when the step is an update. */
export const ruleToPut = (step: RuleStep) => {
  const rule = scriptRule(step.kind, step.script);
  switch (step.action) {
    case "add":
      return rule;
    case "update":
      return { ...rule, Guid: step.guid };
  }
};

/** What a zone's rules need, for one script: the writes, in the order of the kinds, and the rules passed over. */
export interface RulePlan {
  readonly steps: ReadonlyArray<RuleStep>;
  /** Rules of a kind beside the one taken: left as they are, and worth a warning. By kind, and within a kind in the API's order. */
  readonly duplicates: ReadonlyArray<ScriptRule>;
}

/**
 * **What a zone's rules need to run a script.** `rules` are the zone's
 * rules of ours in kind, in the API's order; none for a zone that is
 * still to be created.
 *
 * For each kind: no rule, and the rule is added. Otherwise one rule is
 * taken: the first that runs this script, else the first. Taken, running
 * this script, enabled and exact: nothing. Running this script otherwise:
 * an update of it. Running another script: an update that takes it over,
 * naming the other script. A taken rule that needs an update and is
 * read-only is `RuleReadOnly`, and no step is answered at all.
 *
 * No rule is ever deleted: the other rules of a kind are `duplicates`.
 */
export const rulePlan = (
  rules: ReadonlyArray<ScriptRule>,
  script: RuleScript,
): Either.Either<RulePlan, RuleReadOnly> => {
  const steps: RuleStep[] = [];
  const duplicates: ScriptRule[] = [];
  for (const kind of RULE_KINDS) {
    const ofKind = rules.filter((rule) => rule.kind === kind);
    const taken = ofKind.find((rule) => rule.script === script.id) ?? ofKind[0];
    if (taken === undefined) {
      steps.push({ action: "add", kind, script });
      continue;
    }
    duplicates.push(...ofKind.filter((rule) => rule !== taken));
    const ours = taken.script === script.id;
    if (ours && taken.enabled && taken.exact) continue;
    if (taken.readOnly) return Either.left(new RuleReadOnly({ kind }));
    steps.push({
      action: "update",
      kind,
      script,
      guid: taken.guid,
      replaces: ours ? Option.none() : Option.some(taken.script),
    });
  }
  return Either.right({ steps, duplicates });
};
