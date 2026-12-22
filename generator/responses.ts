/**
 * What a command answers with: the model behind its 2xx JSON response, and
 * whether it comes as one item, a list or a page (and how that page is read).
 */
import type { ResponseMeta } from "@bunny.net/ir";
import type { Operation, Schema } from "./checks/spec.ts";
import { refName, type SchemaReader } from "./schemas.ts";
import { hasClient } from "./specs.ts";

/**
 * Name the model behind a 2xx JSON response, and whether it comes as one item, an array or a page.
 * `patched` names the models the overlay's `undeclaredNulls` changed.
 */
export function toResponse(
  operation: Operation,
  reader: SchemaReader,
  patched: ReadonlySet<string>,
): ResponseMeta | undefined {
  const success = Object.entries(operation.responses ?? {}).find(([status]) => status.startsWith("2"));
  const schema = success?.[1].content?.["application/json"]?.schema;
  if (!schema) {
    return undefined;
  }
  const shaped = shapeOf(operation, schema, reader);

  // Without a generated client, the answer is decoded with the spec's schema at run time. So is one
  // that reaches a model the overlay fixed (`undeclaredNulls`): the client's own Schema rejects it.
  return hasClient(operation["x-client"] ?? "core") && !reachesPatched(schema, reader.schemas, patched)
    ? shaped
    : { ...shaped, schema: reader.toWireSchema(schema) };
}

/** Whether a schema reaches, through `$ref`s, one of the `patched` models. */
export function reachesPatched(
  schema: unknown,
  schemas: Readonly<Record<string, Schema>>,
  patched: ReadonlySet<string>,
  seen: Set<string> = new Set(),
): boolean {
  if (Array.isArray(schema)) return schema.some((item) => reachesPatched(item, schemas, patched, seen));
  if (!schema || typeof schema !== "object") return false;
  const ref = (schema as Schema).$ref;
  if (typeof ref === "string") {
    const name = refName(ref);
    if (patched.has(name)) return true;
    if (seen.has(name)) return false;
    seen.add(name);
    return reachesPatched(schemas[name], schemas, patched, seen);
  }
  return Object.values(schema).some((value) => reachesPatched(value, schemas, patched, seen));
}

/** A page's fields: `Items`/`TotalItems` with `perPage` in most specs, `items`/`totalItems` with `itemsPerPage` in Stream's. */
const PAGE_ITEMS = ["Items", "items"];
const PAGE_TOTALS = ["TotalItems", "totalItems"];
const PAGE_SIZES = ["perPage", "itemsPerPage"];

/** A 2xx response's shape, and for a page that isn't the usual `Items`/`TotalItems`/`perPage`, how it's paged. */
export function shapeOf(
  operation: Operation,
  schema: Schema,
  reader: Pick<SchemaReader, "schemas" | "resolve">,
): ResponseMeta {
  const refOf = (value: unknown) =>
    value && typeof value === "object" && typeof (value as Schema).$ref === "string"
      ? refName((value as Schema).$ref as string)
      : undefined;

  if (schema.type === "array") {
    return { shape: "list", model: refOf(schema.items) };
  }
  const name = refOf(schema);
  const properties = name ? (reader.schemas[name]?.properties as Record<string, Schema> | undefined) : undefined;
  const itemsField = PAGE_ITEMS.find((field) => properties?.[field]?.type === "array");
  const items = itemsField ? properties?.[itemsField] : undefined;
  if (itemsField && items) {
    const query = (name: string) => operation.parameters?.some((param) => param.in === "query" && param.name === name);
    // Paged by cursor (Magic Containers): `nextCursor` in, `cursor` out, the total under `meta`.
    const cursor = ["nextCursor", "cursor"].find(query);
    const next = cursor ? ["cursor", "nextCursor"].find((field) => properties?.[field]) : undefined;
    if (cursor && next) {
      const meta = properties?.meta ? reader.resolve(properties.meta) : undefined;
      const metaTotal = PAGE_TOTALS.find((field) => (meta?.properties as Record<string, Schema> | undefined)?.[field]);
      return {
        shape: "page",
        model: refOf(items.items),
        paging: {
          items: itemsField,
          total: metaTotal ? `meta.${metaTotal}` : (PAGE_TOTALS.find((field) => properties?.[field]) ?? "TotalItems"),
          size: query("limit") ? "limit" : "perPage",
          cursor,
          next,
        },
      };
    }
    const total = PAGE_TOTALS.find((field) => properties?.[field]) ?? "TotalItems";
    const size = PAGE_SIZES.find(query) ?? "perPage";
    const usual = itemsField === "Items" && total === "TotalItems" && size === "perPage";

    return {
      shape: "page",
      model: refOf(items.items),
      ...(usual ? {} : { paging: { items: itemsField, total, size } }),
    };
  }

  return { shape: "item", model: name };
}
