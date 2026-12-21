/**
 * The deploy engine: make an account match a set of declarations, each one
 * a business object the IR says how to deploy (its `deploy` block).
 *
 * `plan` reads every declared object that exists through its read handler,
 * encodes it with its document Schema, orders the declarations so an object
 * comes after what it links to, and compares each field by its shape.
 * Nothing is written. `apply` runs each object's own `create` or `update`
 * action with what differs; values that point at objects made later (a
 * variable holding a later pull zone's URL) are sent at the end.
 *
 * Everything here is generic: which fields exist, which can't change, how a
 * list or a map is compared and what's sent come from the IR, the action
 * input Schemas and the documents. A front end (bunny.jsonc) turns its own
 * syntax into declarations.
 */
export { type ApplyOptions, apply } from "./apply.ts";
export { plan } from "./plan.ts";
export { type Applied, type Declaration, GENERATED, type Plan, type PlanOptions, type Step } from "./types.ts";
export { companionsOf } from "./values.ts";
