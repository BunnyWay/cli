/**
 * Id brands, and the overlay parts built on them: `idAliases`, `dashboard`,
 * `idLookups` and `resourceKeys`. The checks return their problems; the
 * builders (`brandIds`, `attachLookups`, `resourceKeys`) run them and throw
 * on the first. Tested in `ids.test.ts`.
 */
import type { ApiMeta, CommandMeta, IdBrand, IdLookup, ResourceKey } from "@bunny.net/ir";
import type { IdLookupOverlay, ResourceKeyOverlay } from "../overlay/index.ts";
import { fail, modelFieldsOf, type Schema } from "./spec.ts";

const upperFirst = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

/** An id parameter: `id`, `pullZoneId`, `db_id`. Not `uuid`, `date` or `source`. */
function isIdParam(name: string) {
  return name === "id" || /[a-z]Id$/.test(name) || /_id$/.test(name);
}

function singularOf(word: string) {
  return word.replace(/ies$/, "y").replace(/([^s])s$/, "$1");
}

/**
 * Name each id path parameter's brand after the resource it identifies: the
 * literal path segment before it (`/pullzone/{id}`), cased like the spec's
 * model or another parameter that names the same thing (`PullZoneModel`,
 * `pullZoneId`), or the parameter's own name when no segment comes before
 * it (`/{scriptId}`). One brand, one type: an integer id and a string id
 * can't share a name. Then `idAliases` and `dashboard` are checked against
 * the brands found, and each brand gets its dashboard page.
 */
export function brandIds(
  input: ReadonlyArray<CommandMeta>,
  schemas: Readonly<Record<string, Schema>>,
  overlay: {
    readonly idAliases: Readonly<Record<string, string>>;
    readonly dashboard: Readonly<Record<string, string>>;
  },
): { readonly brands: Array<IdBrand>; readonly commands: Array<CommandMeta> } {
  const commands = [...input];
  const known = new Map<string, string>();
  const learn = (pascal: string) => {
    if (!known.has(pascal.toLowerCase())) known.set(pascal.toLowerCase(), pascal);
  };
  for (const name of Object.keys(schemas).sort()) {
    if (/^[A-Z]\w+Model$/.test(name)) learn(name.slice(0, -"Model".length));
  }
  for (const command of commands) {
    for (const param of command.params) {
      if (param.name !== "id" && /[a-z]Id$/.test(param.name)) learn(upperFirst(param.name.slice(0, -2)));
    }
  }
  const pascal = (words: string) =>
    words
      .split(/[-_]/)
      .filter(Boolean)
      .map((word) => upperFirst(word))
      .join("");
  /** `Dns` + `Record` when the spec has a `DnsRecordModel` under `/dnszone/{zoneId}/records/{id}`. */
  const qualified = (parent: string | undefined, word: string) => {
    const parts = parent?.match(/[A-Z][a-z0-9]*/g) ?? [];
    for (let end = parts.length; end > 0; end--) {
      const found = known.get(`${parts.slice(0, end).join("")}${word}`.toLowerCase());
      if (found) return found;
    }
    return undefined;
  };
  const baseOf = (httpPath: string, param: string, parent: string | undefined) => {
    const segments = httpPath.split("/");
    const before = segments[segments.indexOf(`{${param}}`) - 1];
    // `/v1/pricing/{source}/{resourceId}`: what the id names depends on another parameter.
    if (before?.startsWith("{")) return undefined;
    const own = /[a-z]Id$/.test(param) ? upperFirst(param.slice(0, -2)) : undefined;
    if (!before) return own ?? pascal(param.replace(/_?id$/i, ""));
    const one = singularOf(before);
    const word = pascal(one);

    return (
      known.get(one.replace(/-/g, "").toLowerCase()) ??
      known.get(before.toLowerCase()) ??
      qualified(parent, word) ??
      // A parameter that says what it is beats a guess from the segment: `{billingRecordId}`.
      own ??
      word
    );
  };

  const brands = new Map<string, IdBrand>();
  const aliased = new Set<string>();
  const derivedNames = new Set<string>();
  for (const [index, command] of commands.entries()) {
    let parent: string | undefined;
    const inPathOrder = [...command.params].sort(
      (a, b) => command.httpPath.indexOf(`{${a.name}}`) - command.httpPath.indexOf(`{${b.name}}`),
    );
    const bases = new Map<string, string | undefined>();
    for (const param of inPathOrder) {
      if (param.in !== "path" || param.detached || !isIdParam(param.name)) continue;
      const base = baseOf(command.httpPath, param.name, parent);
      bases.set(param.name, base);
      parent = base ?? parent;
    }
    const params = command.params.map((param) => {
      const base = bases.get(param.name);
      if (!base || (param.type !== "integer" && param.type !== "string")) return param;
      const derived = `${base}Id`;
      // One resource, two specs' words for it: the overlay joins them.
      const name = overlay.idAliases[derived] ?? derived;
      derivedNames.add(derived);
      if (name !== derived) aliased.add(derived);
      const type = param.type;
      const existing = brands.get(name);
      if (existing && existing.type !== type) {
        throw new Error(`${command.id}: {${param.name}} would be a ${type} ${name}, but ${name} is a ${existing.type}`);
      }
      brands.set(name, { name, type });

      return { ...param, brand: name };
    });
    commands[index] = { ...command, params };
  }

  fail(checkIdAliases(overlay.idAliases, aliased, derivedNames));
  fail(checkDashboard(overlay.dashboard, new Set(brands.keys())));
  for (const [brand, page] of Object.entries(overlay.dashboard)) {
    brands.set(brand, { ...(brands.get(brand) as IdBrand), dashboard: page });
  }

  return { brands: [...brands.values()].sort((a, b) => a.name.localeCompare(b.name)), commands };
}

/**
 * Each `idAliases` entry joins a brand some id parameter is still derived as (`aliased`: those the
 * alias renamed) to one another id parameter is derived as.
 */
export function checkIdAliases(
  idAliases: Readonly<Record<string, string>>,
  aliased: ReadonlySet<string>,
  derivedNames: ReadonlySet<string>,
): ReadonlyArray<string> {
  const problems: Array<string> = [];
  for (const [from, to] of Object.entries(idAliases)) {
    if (!aliased.has(from)) problems.push(`idAliases names "${from}", which no id parameter is branded as any more`);
    else if (!derivedNames.has(to)) problems.push(`idAliases maps ${from} to "${to}", which no other id parameter is`);
  }
  return problems;
}

/** Each `dashboard` entry names a brand a command takes, and a dashboard path with `{id}` where the id goes. */
export function checkDashboard(
  dashboard: Readonly<Record<string, string>>,
  brands: ReadonlySet<string>,
): ReadonlyArray<string> {
  const problems: Array<string> = [];
  for (const [brand, page] of Object.entries(dashboard)) {
    if (!brands.has(brand)) problems.push(`dashboard names "${brand}", which no command takes as an id`);
    else if (!/^\/[^\s]*\{id\}[^\s]*$/.test(page)) {
      problems.push(`dashboard["${brand}"] is "${page}": a path on the dashboard with {id} where the id goes`);
    }
  }
  return problems;
}

/** `PullZoneId` → `pull zone`. */
function nounOf(brand: string) {
  return (brand.slice(0, -2).match(/[A-Z][a-z0-9]*/g) ?? [brand]).map((word) => word.toLowerCase()).join(" ");
}

/**
 * Where each brand's names are (the overlay's `idLookups`), checked against
 * the commands: `from` is a read with no path parameters whose rows have the
 * name and the id (`Id`, or `value`), and it lists the brand's resource,
 * which a GET at its path plus `/{id}` taking the brand says (`/dnszone`,
 * `/dnszone/{id}`). A string brand may say what its ids look like; a whole
 * number is always an id, so an integer brand can't.
 */
export function checkIdLookups(
  idLookups: Readonly<Record<string, IdLookupOverlay>>,
  brands: ReadonlyArray<IdBrand>,
  commands: ReadonlyArray<CommandMeta>,
  schemas: Readonly<Record<string, Schema>>,
): ReadonlyArray<string> {
  const problems: Array<string> = [];
  for (const [name, overlay] of Object.entries(idLookups)) {
    const one = (): string | undefined => {
      const where = `idLookups.${name}`;
      const brand = brands.find((each) => each.name === name);
      if (!brand) return `${where}: no id parameter is branded ${name}`;
      const from = commands.find((command) => command.id === overlay.from);
      if (!from?.readOnly || !from.response?.model || from.response.shape === "item") {
        return `${where}.from "${overlay.from}" is not a list command`;
      }
      if (from.params.some((param) => param.in === "path" && !param.detached)) {
        return `${where}.from "${overlay.from}" takes path parameters; a lookup lists from the top`;
      }
      const fields = modelFieldsOf(schemas, from.response.model);
      for (const field of [overlay.name, overlay.value ?? "Id"]) {
        if (!fields.includes(field))
          return `${where}: ${overlay.from}'s rows (${from.response.model}) have no "${field}"`;
      }
      const lists = commands.some(
        (command) =>
          command.method === "GET" &&
          command.params.some(
            (param) =>
              param.brand === name && param.in === "path" && command.httpPath === `${from.httpPath}/{${param.name}}`,
          ),
      );
      if (!lists)
        return `${where}.from "${overlay.from}" doesn't list ${name}s: no GET ${from.httpPath}/{id} takes a ${name}`;
      if (brand.type === "integer" && overlay.idPattern) {
        return `${where}: ${name} is a whole number, which is always an id; drop idPattern`;
      }
      // An idPattern that isn't a regular expression throws its own SyntaxError.
      if (overlay.idPattern) new RegExp(overlay.idPattern);
      return undefined;
    };
    const problem = one();
    if (problem) problems.push(problem);
  }
  return problems;
}

/** The brands with their `idLookups`, once `checkIdLookups` passes. */
export function attachLookups(
  brands: ReadonlyArray<IdBrand>,
  idLookups: Readonly<Record<string, IdLookupOverlay>>,
  commands: ReadonlyArray<CommandMeta>,
  schemas: Readonly<Record<string, Schema>>,
): Array<IdBrand> {
  fail(checkIdLookups(idLookups, brands, commands, schemas));
  return brands.map((brand) => {
    const overlay = idLookups[brand.name];
    if (!overlay) return brand;
    const from = commands.find((command) => command.id === overlay.from) as CommandMeta;
    const search = from.params.find((param) => param.in === "query" && param.name === "search");
    // Pages by cursor (`?nextCursor=`, answered with `cursor`) rather than by number.
    const cursor = from.params.find((param) => param.in === "query" && /^(next)?cursor$/i.test(param.name));
    const lookup: IdLookup = {
      from: from.id,
      name: overlay.name,
      value: overlay.value ?? "Id",
      ...(search ? { search: search.name } : {}),
      ...(cursor ? { cursor: cursor.name } : {}),
      ...(overlay.idPattern ? { idPattern: overlay.idPattern } : {}),
      noun: overlay.noun ?? nounOf(brand.name),
    };
    return { ...brand, lookup };
  });
}

/** What `resourceKeys` reads besides itself. */
export interface ResourceKeyContext {
  readonly apis: Readonly<Record<string, ApiMeta>>;
  readonly commands: ReadonlyArray<CommandMeta>;
  readonly schemas: Readonly<Record<string, Schema>>;
  /** `secretFields` and `undeclaredSecretFields`. */
  readonly secretFields: ReadonlyArray<string>;
}

/**
 * Per-resource keys: an API that takes a key per resource (a video library's), and where it's read.
 * Only the generic executor sends one; `from` reads it with the account key, by the one id it takes,
 * as a secret field; every command of the API picks its key by `param`; and both sides take one
 * brand (`idAliases` joins two specs' names).
 */
export function checkResourceKeys(
  resourceKeys: Readonly<Record<string, ResourceKeyOverlay>>,
  context: ResourceKeyContext,
): ReadonlyArray<string> {
  const { apis, commands } = context;
  const problems: Array<string> = [];
  const keyed: Array<{ client: string; overlay: ResourceKeyOverlay; fromParam: string }> = [];
  for (const [client, overlay] of Object.entries(resourceKeys)) {
    const one = (): string | undefined => {
      const where = `resourceKeys.${client}`;
      const api = apis[client];
      if (!api) return `${where}: there's no spec "${client}"`;
      if (api.clientPackage)
        return `${where}: only the generic executor sends per-resource keys, and ${client} has a generated client`;
      const from = commands.find((command) => command.id === overlay.from);
      if (!from?.readOnly || from.client === client) {
        return `${where}.from "${overlay.from}" is not a read command of another API (the key is read with the account key)`;
      }
      const ids = from.params.filter((param) => param.in === "path" && !param.detached);
      if (ids.length !== 1 || !ids[0])
        return `${where}.from "${overlay.from}" needs exactly one path parameter, the resource's id`;
      const model = from.response?.model;
      if (!model || !modelFieldsOf(context.schemas, model).includes(overlay.field)) {
        return `${where}.field "${overlay.field}" isn't in ${overlay.from}'s response${model ? ` (${model})` : ""}`;
      }
      if (!context.secretFields.includes(overlay.field)) {
        return `${where}.field "${overlay.field}" must be in secretFields, so it's never shown or traced`;
      }
      for (const command of commands.filter((each) => each.client === client && !each.anonymous)) {
        if (!command.params.some((param) => param.in === "path" && param.name === overlay.param)) {
          return `${where}: ${command.id} has no "${overlay.param}" to pick a key with. Hide it in the overlay.`;
        }
      }
      keyed.push({ client, overlay, fromParam: ids[0].name });
      return undefined;
    };
    const problem = one();
    if (problem) problems.push(problem);
  }
  // A per-resource key is read by the same id it's sent for: both sides take one brand.
  for (const { client, overlay, fromParam } of keyed) {
    const one = (): string | undefined => {
      const where = `resourceKeys.${client}`;
      const brand = brandOf(commands, overlay.from, fromParam);
      if (!brand) return `${where}.from "${overlay.from}" takes {${fromParam}} without an id brand`;
      for (const command of commands.filter((each) => each.client === client && !each.anonymous)) {
        const own = brandOf(commands, command.id, overlay.param);
        if (own !== brand) {
          return `${where}: ${command.id} takes {${overlay.param}} as ${own ?? "no brand"}, but ${overlay.from} reads keys by ${brand}. Join them in idAliases.`;
        }
      }
      return undefined;
    };
    const problem = one();
    if (problem) problems.push(problem);
  }
  return problems;
}

const brandOf = (commands: ReadonlyArray<CommandMeta>, id: string, name: string) =>
  commands.find((command) => command.id === id)?.params.find((param) => param.name === name)?.brand;

/** The APIs with their per-resource keys, once `checkResourceKeys` passes. */
export function resourceKeys(
  overlay: Readonly<Record<string, ResourceKeyOverlay>>,
  context: ResourceKeyContext,
): Record<string, ApiMeta> {
  fail(checkResourceKeys(overlay, context));
  const apis = { ...context.apis };
  for (const [client, key] of Object.entries(overlay)) {
    const from = context.commands.find((command) => command.id === key.from) as CommandMeta;
    const fromParam = from.params.find((param) => param.in === "path" && !param.detached)?.name as string;
    const brand = brandOf(context.commands, key.from, fromParam) as string;
    apis[client] = { ...(apis[client] as ApiMeta), key: { ...key, fromParam, brand } satisfies ResourceKey };
  }
  return apis;
}
