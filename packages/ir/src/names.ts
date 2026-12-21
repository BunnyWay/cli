/**
 * MCP tool names and which body fields a command shows, shared by the
 * generator (which checks them) and the interfaces (which serve them), so a
 * command and a business-object action are named and shown one way.
 */
import type { BodyMeta, FieldMeta } from "./operations.ts";

/** Many MCP clients refuse a tool whose name is longer. The generator fails on one. */
export const MAX_TOOL_NAME = 64;

/** The tool for a command path: `["dns", "records", "add"]` → `bunny_dns_records_add`. */
export const toolName = (path: ReadonlyArray<string>) => `bunny_${path.join("_").replace(/-/g, "_")}`;

/**
 * A request body with more top-level properties than this lists the ones
 * shown up front in its overlay (`bodyFields`): they're its only body flags
 * and what an agent's slim schema keeps. The generator fails on one that
 * doesn't, so a command can't ship a flag per field of a 150-field body.
 */
export const MAX_BODY_FIELDS = 20;

/**
 * The body fields a command shows up front: the required ones and the
 * overlay's `bodyFields` (`BodyMeta.common`), or every one when it names
 * none. The CLI makes these flags; MCP keeps them in a slim schema.
 */
export const shownBodyFields = (body: BodyMeta | undefined): ReadonlyArray<FieldMeta> => {
  if (!body) return [];
  const common = body.common;
  if (!common) return body.fields;
  const required = new Set((body.schema.required ?? []) as ReadonlyArray<string>);
  const shown = new Set(common);

  return body.fields.filter((field) => field.required || required.has(field.name) || shown.has(field.name));
};
