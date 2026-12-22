import type { ColumnDefinition } from "@bunny.net/database-openapi";

/** A request that can't be read safely; the handler answers it with 400. */
export class BadRequestError extends Error {
  override name = "BadRequestError";
}

export type FilterOperator =
  | "eq"
  | "neq"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "like"
  | "ilike"
  | "is"
  | "in";

export type SortDirection = "asc" | "desc";

export interface FilterCondition {
  column: string;
  operator: FilterOperator;
  value: string | number | boolean | null | (string | number)[];
  /** Written `not.<operator>.<value>`. */
  negated?: boolean;
}

export interface OrderClause {
  column: string;
  direction: SortDirection;
  nullsFirst: boolean;
}

export interface ParsedQuery {
  select: string[];
  filters: FilterCondition[];
  /** `match=any`: a row needs to meet one filter, not all of them. */
  matchAny?: boolean;
  order: OrderClause[];
  limit?: number;
  offset?: number;
}

const FILTER_OPERATORS: Record<string, FilterOperator> = {
  eq: "eq",
  neq: "neq",
  gt: "gt",
  gte: "gte",
  lt: "lt",
  lte: "lte",
  like: "like",
  ilike: "ilike",
  is: "is",
  in: "in",
};

const RESERVED_PARAMS = new Set(["select", "order", "limit", "offset"]);

export function parseSelect(selectParam: string | null): string[] {
  if (!selectParam || selectParam === "*") {
    return [];
  }
  return selectParam
    .split(",")
    .map((col) => col.trim())
    .filter(Boolean);
}

/** Parse one filter, or return null when its operator, `is` value or `in` list can't be read. */
export function parseFilterValue(
  column: string,
  value: string,
  type?: ColumnDefinition["type"],
): FilterCondition | null {
  if (value.startsWith("not.")) {
    const filter = parseFilterValue(column, value.slice("not.".length), type);
    return filter && { ...filter, negated: true };
  }

  const dotIndex = value.indexOf(".");
  if (dotIndex === -1) {
    return {
      column,
      operator: "eq",
      value: parseValue(value, type),
    };
  }

  const operatorStr = value.substring(0, dotIndex);
  const rawValue = value.substring(dotIndex + 1);

  const operator = FILTER_OPERATORS[operatorStr];
  if (!operator) {
    return null;
  }

  let parsedValue: FilterCondition["value"];

  if (operator === "in") {
    const values = parseInValues(rawValue, type);
    if (!values) return null;
    parsedValue = values;
  } else if (operator === "is") {
    const isValue = parseIsValue(rawValue);
    if (isValue === undefined) return null;
    parsedValue = isValue;
  } else {
    parsedValue = parseValue(rawValue, type);
  }

  return {
    column,
    operator,
    value: parsedValue,
  };
}

function parseInValues(
  raw: string,
  type?: ColumnDefinition["type"],
): (string | number)[] | null {
  const match = raw.match(/^\((.+)\)$/);
  const [, inner] = match ?? [];
  if (!inner) return null;

  return inner.split(",").map((v) => parseValue(v.trim(), type));
}

function parseIsValue(raw: string): boolean | null | undefined {
  const lower = raw.toLowerCase();
  if (lower === "null") return null;
  if (lower === "true") return true;
  if (lower === "false") return false;
  return undefined;
}

/**
 * The value to bind. A typed column gets the text as sent: SQLite converts it to
 * the column's type itself, without losing "007" or an integer past 2^53. A
 * column with no type converts nothing, so there a number has to be one already,
 * unless being one would change it.
 */
export function parseValue(
  raw: string,
  type: ColumnDefinition["type"] = "BLOB",
): string | number {
  if (type !== "BLOB") return raw;
  const num = Number(raw);
  if (String(num) === raw && Number.isFinite(num)) {
    return num;
  }
  return raw;
}

export function parseOrder(orderParam: string | null): OrderClause[] {
  if (!orderParam) {
    return [];
  }

  return orderParam
    .split(",")
    .map((part) => {
      const [column = "", second, ...rest] = part.trim().split(".");
      const direction: SortDirection =
        second?.toLowerCase() === "desc" ? "desc" : "asc";
      const nullsFirst = [second, ...rest].some(
        (s) => s?.toLowerCase() === "nullsfirst",
      );

      return { column, direction, nullsFirst };
    })
    .filter((o) => o.column);
}

function parseCount(name: string, raw: string | null): number | undefined {
  if (!raw) return undefined;
  if (!/^\d+$/.test(raw)) {
    throw new BadRequestError(`"${name}" must be a whole number`);
  }
  const count = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(count)) {
    throw new BadRequestError(`"${name}" is too large`);
  }
  return count;
}

/** Given the table's columns, filters bind by column type and an unknown column is an error. */
export function parseQueryParams(
  url: URL,
  columns?: ColumnDefinition[],
): ParsedQuery {
  const params = url.searchParams;

  const select = parseSelect(params.get("select"));
  const order = parseOrder(params.get("order"));

  const limit = parseCount("limit", params.get("limit"));
  const offset = parseCount("offset", params.get("offset"));

  const filters: FilterCondition[] = [];
  let matchAny = false;

  for (const [key, value] of params.entries()) {
    if (RESERVED_PARAMS.has(key)) {
      continue;
    }
    if (key === "match" && value === "any") {
      matchAny = true;
      continue;
    }

    // SQLite reads an unknown quoted column as a string, so a typo could match every row.
    const column = columns?.find((c) => c.name === key);
    if (columns && !column) {
      throw new BadRequestError(`Unknown column "${key}"`);
    }

    // Skipping a filter would widen what an update or a delete matches.
    const filter = parseFilterValue(key, value, column?.type);
    if (!filter) throw new BadRequestError(`Invalid filter on "${key}"`);
    filters.push(filter);
  }

  return {
    select,
    filters,
    ...(matchAny ? { matchAny } : {}),
    order,
    limit,
    offset,
  };
}
