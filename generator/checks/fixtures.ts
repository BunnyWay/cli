/**
 * Small made-up commands, fields and business objects for the checks'
 * tests: each builder fills in what the IR requires, so a test spells out
 * only what its check reads.
 */
import {
  type BodyMeta,
  type BusinessObject,
  type CommandMeta,
  type FieldMeta,
  type ObjectAction,
  type ObjectField,
  type ParamMeta,
  toolName,
} from "@bunny.net/ir";
import { flagName } from "../naming.ts";

export const field = (name: string, rest: Partial<FieldMeta> = {}): FieldMeta => ({
  name,
  flag: flagName(name),
  type: "string",
  required: false,
  ...rest,
});

export const param = (name: string, rest: Partial<ParamMeta> = {}): ParamMeta => ({
  ...field(name),
  in: "path",
  required: true,
  ...rest,
});

/** A JSON body whose schema has a property for each field, plus `extra` properties. */
export const body = (fields: ReadonlyArray<FieldMeta>, rest: Partial<BodyMeta> = {}): BodyMeta => ({
  required: true,
  schema: {
    type: "object",
    properties: Object.fromEntries(fields.map((each) => [each.name, { type: each.type }])),
  },
  fields,
  ...rest,
});

/** A command at `id`'s path; a GET reads only. */
export const command = (id: string, rest: Partial<CommandMeta> = {}): CommandMeta => {
  const path = id.split(".");
  const method = rest.method ?? "GET";
  return {
    id,
    path,
    tool: toolName(path),
    operationId: `${id}Op`,
    client: "core",
    method,
    httpPath: `/${path.join("/")}`,
    summary: id,
    group: path[0] as string,
    readOnly: method === "GET",
    destructive: method === "DELETE",
    params: [],
    ...rest,
  };
};

export const objectField = (key: string, rest: Partial<ObjectField> = {}): ObjectField => ({
  key,
  flag: key,
  description: key,
  type: "string",
  ...rest,
});

export const action = (name: string, rest: Partial<ObjectAction> = {}): ObjectAction => ({
  name,
  summary: name,
  target: "none",
  readOnly: false,
  fields: [],
  rules: [],
  handler: `thing.${name}`,
  output: "Thing",
  ...rest,
});

export const object = (path: string, rest: Partial<BusinessObject> = {}): BusinessObject => ({
  path: path.split(" "),
  singular: "thing",
  description: "Things",
  id: { name: "thing", schema: "PositiveId" },
  actions: [],
  ...rest,
});
