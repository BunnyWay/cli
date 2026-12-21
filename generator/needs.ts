/**
 * What a business-object action needs from the machine it runs on, checked
 * and completed before it goes into the IR (`ObjectAction.needs`). Its own
 * module so the rules are tested without running the generator.
 */
import { CAPABILITIES, type Capability, type ObjectField } from "@bunny.net/ir";

/**
 * What the overlay says, plus `local-files` for a field read from disk or
 * files written there (`writes`), which the overlay never says itself (the
 * field or `writes` already does). In
 * `CAPABILITIES` order, so the IR doesn't churn.
 */
export function checkNeeds(
  at: string,
  action: {
    readonly needs?: ReadonlyArray<Capability>;
    readonly fields: ReadonlyArray<Pick<ObjectField, "local">>;
    readonly writes?: string;
  },
): ReadonlyArray<Capability> {
  const said = action.needs ?? [];
  if (new Set(said).size !== said.length) throw new Error(`${at}.needs names a capability twice`);
  if (said.includes("local-files")) {
    throw new Error(`${at}.needs: "local-files" comes from a field with "local" or from "writes"; don't list it`);
  }
  const local = action.writes !== undefined || action.fields.some((field) => field.local !== undefined);

  return CAPABILITIES.filter((each) => (each === "local-files" ? local : said.includes(each)));
}

/**
 * Every action naming one handler needs the same: the handler is typed by
 * its actions' needs (the ports it may reach), so they can't disagree.
 */
export function checkHandlerNeeds(
  actions: ReadonlyArray<{
    readonly where: string;
    readonly handler: string;
    readonly needs?: ReadonlyArray<Capability>;
  }>,
) {
  const first = new Map<string, { readonly where: string; readonly needs: string }>();
  for (const action of actions) {
    const needs = (action.needs ?? []).join(", ");
    const seen = first.get(action.handler);
    if (!seen) first.set(action.handler, { where: action.where, needs });
    else if (seen.needs !== needs) {
      throw new Error(
        `${action.where} needs [${needs}], but ${seen.where} needs [${seen.needs}], and both run "${action.handler}"`,
      );
    }
  }
}
