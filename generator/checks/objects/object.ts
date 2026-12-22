/** One business object from the overlay: its actions, its bunny.jsonc section, and the commands it replaces. */
import type { BusinessObject, Invariant, ObjectAction } from "@bunny.net/ir";
import { checkNeeds } from "../../needs.ts";
import type { ResolvedObject } from "../../overlay/index.ts";
import { fail } from "../spec.ts";
import type { ObjectContext } from "./context.ts";
import { checkChoices, checkField, checkSession } from "./fields.ts";
import { checkRules } from "./rules.ts";

type ActionContext = ObjectContext & { readonly invariants: ReadonlyMap<string, Invariant> };

/** One action: its fields, arguments, links, what it writes or keeps unprinted, session, needs and rules. */
function checkAction(
  at: string,
  action: ResolvedObject["actions"][number],
  overlay: ResolvedObject,
  context: ActionContext,
): ObjectAction {
  const keys = new Set(action.fields.map((field) => field.key));
  const flags = new Set(action.fields.map((field) => field.flag));
  if (keys.size !== action.fields.length || flags.size !== action.fields.length) {
    throw new Error(`${at} has two fields with the same key or flag`);
  }
  // Positional arguments come in the order declared, so an optional one can't come before a required one.
  const positionals = action.fields.filter((field) => field.positional);
  const firstOptional = positionals.findIndex((field) => !field.required);
  if (firstOptional >= 0 && positionals.slice(firstOptional).some((field) => field.required)) {
    throw new Error(
      `${at}: the positional field ${positionals[firstOptional]?.key} is optional, but one after it isn't`,
    );
  }
  if (action.link && !(overlay.section ?? overlay.deploy?.section)) {
    throw new Error(`${at} links the project, but the object has no bunny.jsonc section (deploy or section)`);
  }
  if (action.unlink && (action.target !== "one" || !(overlay.section ?? overlay.deploy?.section))) {
    throw new Error(
      `${at} unlinks what it removes, so it takes one (target "one") of an object with a bunny.jsonc section`,
    );
  }
  if (action.confirms && (action.readOnly || action.destructive)) {
    throw new Error(`${at} asks before it changes something: it can't be read only, and a destructive one asks anyway`);
  }
  if (action.offers !== undefined) {
    if (action.target !== "one" || !overlay.id.choices || !(overlay.section ?? overlay.deploy?.section)) {
      throw new Error(`${at}.offers: its id isn't picked (target "one", id choices, and a bunny.jsonc section)`);
    }
    const made = context.commands.find((command) => command.id === action.offers);
    if (!made || made.params.length > 0) {
      throw new Error(`${at}.offers: "${action.offers}" isn't a command that makes one from its body alone`);
    }
  }
  if (action.linkIn !== undefined && !action.link) {
    throw new Error(`${at}.linkIn says where a link goes, but the action doesn't link (link: true)`);
  }
  if (action.byAddress && (action.target !== "one" || flags.has("url") || flags.has("token"))) {
    throw new Error(
      `${at}.byAddress gives the id another way (--url, --token), so it takes one (target "one") and has no such flags`,
    );
  }
  if (action.textBy !== undefined && (action.text === undefined || !keys.has(action.textBy))) {
    throw new Error(`${at}.textBy: "${action.textBy}" must be a field laying out the action's "text"`);
  }
  // Files the interface writes come out of the document, so they're a dotted path in it, and nothing else.
  if (action.writes !== undefined && !/^[A-Za-z]\w*(\.[A-Za-z]\w*)*$/.test(action.writes)) {
    throw new Error(`${at}.writes: "${action.writes}" isn't a dotted path in the document`);
  }
  // Kept out of what's printed so it only reaches .env: so it's saved there, and agents don't get it either.
  for (const path of action.unprinted ?? []) {
    if (!Object.values(action.env ?? {}).includes(path) || !action.secrets?.includes(path)) {
      throw new Error(`${at}.unprinted: "${path}" is printed nowhere, so it must be saved (env) and secret (secrets)`);
    }
  }
  for (const field of action.fields) checkField(`${at}.${field.key}`, field, action, keys, overlay, context);
  if (action.session) fail(checkSession(`${at}.session`, action.session, action.fields));
  const needs = checkNeeds(at, action);
  const rules = checkRules(at, action, keys, context.invariants);

  const { needs: _, ...rest } = action;
  return { ...rest, rules, ...(needs.length > 0 ? { needs } : {}) };
}

/** An object from the overlay, checked against the commands: names, choices, rules and what it replaces. */
export function checkObject(overlay: ResolvedObject, context: ActionContext): BusinessObject {
  const { commands } = context;
  const where = `objects["${overlay.path.join(" ")}"]`;
  fail(checkChoices(`${where}.id.choices`, overlay.id.choices, new Set(), context));
  const names = new Set<string>();
  const actions = overlay.actions.map((action): ObjectAction => {
    const at = `${where}.actions.${action.name}`;
    if (names.has(action.name)) throw new Error(`${at} is declared twice`);
    names.add(action.name);
    return checkAction(at, action, overlay, context);
  });
  if (overlay.section && overlay.deploy) {
    throw new Error(`${where}: an object bunny deploy manages links through its deploy section; drop "section"`);
  }
  if (overlay.section && !/^[a-z][a-z0-9-]*$/.test(overlay.section)) {
    throw new Error(`${where}: section "${overlay.section}" isn't a plain name`);
  }
  for (const [name, id] of Object.entries(overlay.replaces ?? {})) {
    const command = commands.find((entry) => entry.id === id);
    if (!command) throw new Error(`${where}.replaces.${name} names "${id}", which is not a command`);
    if (!names.has(name)) throw new Error(`${where}.replaces names "${name}", which is not one of its actions`);
    if (command.path.join(" ") !== [...overlay.path, name].join(" ")) {
      throw new Error(`${where}.replaces.${name}: "${id}" isn't at ${[...overlay.path, name].join(" ")}`);
    }
  }

  // Every object with a bunny.jsonc section says so in one place, deploy or not.
  const section = overlay.section ?? overlay.deploy?.section;
  return { ...overlay, ...(section ? { section } : {}), actions };
}
