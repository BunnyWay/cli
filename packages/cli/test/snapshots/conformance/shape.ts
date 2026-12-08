/**
 * What conformance compares: status, media type, key set and the kind of each
 * value, plus the format class of a date-like string (its zone, whether it is
 * the zero date, and whether it has a fraction: see `sameFraction`).
 *
 * Nothing here goes through a generated schema: a schema would share the
 * spec's mistakes, and the point is to catch them.
 */
import {
  type BodyKind,
  isRecord,
  type QueryPair,
  type RecordedRequest,
  type RecordedResponse,
} from "./types.ts";

// ---------------------------------------------------------------------------
// Date format classes
// ---------------------------------------------------------------------------

export interface DateClass {
  /** The API's zero date, `0001-01-01T00:00:00`. */
  zero: boolean;
  zone: "Z" | "offset" | "none" | "date-only";
  /** Count of fractional-second digits. */
  fraction: number;
}

const DATE_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})?)?$/;

/** The format class of a date-like string, or null when it is not one. */
export function dateClassOf(text: string): DateClass | null {
  const match = DATE_PATTERN.exec(text);
  if (!match) return null;
  const [, year, month, day, hour, , , fraction, zone] = match;
  if (hour === undefined) {
    return { zero: false, zone: "date-only", fraction: 0 };
  }
  return {
    zero: year === "0001" && month === "01" && day === "01",
    zone: zone === undefined ? "none" : zone === "Z" ? "Z" : "offset",
    fraction: fraction?.length ?? 0,
  };
}

/**
 * Whether two counts of fractional digits are one format. A date with no
 * fraction and one with a fraction are two formats. Two fractions of
 * different lengths are one: the API prints a fraction without its trailing
 * zeros, so the same route answered six digits and seven within one recording
 * (production, 2026-11-24, on the creation of a script).
 */
export function sameFraction(recorded: number, actual: number): boolean {
  return recorded === actual || (recorded > 0 && actual > 0);
}

export function describeDateClass(dateClass: DateClass): string {
  if (dateClass.zone === "date-only") return "date only";
  const zone =
    dateClass.zone === "none"
      ? "zone-less"
      : dateClass.zone === "Z"
        ? "zoned with Z"
        : "zoned with an offset";
  const digits =
    dateClass.fraction === 1
      ? "1 fractional digit"
      : `${dateClass.fraction} fractional digits`;
  return `${dateClass.zero ? "zero date, " : ""}${zone}, ${digits}`;
}

/**
 * A fixed fake of the given class. `variant` (0 to 9) changes the day, for map
 * keys that must stay distinct.
 */
export function fakeDate(dateClass: DateClass, variant = 0): string {
  const day = String(3 + (variant % 10)).padStart(2, "0");
  if (dateClass.zone === "date-only") return `2001-02-${day}`;
  const stem = dateClass.zero
    ? "0001-01-01T00:00:00"
    : `2001-02-${day}T04:05:06`;
  const digits = dateClass.zero ? "000000000" : "123456789";
  const fraction =
    dateClass.fraction > 0 ? `.${digits.slice(0, dateClass.fraction)}` : "";
  const zone =
    dateClass.zone === "Z" ? "Z" : dateClass.zone === "offset" ? "+01:00" : "";
  return `${stem}${fraction}${zone}`;
}

// ---------------------------------------------------------------------------
// Kinds
// ---------------------------------------------------------------------------

export type Kind =
  | "string"
  | "number"
  | "boolean"
  | "null"
  | "array"
  | "object"
  | "map";

/** An object whose keys are all dates is a dictionary: its keys are data, not a key set. */
export function isDateMap(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  return keys.length > 0 && keys.every((key) => dateClassOf(key) !== null);
}

export function kindOf(value: unknown): Kind {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return "array";
  if (isDateMap(value)) return "map";
  if (typeof value === "object") return "object";
  if (typeof value === "string") return "string";
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  return "null";
}

function describeValue(value: unknown): string {
  const kind = kindOf(value);
  if (kind === "string") {
    const dateClass = dateClassOf(value as string);
    return dateClass ? `date (${describeDateClass(dateClass)})` : "string";
  }
  return kind;
}

// ---------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------

export interface CompareOptions {
  /**
   * The fake serves fewer keys than the API on purpose: every key the fake
   * sends must be recorded with the same kind, and recorded keys the fake
   * omits are not a mismatch.
   */
  subset?: boolean;
  /**
   * The recorded lists hold what one account held, not what the API can
   * send: every element the fake sends must match a recorded shape, and a
   * recorded shape the fake does not send is not a mismatch.
   */
  account?: boolean;
}

/** Fields of an error body whose text is compared when the recording kept it. */
export const ERROR_TEXT_FIELDS: ReadonlyArray<string> = [
  "ErrorKey",
  "Field",
  "Message",
];

/** What the sanitiser writes in place of a string. */
export const FAKE_STRING = "string";

function matches(
  recorded: unknown,
  actual: unknown,
  options: CompareOptions,
): boolean {
  return compareValues(recorded, actual, "", options).length === 0;
}

function compareMembers(
  recorded: unknown[],
  actual: unknown[],
  path: string,
  what: string,
  options: CompareOptions,
): string[] {
  const out: string[] = [];
  if (recorded.length === 0 && actual.length > 0) {
    out.push(`${path}: recorded with no ${what}, the fake sends some`);
    return out;
  }
  if (recorded.length > 0 && actual.length === 0) {
    out.push(`${path}: recorded with ${what}, the fake sends none`);
    return out;
  }
  actual.forEach((item, index) => {
    if (!recorded.some((candidate) => matches(candidate, item, options))) {
      const first = recorded[0];
      const detail = compareValues(first, item, `${path}[${index}]`, options);
      out.push(
        `${path}[${index}]: the fake's ${what} matches no recorded shape` +
          (detail[0] ? ` (against the first: ${detail[0]})` : ""),
      );
    }
  });
  if (options.account) return out;
  recorded.forEach((item, index) => {
    if (!actual.some((candidate) => matches(item, candidate, options))) {
      out.push(
        `${path}: recorded ${what} shape #${index} is not sent by the fake`,
      );
    }
  });
  return out;
}

/** Mismatches between a recorded value and the fake's, as readable lines. */
export function compareValues(
  recorded: unknown,
  actual: unknown,
  path: string,
  options: CompareOptions = {},
): string[] {
  const at = path === "" ? "body" : path;
  const recordedKind = kindOf(recorded);
  const actualKind = kindOf(actual);
  if (recordedKind !== actualKind) {
    return [
      `${at}: recorded ${describeValue(recorded)}, the fake sends ${describeValue(actual)}`,
    ];
  }
  if (recordedKind === "string") {
    const a = dateClassOf(recorded as string);
    const b = dateClassOf(actual as string);
    const same =
      a === null || b === null
        ? a === b
        : a.zero === b.zero &&
          a.zone === b.zone &&
          sameFraction(a.fraction, b.fraction);
    return same
      ? []
      : [
          `${at}: recorded ${describeValue(recorded)}, the fake sends ${describeValue(actual)}`,
        ];
  }
  if (recordedKind === "array") {
    return compareMembers(
      recorded as unknown[],
      actual as unknown[],
      at,
      "elements",
      options,
    );
  }
  if (recordedKind === "map") {
    const a = recorded as Record<string, unknown>;
    const b = actual as Record<string, unknown>;
    const keyLines = compareMembers(
      Object.keys(a),
      Object.keys(b),
      `${at}{keys}`,
      "keys",
      options,
    );
    const valueLines = compareMembers(
      Object.values(a),
      Object.values(b),
      `${at}{values}`,
      "values",
      options,
    );
    return [...keyLines, ...valueLines];
  }
  if (recordedKind === "object") {
    const a = recorded as Record<string, unknown>;
    const b = actual as Record<string, unknown>;
    const out: string[] = [];
    for (const key of Object.keys(a).sort()) {
      if (!(key in b)) {
        if (!options.subset) {
          out.push(`${at}.${key}: recorded, missing from the fake`);
        }
        continue;
      }
      out.push(...compareValues(a[key], b[key], `${at}.${key}`, options));
    }
    for (const key of Object.keys(b).sort()) {
      if (!(key in a)) {
        out.push(`${at}.${key}: sent by the fake, not recorded`);
      }
    }
    return out;
  }
  return [];
}

/** Count of recorded elements no element of the fake matches, for an `account` comparison's report. */
export function countUnsentShapes(recorded: unknown, actual: unknown): number {
  if (!Array.isArray(recorded) || !Array.isArray(actual)) return 0;
  return recorded.filter(
    (item) =>
      !actual.some((candidate) => matches(item, candidate, { account: true })),
  ).length;
}

/** Count of recorded keys the fake omits, for a `subset` comparison's report. */
export function countOmittedKeys(recorded: unknown, actual: unknown): number {
  if (Array.isArray(recorded) && Array.isArray(actual)) {
    return recorded[0] !== undefined && actual[0] !== undefined
      ? countOmittedKeys(recorded[0], actual[0])
      : 0;
  }
  if (!isRecord(recorded) || !isRecord(actual)) return 0;
  let count = 0;
  for (const key of Object.keys(recorded)) {
    if (!(key in actual)) count += 1;
    else count += countOmittedKeys(recorded[key], actual[key]);
  }
  return count;
}

export function mediaTypeOf(contentType: string | null): string | null {
  if (contentType === null) return null;
  const media = contentType.split(";")[0]?.trim().toLowerCase();
  return media === undefined || media === "" ? null : media;
}

function compareErrorText(recorded: unknown, actual: unknown): string[] {
  if (!isRecord(recorded) || !isRecord(actual)) return [];
  const out: string[] = [];
  for (const field of ERROR_TEXT_FIELDS) {
    const a = recorded[field];
    const b = actual[field];
    // A recording whose text was replaced says nothing about the text.
    if (typeof a !== "string" || a === FAKE_STRING) continue;
    if (typeof b !== "string" || a === b) continue;
    out.push(
      `body.${field}: the recorded text differs from the fake's (recorded ${a.length} characters, the fake sends ${b.length})`,
    );
  }
  return out;
}

/** Mismatches between a recorded response and the fake's. */
export function compareResponses(
  recorded: RecordedResponse,
  actual: RecordedResponse,
  options: CompareOptions = {},
): string[] {
  const out: string[] = [];
  if (recorded.status !== actual.status) {
    out.push(
      `status: recorded ${recorded.status}, the fake sends ${actual.status}`,
    );
  }
  const recordedMedia = mediaTypeOf(recorded.contentType);
  const actualMedia = mediaTypeOf(actual.contentType);
  if (recordedMedia !== actualMedia) {
    out.push(
      `content type: recorded ${recordedMedia ?? "none"}, the fake sends ${actualMedia ?? "none"}`,
    );
  }
  const kinds: [BodyKind, BodyKind] = [recorded.bodyKind, actual.bodyKind];
  if (kinds[0] !== kinds[1]) {
    out.push(`body: recorded ${kinds[0]}, the fake sends ${kinds[1]}`);
    return out;
  }
  if (recorded.bodyKind !== "json") return out;
  out.push(...compareValues(recorded.body, actual.body, "", options));
  if (recorded.status >= 400) {
    out.push(...compareErrorText(recorded.body, actual.body));
  }
  return out;
}

function sameQuery(a: QueryPair[], b: QueryPair[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (pair, index) =>
        pair.name === b[index]?.name && pair.value === b[index]?.value,
    )
  );
}

function renderQuery(query: QueryPair[]): string {
  return query.length === 0
    ? "(none)"
    : query.map((pair) => `${pair.name}=${pair.value}`).join("&");
}

/**
 * Differences between the recorded request and the one the session builds
 * today. Any difference means the session changed since the recording: the
 * fixture no longer describes the request it claims to.
 */
export function compareRequests(
  recorded: RecordedRequest,
  actual: RecordedRequest,
): string[] {
  const out: string[] = [];
  if (recorded.method !== actual.method || recorded.path !== actual.path) {
    out.push(
      `request: recorded ${recorded.method} ${recorded.path}, the session now sends ${actual.method} ${actual.path}`,
    );
  }
  if (!sameQuery(recorded.query, actual.query)) {
    out.push(
      `request query: recorded ${renderQuery(recorded.query)}, the session now sends ${renderQuery(actual.query)}`,
    );
  }
  out.push(
    ...compareValues(recorded.body, actual.body, "request body").map((line) =>
      line.replaceAll("the fake sends", "the session now sends"),
    ),
  );
  return out;
}
