/**
 * Input codecs: what a person typed or an agent sent, decoded into what the
 * generated client takes. One Effect Schema per command, built from the
 * catalogue's field metadata (which the generator took from the spec), so
 * nobody writes one by hand.
 *
 * Decoding is the only place input changes shape:
 *
 * - enum names become their values (`CNAME` → 2), numbers pass through
 * - ids become their brand (`PullZoneId`), checked positive or non-empty; an
 *   id that takes a name arrives as its id already, maybe as digits (`lookup.ts`)
 * - ISO date-times become `Date`
 * - comma lists become arrays
 * - enum names anywhere in the body become values
 *
 * Splitting the decoded input into the client's `{ path, query, body }` is a
 * separate, pure step (`toClientInput`).
 */
import { Effect, Option, Schema, SchemaIssue, SchemaTransformation } from "effect";
import type { CommandMeta, FieldMeta, ParamMeta } from "./catalogue.ts";
import { mapEnums, toValue } from "./enums.ts";
import { idSchemas } from "./generated/ids.ts";
import { CommandInputError, type Invocation } from "./input.ts";
import { lookupBrand } from "./lookup.ts";

const invalid = (input: unknown, message: string) => new SchemaIssue.InvalidValue({ message }, input);

/** An integer enum: its name or its value in, the value out. */
const enumField = (field: FieldMeta) => {
  const meta = { values: field.enum as ReadonlyArray<number>, names: field.enumNames as ReadonlyArray<string> };

  return Schema.Union([Schema.Number, Schema.String]).pipe(
    Schema.decodeTo(
      Schema.Number,
      SchemaTransformation.transformEffect({
        decode: (input) => {
          const value = toValue(meta, input);
          return typeof value === "number"
            ? Effect.succeed(value)
            : Effect.fail(invalid(input, `Expected one of ${meta.names.join(", ")}`));
        },
        encode: (value) => Effect.succeed(value),
      }),
    ),
  );
};

/** An ISO date-time (or a Date already) in, a valid Date out. */
const dateField = Schema.Union([Schema.Date, Schema.String]).pipe(
  Schema.decodeTo(
    Schema.Date,
    SchemaTransformation.transformEffect({
      decode: (input) => {
        const date = input instanceof Date ? input : new Date(input);
        return Number.isNaN(date.getTime())
          ? Effect.fail(invalid(input, "Expected an ISO 8601 date-time"))
          : Effect.succeed(date);
      },
      encode: (date) => Effect.succeed(date),
    }),
  ),
);

/** `a, b` or `["a", "b"]` in, a list out. */
const listField = Schema.Union([Schema.String, Schema.Array(Schema.Unknown)]).pipe(
  Schema.decodeTo(
    Schema.Array(Schema.Unknown),
    SchemaTransformation.transform({
      decode: (input) => (typeof input === "string" ? input.split(",").map((item) => item.trim()) : input),
      encode: (list) => list,
    }),
  ),
);

/** One field's codec, from its metadata. */
export const fieldCodec = (field: FieldMeta): Schema.Top => {
  if (field.enum && field.enumNames) return enumField(field);
  if (field.format === "date-time") return dateField;
  if (field.type === "array") return listField;
  if (field.type === "integer") return Schema.Int;
  if (field.type === "number") return Schema.Finite;
  if (field.type === "boolean") return Schema.Boolean;
  if (field.enum) return Schema.Literals(field.enum as ReadonlyArray<string>);

  return Schema.String;
};

/**
 * The body: any JSON, with enum names mapped to values at any depth. Its
 * top-level scalar fields (the ones that are also flags) are then decoded
 * strictly, so `--type NOPE` fails here instead of at the API.
 */
const bodyCodec = (command: CommandMeta) => {
  // A body that isn't JSON (a file's bytes) is sent as it is.
  if (command.body?.contentType) return Schema.Unknown;
  const fields = command.body?.fields ?? [];

  return Schema.Unknown.pipe(
    Schema.decodeTo(
      Schema.Unknown,
      SchemaTransformation.transformEffect({
        decode: (body) =>
          Effect.gen(function* () {
            const mapped = mapEnums(body, command.body?.enums, toValue);
            if (mapped === null || typeof mapped !== "object" || Array.isArray(mapped)) return mapped;
            const record = { ...(mapped as Record<string, unknown>) };
            for (const field of fields) {
              if (record[field.name] === undefined || record[field.name] === null) continue;
              const codec = fieldCodec(field) as Schema.Codec<unknown, unknown, never, never>;
              record[field.name] = yield* Schema.decodeUnknownEffect(codec)(record[field.name]).pipe(
                Effect.mapError((error) => new SchemaIssue.Pointer([field.name], error.issue)),
              );
            }
            return record as unknown;
          }),
        encode: (body) => Effect.succeed(body),
      }),
    ),
  );
};

/** A path parameter the spec lists but the URL doesn't use: null unless given. */
const detached = (codec: Schema.Top) =>
  Schema.optionalKey(Schema.NullOr(codec as Schema.Codec<unknown, unknown, never, never>)).pipe(
    Schema.decodeTo(
      Schema.NullOr(Schema.toType(codec as Schema.Codec<unknown, unknown, never, never>)),
      SchemaTransformation.transformOptional({
        decode: (value) => Option.some(Option.getOrElse(value, () => null)),
        encode: (value) => value,
      }),
    ),
  );

/**
 * A whole-number id that may arrive as its digits: the CLI takes an id or a
 * name as text, and a name has been swapped for its id by now (`lookup.ts`).
 * Text that isn't digits is a name that wasn't looked up.
 */
const digitsId = (schema: Schema.Top, noun: string) =>
  Schema.Union([Schema.Number, Schema.String]).pipe(
    Schema.decodeTo(
      schema as Schema.Codec<unknown, number, never, never>,
      SchemaTransformation.transformEffect({
        decode: (input) =>
          typeof input === "number"
            ? Effect.succeed(input)
            : /^\d+$/.test(input.trim())
              ? Effect.succeed(Number(input.trim()))
              : Effect.fail(invalid(input, `Expected the ${noun}'s id, or a name to look up`)),
        encode: (value) => Effect.succeed(value),
      }),
    ),
  );

/** A parameter's codec: its id brand when it names something (`PullZoneId`), else its field codec. */
const paramCodec = (param: ParamMeta): Schema.Top => {
  const brand = param.brand ? idSchemas[param.brand] : undefined;
  if (!brand) return fieldCodec(param);
  const named = lookupBrand(param.brand);
  return named?.type === "integer" ? digitsId(brand, named.lookup.noun) : brand;
};

/** The command's input codec: `{ params, body }` as sent, typed values out. */
export const inputCodec = (command: CommandMeta) => {
  const params: Record<string, Schema.Top> = {};
  for (const param of command.params) {
    const codec = paramCodec(param) as Schema.Codec<unknown, unknown, never, never>;
    params[param.name] = param.detached
      ? detached(codec)
      : param.required
        ? codec
        : Schema.optionalKey(Schema.NullOr(codec));
  }
  const body = bodyCodec(command);

  return Schema.Struct({
    params: Schema.Struct(params as Record<string, Schema.Codec<unknown, unknown, never, never>>),
    body: command.body?.required ? body : Schema.optionalKey(body),
  });
};

/** What the input codec decodes to. */
export interface DecodedInput {
  readonly params: Readonly<Record<string, unknown>>;
  readonly body?: unknown;
}

/** The generated client's input. */
export interface ClientInput {
  readonly path?: Readonly<Record<string, unknown>>;
  readonly query?: Readonly<Record<string, unknown>>;
  readonly body?: unknown;
}

const formatter = SchemaIssue.makeFormatterStandardSchemaV1();

/** A one-line message for a decoding issue: `zoneId: Missing key; Type: Expected one of A, AAAA, …`. */
const describeIssue = (issue: SchemaIssue.Issue) =>
  formatter(issue)
    .issues.map(({ path, message }) => {
      const where = (path ?? [])
        .map((segment) => String(typeof segment === "object" ? segment.key : segment))
        .filter((segment) => segment !== "params");
      const what = message === "Missing key" ? "is required" : message;

      return where.length > 0 ? `${where.join(".")}: ${what}` : what;
    })
    .join("; ");

/** Drop absent values before decoding, so `undefined` and a missing key mean the same thing. */
const present = (record: Readonly<Record<string, unknown>>) =>
  Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));

/** Decode an invocation with the command's codec. */
/** A page-shaped list starts at page 1 when none is given, though a spec may require it (`db list`). */
const withFirstPage = (command: CommandMeta, params: Record<string, unknown>) =>
  command.response?.shape === "page" &&
  params.page === undefined &&
  command.params.some((param) => param.name === "page" && param.in === "query" && param.required)
    ? { ...params, page: 1 }
    : params;

export const decodeInput = (command: CommandMeta, invocation: Invocation) =>
  Schema.decodeUnknownEffect(inputCodec(command))({
    params: withFirstPage(command, present(invocation.params)),
    ...(invocation.body === undefined ? {} : { body: invocation.body }),
  }).pipe(
    Effect.map((decoded) => decoded as DecodedInput),
    Effect.mapError((error) => new CommandInputError({ message: describeIssue(error.issue) })),
  );

/** Split decoded input into the client's path, query and body. Pure. */
export const toClientInput = (command: CommandMeta, decoded: DecodedInput): ClientInput => {
  const path: Record<string, unknown> = {};
  const query: Record<string, unknown> = {};
  for (const param of command.params) {
    const value = decoded.params[param.name];
    if (value === undefined || (value === null && !param.detached)) continue;
    (param.in === "path" ? path : query)[param.name] = value;
  }

  return {
    ...(Object.keys(path).length > 0 ? { path } : {}),
    ...(Object.keys(query).length > 0 ? { query } : {}),
    ...(decoded.body !== undefined ? { body: decoded.body } : {}),
  };
};
