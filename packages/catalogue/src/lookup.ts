/**
 * Names for ids. An id brand people refer to by name (a DNS zone by its
 * domain, a pull zone by its name) says in the IR where names are found
 * (`IdBrand.lookup`): a list command and the field holding the name. Every
 * parameter taking the brand then accepts a name as well as an id, the
 * generated commands' path parameters and business objects' ids alike, in
 * the CLI and MCP. Nothing here knows about any one resource.
 *
 * - A value that already is an id passes through: a whole number for an
 *   integer brand (`"123"` becomes `123`), one matching `idPattern` for a
 *   string brand (`db_01…`).
 * - Anything else is a name: the list is read through the `Api` port
 *   (narrowed by its search parameter when it has one, page by page or
 *   cursor by cursor when it pages), and the row whose name is exactly it
 *   gives the id. A string id without a shape of its own (an app's) is
 *   checked against the list too: a row whose id it is wins. Failing that,
 *   a case-insensitive match, only if there's one. Several matches, or none,
 *   is an input error saying which, with a hint.
 * - Answers are kept in a `NameCache` for the run, so a name is looked up once.
 *
 * Lookups are reads, so they run in a dry run too.
 */
import type { IdBrand, IdLookup } from "@bunny.net/ir";
import { Effect } from "effect";
import { Api, type ApiError } from "./api.ts";
import { Catalogue, type CommandMeta, findCommand } from "./catalogue.ts";
import { CommandInputError, type Invocation } from "./input.ts";

export type { IdLookup } from "@bunny.net/ir";

/** At most this many pages are read for one name; a search parameter usually makes it one. */
const MAX_PAGES = 20;
const PAGE_SIZE = 100;

const brands = new Map((Catalogue.ids ?? []).map((brand) => [brand.name, brand]));

/** The brand, when people can refer to one by name. */
export const lookupBrand = (brand: string | undefined): (IdBrand & { readonly lookup: IdLookup }) | undefined => {
  const found = brand ? brands.get(brand) : undefined;
  return found?.lookup ? (found as IdBrand & { readonly lookup: IdLookup }) : undefined;
};

/** The command a lookup lists, for messages: `bunny dns zones list`. */
const listCommand = (lookup: IdLookup) => `bunny ${findCommand(lookup.from)?.path.join(" ") ?? lookup.from}`;

/** How a parameter taking the brand is described: `The DNS zone's id, or its Domain`. */
export const describeLookup = (brand: string | undefined): string | undefined => {
  const found = lookupBrand(brand);
  return found ? `The ${found.lookup.noun}'s id, or its ${found.lookup.name}` : undefined;
};

/**
 * The id a value already is, or none when it's a name: a whole number (or
 * its digits) for an integer brand, a match of `idPattern` for a string one.
 */
export const asId = (brand: IdBrand & { readonly lookup: IdLookup }, value: unknown): number | string | undefined => {
  if (brand.type === "integer") {
    if (typeof value === "number") return value;
    if (typeof value === "string" && /^\d+$/.test(value.trim())) return Number(value.trim());
    return undefined;
  }
  if (typeof value !== "string") return undefined;
  return brand.lookup.idPattern && new RegExp(brand.lookup.idPattern).test(value) ? value : undefined;
};

/** The value as an id when it is one (`"123"` → `123`), else as it is. Needs no API. */
export const idOf = (brand: string | undefined, value: unknown): unknown => {
  const found = lookupBrand(brand);
  return found ? (asId(found, value) ?? value) : value;
};

/** Whether a value is a name to look up for the brand, rather than an id or nothing at all. */
export const isName = (brand: string | undefined, value: unknown) => {
  const found = lookupBrand(brand);
  return found !== undefined && typeof value === "string" && value.trim() !== "" && asId(found, value) === undefined;
};

type Row = Readonly<Record<string, unknown>>;

/**
 * Pick the row a name means: exactly its name, else its name ignoring case
 * if only one row has it. Pure, so the rules are tested without an API.
 */
export const matchName = (lookup: IdLookup, rows: ReadonlyArray<Row>, name: string): number | string => {
  // A string id with no shape of its own (an app's) is told from a name by the list: an id it has wins.
  if (!lookup.idPattern) {
    const byId = rows.find((row) => String(row[lookup.value]) === name)?.[lookup.value];
    if (typeof byId === "number" || typeof byId === "string") return byId;
  }
  const named = (row: Row) => (typeof row[lookup.name] === "string" ? (row[lookup.name] as string) : undefined);
  const exact = rows.filter((row) => named(row) === name);
  const matches = exact.length > 0 ? exact : rows.filter((row) => named(row)?.toLowerCase() === name.toLowerCase());
  const only = matches.length === 1 ? matches[0] : undefined;
  const id = only?.[lookup.value];
  if (typeof id === "number" || typeof id === "string") return id;
  if (matches.length > 1) {
    const which = matches.map((row) => `${named(row)} (${String(row[lookup.value])})`).join(", ");
    throw new CommandInputError({
      message: `"${name}" matches ${matches.length} ${lookup.noun}s: ${which}`,
      hint: `Pass the ${lookup.noun}'s id instead.`,
    });
  }
  throw new CommandInputError({
    message: `No ${lookup.noun} named "${name}"`,
    hint: `Run \`${listCommand(lookup)}\` to see them, or pass the ${lookup.noun}'s id.`,
  });
};

/** The rows of a list's answer: an array, or a page's items. */
const rowsOf = (command: CommandMeta, answer: unknown): ReadonlyArray<Row> => {
  if (Array.isArray(answer)) return answer as ReadonlyArray<Row>;
  const items = (answer as Row | undefined)?.[command.response?.paging?.items ?? "Items"];
  return Array.isArray(items) ? (items as ReadonlyArray<Row>) : [];
};

/** Every row a list has (for a name: narrowed by its search parameter if it has one), every page if it pages. */
const listRows = (lookup: IdLookup, name?: string) =>
  Effect.gen(function* () {
    const command = findCommand(lookup.from);
    if (!command) return yield* new CommandInputError({ message: `No command "${lookup.from}". Run the generator.` });
    const api = yield* Api;
    const search = lookup.search && name !== undefined ? { [lookup.search]: name } : {};
    if (lookup.cursor) {
      // Paged by cursor: each answer says where the next page starts (`cursor`), until it doesn't.
      const limit = command.params.some((param) => param.name === "limit") ? { limit: PAGE_SIZE } : {};
      const rows: Array<Row> = [];
      let cursor: string | undefined;
      for (let page = 1; page <= MAX_PAGES; page++) {
        const answer = yield* api.run(command.id, {
          params: { ...search, ...limit, ...(cursor ? { [lookup.cursor]: cursor } : {}) },
        });
        const items = rowsOf(command, answer);
        rows.push(...items);
        const record = (answer ?? {}) as Row;
        const next = record.cursor ?? record.nextCursor;
        if (typeof next !== "string" || next === "" || next === cursor || items.length === 0) return rows;
        cursor = next;
      }
      return rows;
    }
    const size = command.response?.paging?.size ?? "perPage";
    const pages =
      command.response?.shape === "page" &&
      command.params.some((param) => param.name === "page") &&
      command.params.some((param) => param.name === size);
    if (!pages) return rowsOf(command, yield* api.run(command.id, { params: search }));
    const rows: Array<Row> = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const answer = yield* api.run(command.id, { params: { ...search, page, [size]: PAGE_SIZE } });
      const items = rowsOf(command, answer);
      rows.push(...items);
      const record = (answer ?? {}) as Row;
      const total = record[command.response?.paging?.total ?? "TotalItems"];
      const more =
        typeof record.HasMoreItems === "boolean"
          ? record.HasMoreItems
          : typeof total === "number"
            ? rows.length < total
            : items.length === PAGE_SIZE;
      if (!more || items.length === 0) return rows;
    }
    return rows;
  });

/** Every one of a brand to pick from, `Name (Id)`, for a terminal's picker. None when it has no lookup. */
export const lookupChoices = (brand: string | undefined) =>
  Effect.gen(function* () {
    const found = lookupBrand(brand);
    if (!found) return [];
    const { name, value } = found.lookup;
    return (yield* listRows(found.lookup)).flatMap((row) => {
      const id = row[value];
      return typeof id === "number" || typeof id === "string"
        ? [{ title: `${String(row[name] ?? id)} (${String(id)})`, value: id }]
        : [];
    });
  });

/** Ids found by name this run, by brand and name. */
export type NameCache = Map<string, number | string>;

export const makeNameCache = (): NameCache => new Map();

/**
 * The id a value stands for, for a parameter taking `brand`: the value
 * itself when it's an id (or the brand has no lookup), else the id of the
 * one with that name.
 */
export const resolveName = (
  brand: string | undefined,
  value: unknown,
  cache: NameCache = makeNameCache(),
): Effect.Effect<unknown, ApiError, Api> =>
  Effect.gen(function* () {
    const found = lookupBrand(brand);
    if (!found) return value;
    const id = asId(found, value);
    if (id !== undefined) return id;
    if (typeof value !== "string" || value.trim() === "") return value;
    const name = value.trim();
    const key = `${found.name}\u0000${name}`;
    const known = cache.get(key);
    if (known !== undefined) return known;
    // Searching by name could leave out the row whose id it is, when ids have no shape to tell them apart.
    const unshaped = found.type === "string" && !found.lookup.idPattern;
    const rows = yield* listRows(found.lookup, unshaped ? undefined : name);
    const matched = yield* Effect.try({
      try: () => matchName(found.lookup, rows, name),
      catch: (error) => error as CommandInputError,
    });
    cache.set(key, matched);
    return matched;
  });

/** Whether any id parameter of an invocation is a name, so resolving it needs the API. */
export const hasNames = (command: CommandMeta, invocation: Invocation) =>
  command.params.some((param) => isName(param.brand, invocation.params[param.name]));

/** The invocation with every name in an id parameter replaced by its id. Ids and other parameters are untouched. */
export const resolveNames = (command: CommandMeta, invocation: Invocation, cache: NameCache = makeNameCache()) =>
  Effect.gen(function* () {
    const params: Record<string, unknown> = { ...invocation.params };
    for (const param of command.params) {
      if (param.brand && params[param.name] !== undefined) {
        params[param.name] = yield* resolveName(param.brand, params[param.name], cache);
      }
    }
    return { ...invocation, params } as Invocation;
  });
