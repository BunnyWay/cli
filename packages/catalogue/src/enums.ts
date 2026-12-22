/**
 * Bunny's API speaks integer enums (`"Type": 2`). People and agents speak
 * names (`"Type": "CNAME"`). Names are the public form in both directions:
 * inputs accept a name (or the number), outputs show the name.
 *
 * Name matching ignores case, spaces, dashes and underscores, so `CNAME`,
 * `cname`, `Pull Zone` and `pull-zone` all work. A value the spec does not
 * list stays a number, so newer API values pass through unharmed.
 */
import type { EnumMeta, EnumPaths } from "@bunny.net/ir";

export type { EnumMeta, EnumPaths } from "@bunny.net/ir";

const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");

export const toName = (meta: EnumMeta, value: unknown) => {
  const index = typeof value === "number" ? meta.values.indexOf(value) : -1;

  return index >= 0 ? meta.names[index] : value;
};

export const toValue = (meta: EnumMeta, value: unknown) => {
  if (typeof value !== "string") {
    return value;
  }
  const index = meta.names.findIndex((name) => normalize(name) === normalize(value));
  if (index >= 0) {
    return meta.values[index];
  }
  const numeric = Number(value);

  return value.trim() !== "" && Number.isInteger(numeric) ? numeric : value;
};

const mapPath = (value: unknown, segments: ReadonlyArray<string>, map: (value: unknown) => unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => mapPath(item, segments, map));
  }
  const [head, ...rest] = segments;
  if (head === undefined || typeof value !== "object" || value === null || !(head in value)) {
    return value;
  }
  const record = value as Record<string, unknown>;

  return { ...record, [head]: rest.length > 0 ? mapPath(record[head], rest, map) : map(record[head]) };
};

/** Apply `convert` to every enum in `value`, at any depth. */
export const mapEnums = (
  value: unknown,
  paths: EnumPaths | undefined,
  convert: (meta: EnumMeta, value: unknown) => unknown,
): unknown =>
  Object.entries(paths ?? {}).reduce(
    (current, [path, meta]) => mapPath(current, path.split("."), (item) => convert(meta, item)),
    value,
  );
