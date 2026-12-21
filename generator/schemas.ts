/**
 * Reading the merged spec's schemas: following `$ref`s and wrappers, the
 * JSON Schemas the IR carries (for MCP tools, and for the generic executor
 * to decode answers with), integer enums' names, and a field or parameter
 * as a flag.
 */
import type { EnumMeta, FieldMeta, JsonSchema, ScalarType } from "@bunny.net/ir";
import type { Schema } from "./checks/spec.ts";
import { enumDescription, flagName } from "./naming.ts";

export const refName = (ref: string) => ref.replace("#/components/schemas/", "");

const omit = (schema: Schema, keys: string[]) =>
  Object.fromEntries(Object.entries(schema).filter(([key]) => !keys.includes(key)));

const nullable = (schema: JsonSchema): JsonSchema =>
  typeof schema.type === "string" && !schema.enum && !schema.oneOf
    ? { ...schema, type: [schema.type, "null"] }
    : { anyOf: [schema, { type: "null" }] };

/**
 * An integer enum's names: `x-enumNames`, or a `oneOf` of single-value
 * members with titles (`{ title: "Finished", enum: [4] }`), as Stream says it.
 */
const enumOf = (schema: Schema): EnumMeta | undefined => {
  const names = schema["x-enumNames"];
  if (Array.isArray(names) && Array.isArray(schema.enum)) {
    return { values: schema.enum as number[], names: names as string[] };
  }
  const members = schema.oneOf;
  if (Array.isArray(members) && members.length > 1) {
    const titled = (members as Schema[]).filter(
      (member) =>
        typeof member.title === "string" &&
        Array.isArray(member.enum) &&
        member.enum.length === 1 &&
        typeof member.enum[0] === "number",
    );
    if (titled.length === members.length) {
      return {
        values: titled.map((member) => (member.enum as number[])[0] as number),
        names: titled.map((member) => member.title as string),
      };
    }
  }

  return undefined;
};

const isEnumListing = (text: unknown) =>
  typeof text === "string" && (/^\d+ = /.test(text) || text.startsWith("<details>"));

const pickDocs = (schema: Schema) =>
  Object.fromEntries(Object.entries(schema).filter(([key]) => key === "description" || key === "nullable"));

const scalarType = (schema: Schema): ScalarType | "array" | undefined => {
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;

  return type === "string" || type === "integer" || type === "number" || type === "boolean" || type === "array"
    ? type
    : undefined;
};

/** The readers over one document's component schemas, each following its `$ref`s there. */
export function schemaReader(schemas: Readonly<Record<string, Schema>>) {
  /** Follow a `$ref` or a single-member `oneOf`/`allOf` wrapper, keeping the outer description. */
  const resolve = (schema: Schema): Schema => {
    if (typeof schema.$ref === "string") {
      return { ...resolve(schemas[refName(schema.$ref)] ?? {}), ...omit(schema, ["$ref"]) };
    }
    for (const key of ["oneOf", "allOf"] as const) {
      const members = schema[key];
      if (Array.isArray(members) && members.length === 1) {
        return { ...resolve(members[0] as Schema), ...omit(schema, [key]) };
      }
    }

    return schema;
  };

  /**
   * Inline every `$ref` so MCP clients get a self-contained JSON Schema.
   * OpenAPI 3.0 `nullable` becomes a JSON Schema type union; vendor `x-*` keys
   * are dropped except `x-enumNames`, folded into the description.
   */
  const toJsonSchema = (input: Schema, seen: ReadonlySet<string> = new Set()): JsonSchema => {
    if (typeof input.$ref === "string") {
      const name = refName(input.$ref);
      if (seen.has(name)) {
        return { type: "object", description: `${name} (recursive)` };
      }

      return { ...toJsonSchema(schemas[name] ?? {}, new Set([...seen, name])), ...pickDocs(input) };
    }

    const schema = resolveWrappers(input, seen);
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(schema)) {
      if (key.startsWith("x-") || key === "nullable" || key === "format") {
        continue;
      }
      if (key === "properties" && value && typeof value === "object") {
        out.properties = Object.fromEntries(
          Object.entries(value as Record<string, Schema>).map(([prop, child]) => [prop, toJsonSchema(child, seen)]),
        );
      } else if (key === "items" && value && typeof value === "object") {
        out.items = toJsonSchema(value as Schema, seen);
      } else if ((key === "oneOf" || key === "anyOf" || key === "allOf") && Array.isArray(value)) {
        out[key] = value.map((child) => toJsonSchema(child as Schema, seen));
      } else if (key === "additionalProperties" && value && typeof value === "object") {
        out.additionalProperties = toJsonSchema(value as Schema, seen);
      } else {
        out[key] = value;
      }
    }
    // Integer enums are exposed by name (`"Type": "CNAME"`); buildInput maps names back to values.
    const names = schema["x-enumNames"];
    if (Array.isArray(names) && Array.isArray(schema.enum)) {
      out.type = "string";
      out.enum = schema.nullable === true ? [...names, null] : names;
      delete out.description;
    }
    if (schema.nullable === true && typeof out.type === "string") {
      out.type = [out.type, "null"];
    }

    return out;
  };

  /**
   * A response body's JSON Schema as the API sends it, for the generic
   * executor to decode with: `$ref`s inlined, `nullable` as a type union.
   * Documentation, string constraints and enums are dropped, and objects
   * stay open: the API adds fields and enum values before the spec does, and
   * a value the spec doesn't list passes through as it does for the generated
   * clients. So drift means a missing required field or a wrong type.
   */
  const toWireSchema = (input: Schema, seen: ReadonlySet<string> = new Set()): JsonSchema => {
    if (typeof input.$ref === "string") {
      const name = refName(input.$ref);
      const target = schemas[name] ?? {};
      const inner = seen.has(name) ? {} : toWireSchema(target, new Set([...seen, name]));

      return input.nullable === true ? nullable(inner) : inner;
    }
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input)) {
      if (key === "properties" && value && typeof value === "object") {
        out.properties = Object.fromEntries(
          Object.entries(value as Record<string, Schema>).map(([prop, child]) => [prop, toWireSchema(child, seen)]),
        );
      } else if (key === "items" && value && typeof value === "object") {
        out.items = toWireSchema(value as Schema, seen);
      } else if ((key === "oneOf" || key === "anyOf" || key === "allOf") && Array.isArray(value)) {
        out[key] = value.map((child) => toWireSchema(child as Schema, seen));
      } else if (key === "additionalProperties" && value && typeof value === "object") {
        out.additionalProperties = toWireSchema(value as Schema, seen);
      } else if (key === "type" || key === "required") {
        out[key] = value;
      }
    }
    // Enum members (`{ title: "Finished", enum: [4] }`) are all alike once their values are dropped.
    for (const key of ["oneOf", "anyOf"] as const) {
      const members = out[key];
      if (Array.isArray(members) && members.length > 1) {
        const distinct = [...new Set(members.map((member) => JSON.stringify(member)))];
        if (distinct.length === 1) {
          delete out[key];
          Object.assign(out, members[0]);
        }
      }
    }
    // A single-member wrapper (`oneOf: [{ $ref }]`, kept for its description) is the member.
    for (const key of ["oneOf", "allOf"] as const) {
      const members = out[key];
      if (Array.isArray(members) && members.length === 1 && Object.keys(out).length === 1) {
        return input.nullable === true ? nullable(members[0] as JsonSchema) : (members[0] as JsonSchema);
      }
    }

    return input.nullable === true ? nullable(out) : out;
  };

  /**
   * Every integer enum reachable from a schema, keyed by dotted path through
   * objects and arrays: `Type`, `Hostnames.CertificateKeyType`, `Records.Type`.
   */
  const collectEnums = (
    input: Schema,
    prefix = "",
    seen: ReadonlySet<string> = new Set(),
  ): Record<string, EnumMeta> => {
    if (typeof input.$ref === "string") {
      const name = refName(input.$ref);

      return seen.has(name) ? {} : collectEnums(schemas[name] ?? {}, prefix, new Set([...seen, name]));
    }
    const schema = resolve(input);
    const found = enumOf(schema);
    if (found && prefix) {
      return { [prefix]: found };
    }
    if (schema.type === "array" && schema.items) {
      return collectEnums(schema.items as Schema, prefix, seen);
    }
    const properties = (schema.properties as Record<string, Schema> | undefined) ?? {};

    return Object.assign(
      {},
      ...Object.entries(properties).map(([key, child]) => collectEnums(child, prefix ? `${prefix}.${key}` : key, seen)),
    );
  };

  const resolveWrappers = (schema: Schema, seen: ReadonlySet<string>): Schema => {
    for (const key of ["oneOf", "allOf"] as const) {
      const members = schema[key];
      if (Array.isArray(members) && members.length === 1) {
        const inner = toJsonSchema(members[0] as Schema, seen);
        const outer = omit(schema, isEnumListing(schema.description) ? [key, "description"] : [key]);

        return { ...inner, ...outer };
      }
    }

    return schema;
  };

  /** A parameter or body property as a flag: undefined for one no flag can take (an object, a list of non-strings). */
  const toField = (name: string, raw: Schema, required: boolean, description?: string): FieldMeta | undefined => {
    const schema = resolve(raw);
    const type = scalarType(schema);
    if (!type) {
      return undefined;
    }
    if (type === "array") {
      const items = resolve((schema.items as Schema) ?? {});
      if (scalarType(items) !== "string") {
        return undefined;
      }
    }

    // `x-enumNames`, or Stream's titled `oneOf` members, so `--stream-type Channel` works as `--type CNAME` does.
    const named = enumOf(schema);
    const enumNames = named?.names;
    const values = (schema.enum as Array<string | number> | undefined) ?? named?.values;
    const text = (description ?? (schema.description as string | undefined))?.trim();
    // The spec repeats integer enums as "0 = Full\n1 = Lite" or an HTML table; enumNames says it better.

    return {
      name,
      flag: flagName(name),
      type,
      required,
      description: enumNames
        ? isEnumListing(text)
          ? undefined
          : enumDescription(text, values ?? [])
        : text || undefined,
      format: schema.format as string | undefined,
      enum: values,
      enumNames,
    };
  };

  return { schemas, resolve, toJsonSchema, toWireSchema, collectEnums, toField };
}

export type SchemaReader = ReturnType<typeof schemaReader>;
