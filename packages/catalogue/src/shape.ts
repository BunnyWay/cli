/**
 * What comes back out. Every result, CLI or MCP, passes through here:
 *
 * 1. Turn integer enums into names (`"Type": 2` → `"Type": "CNAME"`).
 * 2. Project each item to the command's default view (or the caller's `fields`).
 * 3. Drop secret fields for agents (`redact`).
 * 4. Strip nulls, empty strings and empty arrays/objects. `false` and `0` stay.
 * 5. Cap lists for agents, with a note on how to get the rest.
 *
 * `full` skips the rest and returns the API's response as decoded, numbers included, secret fields dropped by the same rule.
 */

import { Catalogue, type CommandMeta } from "./catalogue.ts";
import { mapEnums, toName } from "./enums.ts";

export interface ShapeOptions {
  /** Fields to return instead of the default view. Dotted paths reach into arrays: `Hostnames.Value`. */
  readonly fields?: ReadonlyArray<string>;
  readonly full?: boolean;
  /** Maximum items in a list. */
  readonly limit?: number;
  /** Drop secret fields: `always`, or only those not asked for (`unasked`), by name or with `full`. */
  readonly redact?: "always" | "unasked";
}

type Json = Record<string, unknown>;

const isPlainObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);

const isEmpty = (value: unknown) =>
  value === null ||
  value === undefined ||
  value === "" ||
  (Array.isArray(value) && value.length === 0) ||
  (isPlainObject(value) && Object.keys(value).length === 0);

export const stripEmpty = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(stripEmpty).filter((item) => !isEmpty(item));
  }
  if (!isPlainObject(value)) {
    return value;
  }
  const out: Json = {};
  for (const [key, child] of Object.entries(value)) {
    const stripped = stripEmpty(child);
    if (!isEmpty(stripped)) out[key] = stripped;
  }

  return out;
};

/** Keep only `paths` (dotted), mapping through arrays. */
export const pick = (value: unknown, paths: ReadonlyArray<string>): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => pick(item, paths));
  }
  if (!isPlainObject(value)) {
    return value;
  }
  const nested = new Map<string, string[]>();
  for (const path of paths) {
    const [head, ...rest] = path.split(".") as [string, ...string[]];
    const children = nested.get(head) ?? [];
    if (rest.length > 0) children.push(rest.join("."));
    nested.set(head, children);
  }
  const out: Json = {};
  for (const [key, children] of nested) {
    if (!(key in value)) continue;
    out[key] = children.length > 0 ? pick(value[key], children) : value[key];
  }

  return out;
};

const secrets = new Set(Catalogue.secretFields);
const NONE: ReadonlySet<string> = new Set();

const redact = (value: unknown, asked: ReadonlySet<string>): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => redact(item, asked));
  }
  if (!isPlainObject(value)) {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !secrets.has(key) || asked.has(key))
      .map(([key, child]) => [key, redact(child, asked)]),
  );
};

export const shape = (command: CommandMeta, value: unknown, options: ShapeOptions = {}): unknown => {
  if (value === undefined) return value;
  if (options.full) return options.redact === "always" ? redact(value, NONE) : value;
  const fields = options.fields?.length ? options.fields : command.view;
  const asked =
    options.redact === "always" ? NONE : new Set((options.fields ?? []).map((field) => field.split(".")[0] as string));
  const enums = command.response?.model ? Catalogue.enums[command.response.model] : undefined;
  const shapeItem = (item: unknown) => {
    const named = mapEnums(item, enums, toName);
    const projected = fields ? pick(named, fields) : named;

    return stripEmpty(options.redact ? redact(projected, asked) : projected);
  };

  // Lists come as an array or as a page, whatever the spec says: check the value.
  if (Array.isArray(value)) {
    const items = options.limit && value.length > options.limit ? value.slice(0, options.limit) : value;
    const shaped = items.map(shapeItem);
    if (items.length === value.length) {
      return shaped;
    }

    return {
      Items: shaped,
      Returned: items.length,
      TotalItems: value.length,
      Note: `Showing ${items.length} of ${value.length}. Raise limit, or filter with the command's search parameter.`,
    };
  }
  // A page holds its list in `Items`, or the field the IR names (Stream's `items`).
  const itemsField = command.response?.paging?.items ?? "Items";
  if (isPlainObject(value) && Array.isArray(value[itemsField])) {
    const all = value[itemsField] as ReadonlyArray<unknown>;
    const items = options.limit && all.length > options.limit ? all.slice(0, options.limit) : all;
    const page: Json = { ...value, [itemsField]: items.map(shapeItem) };
    if (items.length < all.length) {
      page.Returned = items.length;
      page.Note = `Showing ${items.length} of ${all.length} on this page. Raise limit, or use page/${command.response?.paging?.size ?? "perPage"}.`;
    }

    return page;
  }

  return shapeItem(value);
};

/** Fields an agent can ask for on this command, for `describe`. */
export const availableFields = (command: CommandMeta) =>
  command.response?.model ? Catalogue.models[command.response.model] : undefined;
