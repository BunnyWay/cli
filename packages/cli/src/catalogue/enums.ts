import type { EnumMeta } from "./types.ts";

// Names match whatever their case, spacing, dashes or underscores: `pull-zone`, `Pull Zone` and `PullZone` are one name.
const normal = (text: string) => text.replace(/[\s_-]/g, "").toLowerCase();

/** The value a name stands for; a number, or a name the spec does not list, passes through. */
export const toValue = (meta: EnumMeta, input: unknown): unknown => {
  if (typeof input !== "string") return input;
  const index = meta.names.findIndex((name) => normal(name) === normal(input));
  if (index !== -1) return meta.values[index];
  const number = Number(input);
  return input.trim() !== "" && Number.isFinite(number) ? number : input;
};

/** The name of a value; one the spec does not list stays a number, so newer values still show. */
export const toName = (meta: EnumMeta, value: unknown): unknown => {
  const index = meta.values.indexOf(value as number);
  return index === -1 ? value : meta.names[index];
};

/** Every enum of a model, at its dotted path, renamed; arrays on the way are walked. */
export const namesIn = (
  value: unknown,
  enums: Readonly<Record<string, EnumMeta>> | undefined,
): unknown => {
  if (!enums || Object.keys(enums).length === 0) return value;
  const rename = (
    node: unknown,
    path: ReadonlyArray<string>,
    meta: EnumMeta,
  ): unknown => {
    if (Array.isArray(node))
      return node.map((item) => rename(item, path, meta));
    if (typeof node !== "object" || node === null) return node;
    const [key, ...rest] = path;
    if (key === undefined || !(key in node)) return node;
    const record = node as Record<string, unknown>;
    return {
      ...record,
      [key]:
        rest.length === 0
          ? Array.isArray(record[key])
            ? (record[key] as unknown[]).map((item) => toName(meta, item))
            : toName(meta, record[key])
          : rename(record[key], rest, meta),
    };
  };
  return Object.entries(enums).reduce(
    (node, [path, meta]) => rename(node, path.split("."), meta),
    value,
  );
};
