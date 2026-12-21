import { MAX_BODY_FIELDS } from "@bunny.net/ir";
import type { CommandMeta, FieldMeta, JsonSchema, ParamMeta } from "./catalogue.ts";
import { describeLookup, lookupBrand } from "./lookup.ts";

/** Shaping options agents can pass alongside the command's own input. */
export const SHAPE_KEYS = ["fields", "full", "limit"] as const;

const fieldSchema = (field: FieldMeta): JsonSchema => {
  if (field.enumNames) {
    return { type: "string", enum: field.enumNames, ...(field.description && { description: field.description }) };
  }
  const description = [field.description, field.format === "date-time" ? "ISO 8601 date-time" : undefined]
    .filter(Boolean)
    .join(". ");

  if (field.type === "array") {
    return { type: "array", items: { type: "string" }, ...(description && { description }) };
  }

  return {
    type: field.type,
    ...(field.enum && { enum: field.enum }),
    ...(description && { description }),
  };
};

/**
 * An id that takes a name too: the id's own type or a string, said in the
 * description, so an agent can pass `example.com` for a DNS zone.
 */
export const idOrNameSchema = (brand: string | undefined, description?: string): JsonSchema | undefined => {
  const found = lookupBrand(brand);
  if (!found) return undefined;
  const said = [describeLookup(brand), description].filter(Boolean).join(". ");
  return found.type === "integer"
    ? { anyOf: [{ type: "integer" }, { type: "string" }], description: said }
    : { type: "string", description: said };
};

const paramSchema = (param: ParamMeta): JsonSchema =>
  idOrNameSchema(param.brand, param.description) ?? fieldSchema(param);

/**
 * Keep the required properties of a large body and the ones its overlay
 * shows up front (`bodyFields`, the CLI's body flags too). The rest stay
 * reachable: the description says how many were left out and how to get them.
 */
const slimBody = (command: CommandMeta): JsonSchema => {
  const body = command.body;
  const schema = body?.schema ?? {};
  const properties = (schema.properties ?? {}) as Record<string, JsonSchema>;
  const names = Object.keys(properties);
  if (!body || names.length <= MAX_BODY_FIELDS) {
    return schema;
  }
  const required = (schema.required ?? []) as string[];
  const keep = new Set([...required, ...(body.common ?? [])]);
  const hidden = names.length - keep.size;

  return {
    ...schema,
    additionalProperties: true,
    description: `${hidden} more optional fields not shown. Describe this tool with full: true to see them all.`,
    properties: Object.fromEntries(names.filter((name) => keep.has(name)).map((name) => [name, properties[name]])),
  };
};

const shapeProperties = (command: CommandMeta): Record<string, JsonSchema> => {
  if (!command.response) {
    return {};
  }
  const view = command.view?.join(", ");
  const isList = command.response.shape !== "item";

  return {
    fields: {
      type: "array",
      items: { type: "string" },
      description: `Response fields to return${view ? ` instead of the default (${view})` : ""}. Dotted paths reach into arrays.`,
    },
    full: { type: "boolean", description: "Return the whole response, unshaped. Large." },
    ...(isList && { limit: { type: "integer", description: "Maximum items to return (default 25)." } }),
  };
};

/**
 * The flat input schema shared by MCP tools and `bunny schema`: path and
 * query params at the top level, the request body under `body`. Agents get
 * a slim body and the shaping options; `full` gives the whole schema.
 */
export const inputSchema = (command: CommandMeta, options: { slim?: boolean; shaping?: boolean } = {}): JsonSchema => {
  const properties: Record<string, JsonSchema> = {};
  const required: string[] = [];
  for (const param of command.params) {
    properties[param.name] = paramSchema(param);
    if (param.required) required.push(param.name);
  }
  if (command.body) {
    properties.body = options.slim ? slimBody(command) : command.body.schema;
    if (command.body.required) required.push("body");
  }
  if (options.shaping) {
    for (const [key, schema] of Object.entries(shapeProperties(command))) {
      // A command's own parameter wins over a shaping option of the same name.
      if (!(key in properties)) properties[key] = schema;
    }
  }

  return { type: "object", properties, required, additionalProperties: false };
};
