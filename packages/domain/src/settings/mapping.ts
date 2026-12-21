/**
 * From the resources a group's state lives on to the state itself. Most
 * settings are a field of the resource; some live on a linked resource (a
 * library's CDN token switch is on its pull zone). The usecase reads them;
 * this only picks each setting's value and checks the result.
 */
import { Schema } from "effect";
import { decodeObject } from "../kernel/errors.ts";
import { type EnumMeta, settingsState, type ValueType } from "./model.ts";

/** A resource as the API returns it: only its fields matter here. */
export const ResourceWire = Schema.Record(Schema.String, Schema.Unknown);
export type ResourceWire = typeof ResourceWire.Type;

/** Where a setting's value is, once the linked resources are read. */
export type Located = { readonly on: "resource" | (string & {}); readonly field: string };

/** A value setting's place, its type, and an integer enum's names. */
export type LocatedValue = Located & { readonly type: ValueType; readonly enum?: EnumMeta };

/** An enum's wire value as its name; anything else as the API sent it, or null when it sent nothing. */
const nameOrRaw = (raw: unknown, value: LocatedValue) => {
  if (raw === undefined || raw === null) return null;
  if (!value.enum || typeof raw !== "number") return raw;
  const at = value.enum.values.indexOf(raw);

  return at < 0 ? raw : value.enum.names[at];
};

export const stateFromResources = (
  object: string,
  id: unknown,
  located: Readonly<Record<string, Located>>,
  values: Readonly<Record<string, LocatedValue>>,
  resource: ResourceWire,
  linked: Readonly<Record<string, ResourceWire>>,
) => {
  const sourceOf = (where: Located) => (where.on === "resource" ? resource : linked[where.on]);
  const encoded = {
    // A switch the API leaves out is off.
    ...Object.fromEntries(
      Object.entries(located).map(([option, where]) => [option, sourceOf(where)?.[where.field] === true]),
    ),
    ...Object.fromEntries(
      Object.entries(values).map(([name, where]) => [name, nameOrRaw(sourceOf(where)?.[where.field], where)]),
    ),
  };
  const schema = settingsState(
    Object.keys(located),
    Object.fromEntries(
      Object.entries(values).map(([name, where]) => [name, { type: where.type, names: where.enum?.names }]),
    ),
  );

  return decodeObject(schema, object, id)(encoded);
};
