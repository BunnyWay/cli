import { namesIn } from "./enums.ts";
import type { CommandMeta } from "./types.ts";

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  !(value instanceof Date);

const isEmpty = (value: unknown) =>
  value === null ||
  value === undefined ||
  value === "" ||
  (Array.isArray(value) && value.length === 0) ||
  (isRecord(value) && Object.keys(value).length === 0);

/** Nulls, empty strings and empty arrays and objects dropped, at every depth; `false` and `0` stay. */
export const stripEmpty = (value: unknown): unknown => {
  if (Array.isArray(value))
    return value.map(stripEmpty).filter((item) => !isEmpty(item));
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .map(([key, child]) => [key, stripEmpty(child)] as const)
      .filter(([, child]) => !isEmpty(child)),
  );
};

/** The value at a dotted path; through an array it is the list of what each item holds there. */
export const valueAt = (value: unknown, path: string): unknown => {
  const [key, ...rest] = path.split(".");
  if (Array.isArray(value)) return value.map((item) => valueAt(item, path));
  if (!isRecord(value) || key === undefined) return undefined;
  return rest.length === 0 ? value[key] : valueAt(value[key], rest.join("."));
};

/** An item cut down to `fields`, keeping its nesting: `Hostnames.Value` keeps `{ Hostnames: [{ Value }] }`. */
export const project = (
  item: unknown,
  fields: ReadonlyArray<string>,
): unknown => {
  if (Array.isArray(item)) return item.map((entry) => project(entry, fields));
  if (!isRecord(item)) return item;
  const out: Json = {};
  const nested = new Map<string, string[]>();
  for (const field of fields) {
    const [key = "", ...rest] = field.split(".");
    if (!(key in item)) continue;
    if (rest.length === 0) out[key] = item[key];
    else nested.set(key, [...(nested.get(key) ?? []), rest.join(".")]);
  }
  for (const [key, inner] of nested) out[key] = project(item[key], inner);
  return out;
};

export interface ShapeOptions {
  /** Fields instead of the default view. */
  readonly fields?: ReadonlyArray<string>;
  /** The answer as the API sent it, enum numbers included. */
  readonly full?: boolean;
}

/** One item for display: enums by name, cut to its view, secrets out unless named, empties dropped. */
const shapeItem = (
  meta: CommandMeta,
  item: unknown,
  options: ShapeOptions,
): unknown => {
  const named = namesIn(item, meta.response.enums);
  const fields = options.fields ?? meta.view;
  if (fields) return stripEmpty(project(named, fields));
  if (!isRecord(named)) return stripEmpty(named);
  const visible = Object.fromEntries(
    Object.entries(named).filter(([key]) => !meta.secretFields.includes(key)),
  );
  return stripEmpty(visible);
};

/** `value` with every key named in `secrets` removed, at any depth. */
const withoutSecrets = (
  value: unknown,
  secrets: ReadonlyArray<string>,
): unknown => {
  if (Array.isArray(value))
    return value.map((item) => withoutSecrets(item, secrets));
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !secrets.includes(key))
      .map(([key, inner]) => [key, withoutSecrets(inner, secrets)]),
  );
};

/** What a command's answer becomes in JSON output, for every response shape. */
export const shape = (
  meta: CommandMeta,
  value: unknown,
  options: ShapeOptions = {},
): unknown => {
  // The whole answer still leaves secrets out; `--fields` is how one is asked for.
  if (options.full) return withoutSecrets(value, meta.secretFields);
  switch (meta.response.shape) {
    case "none":
      return value;
    case "list":
      return Array.isArray(value)
        ? value.map((item) => shapeItem(meta, item, options))
        : value;
    case "page": {
      if (!isRecord(value)) return value;
      const items = Array.isArray(value.Items) ? value.Items : [];
      return {
        ...value,
        Items: items.map((item) => shapeItem(meta, item, options)),
      };
    }
    case "item":
      return shapeItem(meta, value, options);
  }
};

/** The rows a table shows: a list's items, a page's items, or the one item. */
export const rowsOf = (
  meta: CommandMeta,
  shaped: unknown,
): ReadonlyArray<unknown> => {
  if (meta.response.shape === "page" && isRecord(shaped)) {
    return Array.isArray(shaped.Items) ? shaped.Items : [];
  }
  return Array.isArray(shaped) ? shaped : [shaped];
};

/** Columns for a table: the overlay's, the fields asked for, the view, or every scalar the first row has. */
export const columnsOf = (
  meta: CommandMeta,
  rows: ReadonlyArray<unknown>,
  fields?: ReadonlyArray<string>,
): ReadonlyArray<string> =>
  fields ??
  meta.dx.columns ??
  meta.view ??
  Object.entries(isRecord(rows[0]) ? rows[0] : {})
    .filter(
      ([, value]) =>
        !isRecord(value) && !(Array.isArray(value) && value.some(isRecord)),
    )
    .map(([key]) => key);

/** A cell as text: lists joined, booleans as yes or no, nothing as empty. */
export const cell = (value: unknown): string => {
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) return value.map(cell).filter(Boolean).join(", ");
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (value instanceof Date) return value.toISOString();
  if (isRecord(value)) return JSON.stringify(value);
  return String(value);
};
