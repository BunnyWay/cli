/** Checks on one action field: its type's options, default, questions, and what it links or connects to. */
import type { Choices, Clause, ObjectAction, ObjectField } from "@bunny.net/ir";
import type { ResolvedObject } from "../../overlay/index.ts";
import { checkChoicesFrom } from "../commands.ts";
import { fail } from "../spec.ts";
import type { ObjectContext } from "./context.ts";

export function checkChoices(
  where: string,
  choices: Choices | undefined,
  fields: ReadonlySet<string>,
  context: ObjectContext,
): ReadonlyArray<string> {
  if (!choices) return [];
  if ("from" in choices) return checkChoicesFrom(where, choices, context.commands, context.schemas);
  if ("handler" in choices) {
    for (const field of choices.uses ?? []) {
      if (!fields.has(field)) return [`${where} uses "${field}", which is not a field of the action`];
    }
  }
  return [];
}

export function checkClauses(
  where: string,
  clauses: ReadonlyArray<Clause>,
  fields: ReadonlySet<string>,
): ReadonlyArray<string> {
  return clauses.flatMap((clause) =>
    fields.has(clause.field) ? [] : [`${where} tests "${clause.field}", which is not a field of the action`],
  );
}

/**
 * A `records` field: its entries' keys, each once, of the types an entry
 * holds, and no flag can take it (only bunny.jsonc fills one in), so it's
 * never positional, asked for or required. Only a records field has `fields`.
 */
export function checkRecords(
  where: string,
  field: Pick<ObjectField, "type" | "fields" | "positional" | "ask" | "required" | "local" | "pattern">,
): ReadonlyArray<string> {
  if (field.type !== "records") return field.fields ? [`${where}.fields: only a records field has fields`] : [];
  if (!field.fields?.length) return [`${where}: a records field lists its entries' keys (fields)`];
  if (field.positional || field.ask || field.local || field.pattern) {
    return [`${where}: no flag takes a records field, so it can't be positional, asked for, local or a pattern`];
  }
  const keys = new Set<string>();
  for (const inner of field.fields) {
    if (keys.has(inner.key)) return [`${where}.fields.${inner.key} is declared twice`];
    keys.add(inner.key);
    if (inner.pattern && inner.type !== "string")
      return [`${where}.fields.${inner.key}: a pattern needs type "string"`];
    if (inner.local && (inner.toAdd || inner.once)) {
      return [`${where}.fields.${inner.key}: a local key isn't sent, so it can't be toAdd or once`];
    }
  }
  return [];
}

/** A field's default, checked against what the field takes. */
export function checkDefault(where: string, field: ObjectField): ReadonlyArray<string> {
  const value = field.default;
  if (value === undefined) return [];
  if (field.type === "list" || field.type === "map" || field.type === "records")
    return [`${where}: a ${field.type} has no default`];
  const ok =
    field.type === "boolean"
      ? typeof value === "boolean"
      : field.type === "integer"
        ? Number.isInteger(value)
        : field.type === "number"
          ? typeof value === "number" && Number.isFinite(value)
          : field.type === "choice"
            ? typeof value === "string" && (field.values ?? []).includes(value)
            : typeof value === "string" && value !== "";
  if (!ok) return [`${where}: default ${JSON.stringify(value)} isn't a ${field.type} it takes`];
  if (field.required) return [`${where}: a required field has no use for a default`];
  if (field.local) return [`${where}: a local path has no default`];
  if (field.pattern && !new RegExp(`^(?:${field.pattern.regex})$`).test(String(value))) {
    return [`${where}: default ${JSON.stringify(value)} doesn't match its own pattern`];
  }
  return [];
}

/**
 * A field naming a saved connection: a string, no secret itself, on an
 * action that reads the vault; and the action that saves one is the
 * object's, saves to the vault, and has the credential fields (env or
 * secret) an interface may take for one run instead.
 */
export function checkConnection(
  where: string,
  field: Pick<ObjectField, "type" | "secret" | "connection">,
  action: { readonly needs?: ReadonlyArray<string> },
  overlay: Pick<ResolvedObject, "actions">,
): ReadonlyArray<string> {
  const savedBy = field.connection?.savedBy ?? "";
  const saver = overlay.actions.find((each) => each.name === savedBy);
  return [
    ...(field.type !== "string" ? [`${where}: a connection is named by a string (source:name)`] : []),
    ...(field.secret ? [`${where}: a connection's name isn't a secret; its values are`] : []),
    ...(!action.needs?.includes("vault") ? [`${where}: an action naming a connection needs "vault"`] : []),
    ...(!saver ? [`${where}.connection.savedBy: the object has no action "${savedBy}"`] : []),
    ...(saver && !saver.needs?.includes("vault")
      ? [`${where}.connection.savedBy: "${savedBy}" doesn't need "vault"`]
      : []),
    ...(saver && !saver.fields.some((each) => each.secret || each.env)
      ? [`${where}.connection.savedBy: "${savedBy}" has no credential fields (env or secret)`]
      : []),
  ];
}

/**
 * A field filled from the linked bunny.jsonc entry: a string, boolean or
 * integer, optional unless it's positional (the CLI reads every positional as
 * optional, so the link can fill it in before the input is checked), on an
 * object with a section, under a key that's a plain name and isn't one the
 * section already has (`id`, `name`, a deploy key).
 */
export function checkFromLink(
  at: string,
  field: Pick<ObjectField, "fromLink" | "type" | "required" | "positional">,
  object: Pick<ResolvedObject, "section" | "deploy">,
): ReadonlyArray<string> {
  const key = field.fromLink ?? "";
  if (!(object.section ?? object.deploy?.section)) {
    return [`${at}.fromLink: the object has no bunny.jsonc section to link through (deploy or section)`];
  }
  if (!["string", "boolean", "integer"].includes(field.type) || (field.required && !field.positional)) {
    return [`${at}.fromLink is for a string, boolean or integer field, optional unless it's positional`];
  }
  if (!/^[a-z][A-Za-z0-9]*$/.test(key)) return [`${at}.fromLink: "${key}" isn't a plain key`];
  if (["id", "name"].includes(key) || object.deploy?.fields.some((each) => each.key.split(".")[0] === key)) {
    return [`${at}.fromLink: "${key}" is already a key of the section`];
  }
  return [];
}

/** A session asks for one field again and again: an optional string the action takes, not an argument. */
export function checkSession(
  at: string,
  session: NonNullable<ObjectAction["session"]>,
  fields: ReadonlyArray<Pick<ObjectField, "key" | "type" | "required" | "positional" | "local">>,
): ReadonlyArray<string> {
  const field = fields.find((each) => each.key === session.field);
  if (!field) return [`${at}.field: "${session.field}" is not a field of the action`];
  if (field.type !== "string" || field.required || field.positional || field.local) {
    return [`${at}.field: "${session.field}" must be an optional string flag`];
  }
  if (session.prompt.trim() === "") return [`${at}.prompt is empty`];
  const { history, saved, timing, confirm = [], set = [], commands = "" } = session;
  const own = [
    ...[...set, ...confirm].map((each) => each.command),
    ...(timing ? [timing] : []),
    ...(history ? [history.clear] : []),
    ...(saved ? [saved.save, saved.run, saved.list, saved.remove] : []),
  ];
  return [
    ...own
      .filter((command) => commands === "" || !command.startsWith(commands))
      .map((command) => `${at}: "${command}" doesn't start with ${at}.commands`),
    ...own
      .filter((command, index) => own.indexOf(command) !== index)
      .map((command) => `${at}: "${command}" is given twice`),
    ...set
      .filter((each) => each.field === session.field || !fields.some((field) => field.key === each.field))
      .map((each) => `${at}.set: "${each.field}" is not another field of the action`),
    ...[history?.file, saved?.folder]
      .filter((name) => name !== undefined && !/^[a-z][a-z0-9_-]*$/.test(name))
      .map((name) => `${at}: "${name}" isn't a plain file name`),
  ];
}

/** One field of an overlay action, every check above in turn; throws on the first problem. */
export function checkField(
  at: string,
  field: ResolvedObject["actions"][number]["fields"][number],
  action: ResolvedObject["actions"][number],
  keys: ReadonlySet<string>,
  overlay: ResolvedObject,
  context: ObjectContext,
): void {
  fail(checkRecords(at, field));
  if (field.type === "choice" && !field.values?.length) throw new Error(`${at} is a choice without values`);
  if ((field.pattern || field.local) && field.type !== "string") {
    throw new Error(`${at}: a pattern or local path needs type "string"`);
  }
  if (field.pattern) new RegExp(field.pattern.regex);
  if (field.short !== undefined) {
    const taken = action.fields.some((each) => each !== field && each.short === field.short);
    if (!/^[a-z]$/.test(field.short) || "hv".includes(field.short) || taken || field.positional) {
      throw new Error(`${at}.short: "${field.short}" must be one letter, not h or v, no other field has, for a flag`);
    }
  }
  if (field.local && field.ask) throw new Error(`${at}: a local path isn't asked for`);
  if (field.fromLink !== undefined) fail(checkFromLink(at, field, overlay));
  if (field.connection !== undefined) fail(checkConnection(at, field, action, overlay));
  fail(checkDefault(at, field));
  fail(checkClauses(`${at}.ask.when`, field.ask?.when ?? [], keys));
  fail(checkChoices(`${at}.ask.choices`, field.ask?.choices, keys, context));
}
