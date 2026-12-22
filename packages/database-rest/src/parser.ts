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

export function parseFilterValue(
  column: string,
  value: string,
): FilterCondition | null {
  if (value.startsWith("not.")) {
    const filter = parseFilterValue(column, value.slice("not.".length));
    return filter && { ...filter, negated: true };
  }

  const dotIndex = value.indexOf(".");
  if (dotIndex === -1) {
    return {
      column,
      operator: "eq",
      value: parseValue(value),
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
    parsedValue = parseInValues(rawValue);
  } else if (operator === "is") {
    parsedValue = parseIsValue(rawValue);
  } else {
    parsedValue = parseValue(rawValue);
  }

  return {
    column,
    operator,
    value: parsedValue,
  };
}

function parseInValues(raw: string): (string | number)[] {
  const match = raw.match(/^\((.+)\)$/);
  const [, inner] = match ?? [];
  if (!inner) {
    return [raw];
  }

  return inner.split(",").map((v) => {
    const trimmed = v.trim();
    const num = Number(trimmed);
    return Number.isNaN(num) ? trimmed : num;
  });
}

function parseIsValue(raw: string): boolean | null {
  const lower = raw.toLowerCase();
  if (lower === "null") return null;
  if (lower === "true") return true;
  if (lower === "false") return false;
  return null;
}

export function parseValue(raw: string): string | number {
  const num = Number(raw);
  // "007" and integers past 2^53 stay text, which SQLite converts to the column's type exactly.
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

export function parseQueryParams(url: URL): ParsedQuery {
  const params = url.searchParams;

  const select = parseSelect(params.get("select"));
  const order = parseOrder(params.get("order"));

  const limitParam = params.get("limit");
  const limit = limitParam ? parseInt(limitParam, 10) : undefined;

  const offsetParam = params.get("offset");
  const offset = offsetParam ? parseInt(offsetParam, 10) : undefined;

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

    const filter = parseFilterValue(key, value);
    if (filter) {
      filters.push(filter);
    }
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
