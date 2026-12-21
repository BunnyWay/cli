/** Rules across an action's fields: spelled out, named invariants, or handlers. */
import type { Invariant, Rule } from "@bunny.net/ir";
import type { ResolvedObject } from "../../overlay/index.ts";
import { fail } from "../spec.ts";
import { checkClauses } from "./fields.ts";

/** Every object's invariants by name, each checked against its object's actions' fields. */
export function collectInvariants(overlays: ReadonlyArray<ResolvedObject>): Map<string, Invariant> {
  const found = new Map<string, Invariant>();
  for (const overlay of overlays) {
    const where = `objects["${overlay.path.join(" ")}"].invariants`;
    const fields = new Set(overlay.actions.flatMap((action) => action.fields.map((field) => field.key)));
    for (const [name, invariant] of Object.entries(overlay.invariants ?? {})) {
      if (found.has(name)) throw new Error(`${where}: "${name}" is declared twice`);
      if (!/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/.test(name)) {
        throw new Error(`${where}: "${name}" isn't a dotted name like "storage.ssd-region"`);
      }
      fail(checkClauses(`${where}.${name}`, invariant.when, fields));
      found.set(name, invariant);
    }
  }
  return found;
}

/** An action's rules, with each invariant named spelled out from `invariants`; throws on the first problem. */
export function checkRules(
  at: string,
  action: ResolvedObject["actions"][number],
  keys: ReadonlySet<string>,
  invariants: ReadonlyMap<string, Invariant>,
): Array<Rule> {
  const rules = (action.rules ?? []).map((rule, index): Rule => {
    const here = `${at}.rules[${index}]`;
    if ("handler" in rule) return rule;
    if ("when" in rule) {
      if (rule.invariant !== undefined) throw new Error(`${here}: name an invariant or spell a rule out, not both`);
      fail(checkClauses(here, rule.when, keys));
      return rule;
    }
    const invariant = invariants.get(rule.invariant);
    if (!invariant) throw new Error(`${here} checks the invariant "${rule.invariant}", which no object declares`);
    fail(checkClauses(`${here} (${rule.invariant})`, invariant.when, keys));
    return { ...invariant, invariant: rule.invariant };
  });
  // Data rules are checked by the generated input Schema, named handlers after them, so they go last.
  const firstHandler = rules.findIndex((rule) => "handler" in rule);
  if (firstHandler !== -1 && rules.slice(firstHandler).some((rule) => !("handler" in rule))) {
    throw new Error(`${at}.rules: put rules with a handler after the ones spelled out`);
  }
  return rules;
}
