/**
 * The generator's checks on the specs themselves, and on overlay entries
 * keyed by spec names (operationIds, tags, schema fields). Each takes what
 * it reads and returns its problems, in the order the generator met them;
 * `generate.ts` fails on the first. Tested in `spec.test.ts`.
 */

export type Schema = { [key: string]: unknown };
export interface Operation {
  "x-client"?: string;
  operationId: string;
  summary?: string;
  description?: string;
  tags?: string[];
  parameters?: Array<{ name: string; in: string; required?: boolean; description?: string; schema?: Schema }>;
  requestBody?: { required?: boolean; content: Record<string, { schema: Schema }> };
  responses?: Record<string, { content?: Record<string, { schema: Schema }> }>;
  security?: Array<Record<string, unknown>>;
  servers?: Array<{ url: string }>;
  "x-server"?: string;
}
export interface Spec {
  info: { version: string };
  servers?: Array<{ url: string }>;
  security?: Array<Record<string, unknown>>;
  paths: Record<string, Record<string, Operation & { "x-client"?: string }>>;
  components: {
    schemas: Record<string, Schema>;
    securitySchemes?: Record<string, { type: string; in?: string; name?: string }>;
  };
}

export const HTTP_METHODS = ["get", "post", "put", "delete", "patch"] as const;

/** Fail on the first problem a check found, with its message. */
export function fail(problems: ReadonlyArray<string>): void {
  const [first] = problems;
  if (first !== undefined) throw new Error(first);
}

/** A model's top-level field names. */
export const modelFieldsOf = (schemas: Readonly<Record<string, Schema>>, name: string) =>
  Object.keys((schemas[name]?.properties as Schema) ?? {});

/**
 * An operation without an operationId can't be named, overlaid or called through a client method.
 * The overlay may hide it by method and path (`"POST /apps/{appId}/exec"`); otherwise the spec has to give it one.
 */
export function checkOperationIds(
  client: string,
  paths: Spec["paths"],
  hidden: ReadonlySet<string>,
): ReadonlyArray<string> {
  const problems: Array<string> = [];
  for (const [path, item] of Object.entries(paths)) {
    for (const method of HTTP_METHODS) {
      const operation = item[method];
      if (!operation || operation.operationId) continue;
      const key = `${method.toUpperCase()} ${path}`;
      if (!hidden.has(key)) {
        problems.push(
          `${client}: ${key} has no operationId. Give it one in the spec, or hide it in the product's overlay: hidden: ["${key}"]`,
        );
      }
    }
  }
  return problems;
}

/** Two specs can't define one path once their servers' prefixes are added. */
export function checkPathTaken(
  client: string,
  path: string,
  merged: Readonly<Record<string, unknown>>,
): ReadonlyArray<string> {
  return merged[path] ? [`${client} path ${path} is already defined`] : [];
}

/**
 * Shared schema names (ApiErrorData) keep the first definition. A spec without a client is decoded with
 * the merged schemas, so another spec's model under its name would decode its answers wrongly.
 */
export function checkSchemaClash(
  client: string,
  name: string,
  schema: Schema,
  existing: Schema | undefined,
  hasClient: boolean,
): ReadonlyArray<string> {
  return existing && !hasClient && JSON.stringify(existing) !== JSON.stringify(schema)
    ? [`${client} schema ${name} clashes with another spec's ${name}`]
    : [];
}

/**
 * How the generic executor sends an API's key, from its security schemes: exactly one
 * apiKey in a header or the query, or the API can't be run without a generated client.
 */
export function apiKeyWay(
  client: string,
  part: Pick<Spec, "security" | "paths" | "components">,
): { readonly in: "header" | "query"; readonly name: string } | { readonly problem: string } {
  const schemes = part.components.securitySchemes ?? {};
  const used = [
    ...(part.security ?? []),
    ...Object.values(part.paths).flatMap((item) => HTTP_METHODS.flatMap((method) => item[method]?.security ?? [])),
  ].flatMap((requirement) => Object.keys(requirement));
  const ways = new Set(
    used.flatMap((name) => {
      const scheme = schemes[name];
      return scheme?.type === "apiKey" && (scheme.in === "header" || scheme.in === "query") && scheme.name
        ? [`${scheme.in}:${scheme.name}`]
        : [];
    }),
  );
  const [way, ...others] = [...ways];
  if (!way || others.length > 0) {
    return {
      problem: `${client}: the generic executor sends one API key, but the spec's security says ${[...ways].join(", ") || "nothing"}`,
    };
  }
  const [where, name] = way.split(":") as ["header" | "query", string];
  return { in: where, name };
}

/** `undeclaredNulls` works around a field the API sends as null, declared as never null: it must still be both. */
export function checkUndeclaredNulls(
  schemas: Readonly<Record<string, Schema>>,
  entries: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const problems: Array<string> = [];
  // The generator makes each nullable, so one listed twice is nullable already the second time.
  const seen = new Set<string>();
  for (const entry of entries) {
    const [model, field] = entry.split(".") as [string, string];
    const property = (schemas[model]?.properties as Record<string, Schema> | undefined)?.[field];
    if (!property) problems.push(`undeclaredNulls names "${entry}", which no schema in the spec has`);
    else if (property.nullable === true || seen.has(entry)) {
      problems.push(`undeclaredNulls names "${entry}", which the spec now says is nullable: drop it`);
    }
    seen.add(entry);
  }
  return problems;
}

/** Every view field must exist on its model, following dotted paths into arrays and objects. */
export function checkViews(
  schemas: Readonly<Record<string, Schema>>,
  views: Readonly<Record<string, ReadonlyArray<string>>>,
): ReadonlyArray<string> {
  const problems: Array<string> = [];
  for (const [model, fields] of Object.entries(views)) {
    for (const field of fields) {
      let current = model;
      for (const segment of field.split(".")) {
        const property = (schemas[current]?.properties as Record<string, Schema> | undefined)?.[segment];
        if (!property) {
          problems.push(`views.${model} names "${field}", but ${current} has no "${segment}"`);
          break;
        }
        const target = property.type === "array" ? (property.items as Schema) : property;
        current = typeof target?.$ref === "string" ? target.$ref.replace("#/components/schemas/", "") : current;
      }
    }
  }
  return problems;
}

/** What the merged spec names: its operationIds, its tags, and every property name in any schema. */
export function specNames(spec: Spec) {
  const operationIds = new Set<string>();
  const tags = new Set<string>();
  for (const item of Object.values(spec.paths)) {
    for (const method of HTTP_METHODS) {
      const operation = item[method];
      if (!operation) continue;
      operationIds.add(operation.operationId);
      for (const tag of operation.tags ?? ["Other"]) tags.add(tag);
    }
  }
  const properties = new Set<string>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const each of node) walk(each);
      return;
    }
    if (!node || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    if (record.properties && typeof record.properties === "object") {
      for (const name of Object.keys(record.properties)) properties.add(name);
    }
    for (const value of Object.values(record)) walk(value);
  };
  walk(spec);
  return { operationIds, tags, properties };
}

/**
 * Overlay entries keyed by spec names must still match the spec. A renamed
 * operation would otherwise un-hide a command or drop an override, and a
 * renamed secret field would stop being masked, all without a sound.
 */
export function checkOverlayNames(
  names: ReturnType<typeof specNames>,
  overlay: {
    /** `hidden`; and its entries naming an operation without an operationId by method and path, found in a spec. */
    readonly hidden: ReadonlySet<string>;
    readonly unnamedHidden: ReadonlySet<string>;
    readonly commands: Readonly<Record<string, string>>;
    readonly unnamed: ReadonlyMap<string, string>;
    readonly groups: Readonly<Record<string, unknown>>;
    readonly secretFields: ReadonlyArray<string>;
    readonly withheldFields: ReadonlyArray<string>;
    readonly undeclaredSecretFields: ReadonlyArray<string>;
  },
): ReadonlyArray<string> {
  const { operationIds, tags, properties } = names;
  const problems: Array<string> = [];
  for (const id of overlay.hidden) {
    if (!operationIds.has(id) && !overlay.unnamedHidden.has(id))
      problems.push(`hidden names "${id}", which is not an operation in the spec`);
  }
  for (const id of Object.keys(overlay.commands)) {
    if (!operationIds.has(id)) problems.push(`commands names "${id}", which is not an operation in the spec`);
  }
  for (const [id, file] of overlay.unnamed) {
    if (!operationIds.has(id)) problems.push(`${file}: unnamed lists "${id}", which is not an operation in the spec`);
    else if (overlay.hidden.has(id))
      problems.push(`${file}: unnamed lists "${id}", which is hidden: remove it from unnamed`);
  }
  for (const tag of Object.keys(overlay.groups)) {
    if (!tags.has(tag)) problems.push(`groups names tag "${tag}", which no operation in the spec uses`);
  }
  for (const [list, entries] of [
    ["secretFields", overlay.secretFields],
    ["withheldFields", overlay.withheldFields],
  ] as const) {
    for (const name of entries) {
      if (!properties.has(name)) problems.push(`${list} names "${name}", which no schema in the spec has`);
    }
  }
  for (const name of overlay.undeclaredSecretFields) {
    if (properties.has(name)) {
      problems.push(`undeclaredSecretFields names "${name}", which the spec now declares: move it to secretFields`);
    }
  }
  return problems;
}
