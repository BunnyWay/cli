/**
 * The IR's first layer, `operations`: every API operation as a command, from
 * the specs plus the overlay's naming. Fields, enums, response models, views.
 */
import { Schema } from "effect";
import { Json, opt, Strings } from "./shared.ts";

export const ScalarType = Schema.Literals(["string", "integer", "number", "boolean"]);
export type ScalarType = typeof ScalarType.Type;

/** An integer enum: wire values and their names, in the same order. */
export const EnumMeta = Schema.Struct({ values: Schema.Array(Schema.Number), names: Strings });
export type EnumMeta = typeof EnumMeta.Type;

/** Integer enums by dotted path inside a model or body: `Type`, `Hostnames.CertificateKeyType`. */
export const EnumPaths = Schema.Record(Schema.String, EnumMeta);
export type EnumPaths = typeof EnumPaths.Type;

/** A JSON Schema, fully dereferenced. */
export const JsonSchema = Json;
export type JsonSchema = typeof JsonSchema.Type;

const fieldFields = {
  /** Wire name, as the API and the client input expect it (`perPage`, `Domain`). */
  name: Schema.String,
  /** CLI flag name (`per-page`, `domain`). */
  flag: Schema.String,
  type: Schema.Literals(["string", "integer", "number", "boolean", "array"]),
  required: Schema.Boolean,
  description: opt(Schema.String),
  format: opt(Schema.String),
  /** Allowed values. Integer enums keep their names in `enumNames`. */
  enum: opt(Schema.Array(Schema.Union([Schema.String, Schema.Number]))),
  enumNames: opt(Strings),
  /**
   * A boolean's flag that sends false, when it isn't `no-<flag>`: a field
   * named for the negative (`DisableCookies`) is turned off by its opposite
   * (`enable-cookies`) rather than a stacked `--no-disable-cookies`.
   */
  negation: opt(Schema.String),
};

export const FieldMeta = Schema.Struct(fieldFields);
export type FieldMeta = typeof FieldMeta.Type;

export const ParamMeta = Schema.Struct({
  ...fieldFields,
  in: Schema.Literals(["path", "query"]),
  /** In the spec as a path parameter but not in the URL template: sent as null unless given. */
  detached: opt(Schema.Boolean),
  /** The id brand this parameter takes, one of `Operations.ids`: `PullZoneId`. */
  brand: opt(Schema.String),
});
export type ParamMeta = typeof ParamMeta.Type;

export const BodyMeta = Schema.Struct({
  required: Schema.Boolean,
  schema: JsonSchema,
  /** Top-level scalar body properties, exposed as CLI flags. */
  fields: Schema.Array(FieldMeta),
  /**
   * The body fields shown up front, besides the required ones: the only body
   * flags on the CLI, and what an agent's slim schema keeps. Absent: every
   * field in `fields` is a flag. A body with more than `MAX_BODY_FIELDS`
   * properties always has it (the generator fails without), so no command
   * ships 140 flags; the rest go through `--body` or a settings group.
   */
  common: opt(Strings),
  /** Enums anywhere in the body, so names can be sent at any depth. */
  enums: opt(EnumPaths),
  /** Set when the body isn't JSON: `application/octet-stream` takes a file's bytes. */
  contentType: opt(Schema.String),
});
export type BodyMeta = typeof BodyMeta.Type;

export const ResponseMeta = Schema.Struct({
  /** `item`: one object. `list`: a JSON array. `page`: `{ Items, CurrentPage, TotalItems, HasMoreItems }`. */
  shape: Schema.Literals(["item", "list", "page"]),
  model: opt(Schema.String),
  /**
   * A page's field names, when they aren't `Items`, `TotalItems` and the
   * `perPage` parameter (Stream says `items`, `totalItems`, `itemsPerPage`).
   * `total` may be a dotted path (`meta.totalItems`). A list paged by cursor
   * names the query parameter that takes one (`cursor`: `nextCursor`) and the
   * answer's field that gives the next (`next`: `cursor`), and has no `page`.
   */
  paging: opt(
    Schema.Struct({
      items: Schema.String,
      total: Schema.String,
      size: Schema.String,
      cursor: opt(Schema.String),
      next: opt(Schema.String),
    }),
  ),
  /**
   * The success body as a JSON Schema, for APIs without a generated client:
   * the generic executor decodes the answer with it, so drift is still drift.
   */
  schema: opt(JsonSchema),
});
export type ResponseMeta = typeof ResponseMeta.Type;

/**
 * Choices read from a listing: run `from`, take `value` from each row, and
 * show `title`, a field name or a `{Field}` template.
 */
export const ChoicesFrom = Schema.Struct({ from: Schema.String, value: Schema.String, title: Schema.String });
export type ChoicesFrom = typeof ChoicesFrom.Type;

/** A question asked when a flag is missing and the terminal can prompt. */
export const PromptMeta = Schema.Struct({
  /** Wire name of the param or body field. */
  name: Schema.String,
  message: opt(Schema.String),
  choices: opt(ChoicesFrom),
});
export type PromptMeta = typeof PromptMeta.Type;

export const PromptsMeta = Schema.Struct({ intro: opt(Schema.String), ask: Schema.Array(PromptMeta) });
export type PromptsMeta = typeof PromptsMeta.Type;

export const CommandMeta = Schema.Struct({
  /** Dotted id, also the operations map key: `dns.zones.list`. */
  id: Schema.String,
  /** Command path below the binary: `["dns", "zones", "list"]`. */
  path: Strings,
  /** MCP tool name: `bunny_dns_zones_list`. */
  tool: Schema.String,
  operationId: Schema.String,
  /** Which generated client runs it: core, compute or database. */
  client: Schema.String,
  method: Schema.String,
  httpPath: Schema.String,
  summary: Schema.String,
  description: opt(Schema.String),
  group: Schema.String,
  readOnly: Schema.Boolean,
  destructive: Schema.Boolean,
  /**
   * A POST or PATCH that's safe to send twice (`pullzones.update`), so a
   * client may retry it after a dropped connection or a 503. Reads and
   * GET, PUT and DELETE are by their method, and never carry it.
   */
  idempotent: opt(Schema.Boolean),
  params: Schema.Array(ParamMeta),
  body: opt(BodyMeta),
  response: opt(ResponseMeta),
  /** Default response fields from the overlay's views. */
  view: opt(Strings),
  /** Questions from the overlay, in the order they are asked. */
  prompts: opt(PromptsMeta),
  /** The API sends a body on success the spec doesn't declare (`POST /pullzone`): read it anyway. */
  undeclaredBody: opt(Schema.Boolean),
  /** Its whole request body is withheld from traces and dry-run plans (a map of secrets no field name marks). */
  withheldBody: opt(Schema.Boolean),
  /** The operation takes no credential (Stream's play data, oEmbed). Only set for APIs without a generated client. */
  anonymous: opt(Schema.Boolean),
  /** The operation's own server, when the spec gives it one (Edge Script logs live on another host). */
  server: opt(Schema.String),
});
export type CommandMeta = typeof CommandMeta.Type;

/**
 * A key that belongs to one resource rather than the account: a video
 * library's API key. It's read with the account key from `from` (a read
 * command taking the resource's id), field `field`, and sent instead of the
 * account key on every operation that has the path parameter `param`.
 */
export const ResourceKey = Schema.Struct({
  /** Path parameter naming the resource, on every operation that needs the key: `libraryId`. */
  param: Schema.String,
  /** Read command that answers with the key: `stream.libraries.get`. */
  from: Schema.String,
  /** Its path parameter taking the resource's id: `id`. */
  fromParam: Schema.String,
  /** The id brand `param` and `from`'s id share (`VideoLibraryId`), so the key read is the resource's. */
  brand: Schema.String,
  /** Response field holding the key: `ApiKey`. */
  field: Schema.String,
  /** What the key is, for messages: "the video library's API key". */
  description: Schema.String,
});
export type ResourceKey = typeof ResourceKey.Type;

/** One API (one spec): where it lives, how it authenticates, and whether a generated client runs it. */
export const ApiMeta = Schema.Struct({
  /** The spec's server URL: `https://video.bunnycdn.com`. Command `httpPath`s already carry its path. */
  baseUrl: Schema.String,
  /** The generated Effect client package, or none: the catalogue's generic executor runs its commands. */
  clientPackage: opt(Schema.String),
  /** How the key is sent, from the spec's security scheme. Only for APIs without a generated client. */
  auth: opt(Schema.Struct({ in: Schema.Literals(["header", "query"]), name: Schema.String })),
  /** Set when the API takes a per-resource key instead of the account key. */
  key: opt(ResourceKey),
});
export type ApiMeta = typeof ApiMeta.Type;

export const GroupMeta = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  /** The product's documentation: `https://bunny.net/docs/scripting`. */
  docs: opt(Schema.String),
  /** The dashboard's page listing them, as a path: `/scripts`. */
  dashboard: opt(Schema.String),
});
export type GroupMeta = typeof GroupMeta.Type;

/**
 * How a name becomes an id: list `from`, find the row whose `name` field is
 * the name given, and take its `value` field. A value that already is an id
 * (a whole number for an integer brand, `idPattern` for a string one that
 * has one) is sent as it is. The generator checks `from` lists this brand's resource.
 */
export const IdLookup = Schema.Struct({
  /** The list command: `dns.zones.list`. Takes no path parameters. */
  from: Schema.String,
  /** The field holding the name: `Domain`, `Name`. */
  name: Schema.String,
  /** The field holding the id: `Id`. */
  value: Schema.String,
  /** The list's query parameter that narrows it by name, when the spec has one: `search`. */
  search: opt(Schema.String),
  /**
   * For a string brand: what an id looks like (`^db_`), so anything else is a
   * name. Without one, every value is checked against the list, and a row
   * whose id it is wins over one whose name it is.
   */
  idPattern: opt(Schema.String),
  /** The list's query parameter taking the cursor of the next page, when it pages by cursor: `nextCursor`. */
  cursor: opt(Schema.String),
  /** What one is called in messages: `DNS zone`, `pull zone`. */
  noun: Schema.String,
});
export type IdLookup = typeof IdLookup.Type;

/**
 * An id of its own type, named for what it identifies. Every path parameter
 * that names the same thing takes the same brand, so a front end can stop a
 * storage zone's id from being passed where a pull zone's belongs.
 */
export const IdBrand = Schema.Struct({
  /** `PullZoneId`. */
  name: Schema.String,
  /** `integer`: a positive whole number. `string`: a non-empty string. */
  type: Schema.Literals(["integer", "string"]),
  /** The dashboard's page for one, as a path with `{id}` where the id goes: `/scripts/{id}`. */
  dashboard: opt(Schema.String),
  /** Set when people refer to one by name: every parameter taking this brand accepts a name too. */
  lookup: opt(IdLookup),
});
export type IdBrand = typeof IdBrand.Type;

export const Operations = Schema.Struct({
  groups: Schema.Array(GroupMeta),
  /** Descriptions for intermediate command paths (`stream libraries security`). */
  sections: Schema.Record(Schema.String, Schema.String),
  commands: Schema.Array(CommandMeta),
  /** Top-level field names of each response model, for `describe`. */
  models: Schema.Record(Schema.String, Strings),
  /** Enums in each response model, mapped to names on the way out. */
  enums: Schema.Record(Schema.String, EnumPaths),
  /** Hand-picked commands the MCP server loads up front. */
  agentTools: Schema.Array(Schema.Struct({ id: Schema.String, description: Schema.String })),
  /** Fields agents only see when they ask for them by name. */
  secretFields: Strings,
  /** Also kept out of `--verbose` traces (script code). */
  withheldFields: Strings,
  /** Each command's `client`: its base URL, auth, client package and any per-resource key. */
  apis: opt(Schema.Record(Schema.String, ApiMeta)),
  /** Id brands the commands' path parameters take (`ParamMeta.brand`). */
  ids: opt(Schema.Array(IdBrand)),
});
export type Operations = typeof Operations.Type;
