/**
 * The generator's checks on business objects: the overlay's `objects` and
 * `settings` groups, against the commands and each other. Plain checks
 * return their problems; `checkObject`, `collectInvariants` and
 * `settingsObject` build what goes into the IR as they check, and throw on
 * the first problem. `generator/ir.ts` runs them in order. Tested in
 * `objects.test.ts`.
 *
 * - `objects/fields.ts`: one action field (records, defaults, questions, links, connections, sessions)
 * - `objects/rules.ts`: invariants and an action's rules
 * - `objects/object.ts`: one object and its actions
 * - `objects/settings.ts`: a settings group, spelled out as an object
 * - `objects/deploys.ts`: deploy blocks
 * - `objects/across.ts`: checks over every object at once
 */
export * from "./objects/across.ts";
export type { ObjectContext } from "./objects/context.ts";
export * from "./objects/deploys.ts";
export * from "./objects/fields.ts";
export * from "./objects/object.ts";
export * from "./objects/rules.ts";
export * from "./objects/settings.ts";
