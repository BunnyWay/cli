/**
 * Turns a raw capture into the fixture that is committed.
 *
 * By allowlist, not by redaction: nothing is kept because it looked harmless.
 * Every value is replaced by a fake of the same kind, and the short list of
 * what survives is in this file: object keys the API's spec names, booleans,
 * `null`, the format of a date, the value of four enum fields, an error's
 * `ErrorKey` and `Field` when they are plain codes, an error's `Message` when
 * it is on a hand-written list, and a few query values. No free text from the
 * account is kept.
 *
 * It starts no process: the fixture is laid out here, so nothing inherits the
 * shell's environment.
 *
 *   bun packages/cli/test/snapshots/conformance/sanitise.ts <capture.json> [--literals <file>]
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { searchLiterals } from "./literal-search.ts";
import { insideGitWorkTree, insideOwnTree, ownTree } from "./outside-repo.ts";
import { matchRoute } from "./routes.ts";
import { scanText } from "./scan.ts";
import { SESSION_FAKES } from "./sessions.ts";
import {
  dateClassOf,
  describeDateClass,
  ERROR_TEXT_FIELDS,
  FAKE_STRING,
  fakeDate,
  isDateMap,
} from "./shape.ts";
import {
  type Capture,
  type Exchange,
  type Fixture,
  type FixtureExchange,
  isRecord,
  type QueryPair,
  SESSION_NAMES,
} from "./types.ts";

/** Numeric fields whose value is an enum member, and is kept. */
export const ENUM_FIELDS: ReadonlyArray<string> = [
  "ScriptType",
  "Status",
  "CertificateProvisionType",
  "CertificateKeyType",
];

/** What a non-JSON body is replaced by. */
export const FAKE_TEXT = "text";

/** Query values kept as sent, when they match the pattern beside the name. */
const QUERY_KEPT: Readonly<Record<string, RegExp>> = {
  type: /^\d$/,
  page: /^\d{1,4}$/,
  perPage: /^\d{1,4}$/,
  hourly: /^(true|false)$/,
  includeLinkedPullzones: /^(true|false)$/,
};

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/** Query names the sessions send. Any other is replaced. */
const QUERY_NAMES: ReadonlyArray<string> = [
  ...Object.keys(QUERY_KEPT),
  "dateFrom",
  "dateTo",
  "search",
  "hostname",
];

/**
 * Error messages kept word for word. A message is free text from the API and
 * can name a zone, a person or a script, so none is kept unless it is on this
 * list, exactly: every other message is replaced. For a sentence the session
 * did not send, this list is the only control. A sentence is added only once
 * the owner has seen it in full and it names nothing of an account, and the
 * Security reviewer reads every added sentence before it is committed.
 * `sanitise.test.ts` pins the list, so an addition fails a test until that
 * test is changed too.
 *
 * These four are the fixed sentences Compute sends for something that is not
 * there and for a refused key (the script session, on staging on 2026-11-18 and on production on 2026-11-23).
 * The fake API sends the same ones, and the conformance test compares a kept
 * message with the fake's word for word.
 */
export const KEPT_ERROR_MESSAGES: ReadonlyArray<string> = [
  "The requested Edge Script was not found",
  "The requested environment variable was not found",
  "The requested secret was not found",
  "Authentication is required.",
  // Core, from the recordings of the pull-zone session (staging, then production, 2026-11-25); the owner read the six that day.
  "Authorization has been denied for this request.",
  "The requested Pull Zone was not found",
  "The requested hostname was not found",
  "An error has occurred.",
  "The hostname is already registered.",
  "The requested hostname does not support SSL",
];

/** `ErrorKey` and `Field` are kept when they are a code, not prose: letters, joined by `.` or `_`. */
const ERROR_CODE = /^[A-Za-z]+(?:[._][A-Za-z]+)+$/;

/**
 * Words an error code may be made of, beside the words of the spec's property
 * names. Written by hand, and generic on purpose: a code built from any other
 * word is replaced, since that word may be a zone's name or a person's.
 */
export const ERROR_CODE_WORDS: ReadonlyArray<string> = [
  "already",
  "conflict",
  "dnszone",
  "exceeded",
  "exists",
  "failed",
  "forbidden",
  "found",
  "in",
  "invalid",
  "is",
  "limit",
  "missing",
  "not",
  "nothing",
  "publish",
  "pullzone",
  "registered",
  "removable",
  "required",
  "script",
  "secret",
  "taken",
  "to",
  "unauthorized",
  "use",
  "variable",
];

let specWords: ReadonlySet<string> | undefined;

/** The words of the spec's property names, lower-case: `PullZoneId` gives pull, zone, id. */
function knownWords(): ReadonlySet<string> {
  if (specWords) return specWords;
  const words = new Set<string>(ERROR_CODE_WORDS);
  for (const name of knownKeys()) {
    for (const word of name.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+/g) ?? []) {
      words.add(word.toLowerCase());
    }
  }
  specWords = words;
  return words;
}

/** A code, not a name: at least two words joined by `.` or `_`, every one a known word. */
function isErrorCode(text: string): boolean {
  return (
    ERROR_CODE.test(text) &&
    text.split(/[._]/).every((word) => knownWords().has(word.toLowerCase()))
  );
}
const MAX_ERROR_CODE = 64;

let specKeys: ReadonlySet<string> | undefined;

/**
 * The property names of the Compute and Core OpenAPI documents. An object key
 * is kept only when it is one of them: a key the spec does not name may be a
 * dictionary's key, which is data from the account (a zone's name, a
 * person's), and becomes `key-N`.
 *
 * The spec is used here as a list of words, not as a schema: nothing is
 * compared through it.
 */
export function knownKeys(): ReadonlySet<string> {
  if (specKeys) return specKeys;
  const names = new Set<string>();
  const collect = (node: unknown) => {
    if (Array.isArray(node)) {
      for (const inner of node) collect(inner);
    } else if (isRecord(node)) {
      if (isRecord(node.properties)) {
        for (const name of Object.keys(node.properties)) names.add(name);
      }
      for (const inner of Object.values(node)) collect(inner);
    }
  };
  const specs = join(ownTree(), "packages", "openapi-client", "specs");
  for (const file of ["compute.json", "core.json"]) {
    collect(JSON.parse(readFileSync(join(specs, file), "utf8")));
  }
  specKeys = names;
  return names;
}

function isKeptKey(name: string, literals: ReadonlyArray<string>): boolean {
  return (
    IDENTIFIER.test(name) &&
    knownKeys().has(name) &&
    !containsLiteral(name, literals)
  );
}
const SAFE_MEDIA_TYPE = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/;
const SAFE_CONTENT_TYPE = /^[a-z0-9.+-]+\/[a-z0-9.+-]+; ?charset=[a-z0-9-]+$/;
/** Shorter than this, a literal would match by accident. */
const MIN_LITERAL = 3;

function containsLiteral(
  text: string,
  literals: ReadonlyArray<string>,
): boolean {
  const lower = text.toLowerCase();
  return literals.some(
    (literal) =>
      literal.length >= MIN_LITERAL && lower.includes(literal.toLowerCase()),
  );
}

/**
 * Whether the text of one field of an error body may be kept. `Message` only
 * from the hand-written list; `ErrorKey` and `Field` only as a plain code that
 * is nothing the session sent and nothing the scan stops on.
 */
export function isKeptErrorText(
  field: string,
  text: string,
  literals: ReadonlyArray<string>,
  keptMessages: ReadonlyArray<string> = KEPT_ERROR_MESSAGES,
): boolean {
  if (field === "Message") return keptMessages.includes(text);
  return (
    (field === "ErrorKey" || field === "Field") &&
    text.length <= MAX_ERROR_CODE &&
    isErrorCode(text) &&
    !containsLiteral(text, literals) &&
    scanText(text).length === 0
  );
}

/** A value's shape, with booleans levelled: what decides whether two array elements are alike. */
function signature(value: unknown): string {
  return JSON.stringify(value, (_key, inner) =>
    typeof inner === "boolean" ? "boolean" : inner,
  );
}

interface ValueContext {
  literals: ReadonlyArray<string>;
  keptMessages: ReadonlyArray<string>;
  /** Top level of an error body: the text of its three fields may be kept. */
  errorText: boolean;
}

function sanitiseValue(
  value: unknown,
  key: string | null,
  context: ValueContext,
): unknown {
  const nested = { ...context, errorText: false };
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (
      key !== null &&
      ENUM_FIELDS.includes(key) &&
      Number.isInteger(value) &&
      value >= 0 &&
      value <= 255
    ) {
      return value;
    }
    return Number.isInteger(value) ? 1 : 1.5;
  }
  if (typeof value === "string") {
    if (
      context.errorText &&
      key !== null &&
      ERROR_TEXT_FIELDS.includes(key) &&
      isKeptErrorText(key, value, context.literals, context.keptMessages)
    ) {
      return value;
    }
    const dateClass = dateClassOf(value);
    return dateClass ? fakeDate(dateClass) : FAKE_STRING;
  }
  if (Array.isArray(value)) {
    const kept = new Map<string, unknown>();
    for (const element of value) {
      const clean = sanitiseValue(element, key, nested);
      const shape = signature(clean);
      if (!kept.has(shape)) kept.set(shape, clean);
    }
    return [...kept.values()];
  }
  if (isDateMap(value)) {
    // A dictionary keyed by date: one entry per kind of key and value.
    const kept = new Map<string, [string, unknown]>();
    for (const [mapKey, mapValue] of Object.entries(value)) {
      const dateClass = dateClassOf(mapKey);
      if (!dateClass) continue;
      const clean = sanitiseValue(mapValue, null, nested);
      const shape = `${describeDateClass(dateClass)} ${signature(clean)}`;
      if (!kept.has(shape)) {
        kept.set(shape, [fakeDate(dateClass, kept.size), clean]);
      }
    }
    return Object.fromEntries(kept.values());
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    let replaced = 0;
    for (const [name, inner] of Object.entries(value)) {
      const safe = isKeptKey(name, context.literals);
      const kept = safe ? name : `key-${++replaced}`;
      out[kept] = sanitiseValue(inner, safe ? name : null, {
        ...context,
        // Only the top level of an error body: nothing nested keeps its text.
        errorText: context.errorText && safe && typeof inner === "string",
      });
    }
    return out;
  }
  return null;
}

function sanitiseContentType(value: string | null): string | null {
  if (value === null) return null;
  const lower = value.trim().toLowerCase();
  if (SAFE_CONTENT_TYPE.test(lower)) return lower;
  const media = lower.split(";")[0]?.trim() ?? "";
  return SAFE_MEDIA_TYPE.test(media) ? media : "application/octet-stream";
}

function sanitiseQuery(query: QueryPair[]): QueryPair[] {
  return query.map(({ name, value }) => {
    const safeName = QUERY_NAMES.includes(name) ? name : "name";
    if (QUERY_KEPT[name]?.test(value)) return { name: safeName, value };
    const dateClass = dateClassOf(value);
    return {
      name: safeName,
      value: dateClass ? fakeDate(dateClass) : FAKE_STRING,
    };
  });
}

function collectStrings(value: unknown, into: Set<string>): void {
  if (typeof value === "string") into.add(value);
  else if (Array.isArray(value)) {
    for (const element of value) collectStrings(element, into);
  } else if (isRecord(value)) {
    for (const inner of Object.values(value)) collectStrings(inner, into);
  }
}

/**
 * Everything the session itself sent: path ids, query values and the strings
 * of request bodies. None of it may survive in a fixture.
 */
export function sessionLiterals(capture: Capture): string[] {
  const literals = new Set<string>();
  for (const { request } of capture.exchanges) {
    for (const param of matchRoute(request.method, request.path)?.params ??
      []) {
      literals.add(param);
      literals.add(decodeURIComponent(param));
    }
    for (const { name, value } of request.query) {
      if (!QUERY_KEPT[name]?.test(value)) literals.add(value);
    }
    collectStrings(request.body, literals);
  }
  return [...literals].filter((literal) => literal.length >= MIN_LITERAL);
}

function sanitiseExchange(
  exchange: Exchange,
  index: number,
  literals: ReadonlyArray<string>,
  keptMessages: ReadonlyArray<string>,
): FixtureExchange {
  const { request, response } = exchange;
  const route = matchRoute(request.method, request.path);
  if (!route) {
    // The path is not printed: it may hold a name from the account.
    throw new Error(
      `Exchange ${index} ("${exchange.label}") has a path no route in routes.ts matches.`,
    );
  }
  if (!/^[a-z0-9/-]+$/.test(exchange.label)) {
    throw new Error(`Exchange ${index} has a label that is not a plain slug.`);
  }
  const plain = { literals, keptMessages, errorText: false };
  return {
    label: exchange.label,
    source: "recording",
    request: {
      method: request.method,
      path: route.template,
      query: sanitiseQuery(request.query),
      body: sanitiseValue(request.body, null, plain),
    },
    response: {
      status: response.status,
      contentType: sanitiseContentType(response.contentType),
      bodyKind: response.bodyKind,
      body:
        response.bodyKind === "json"
          ? sanitiseValue(response.body, null, {
              literals,
              keptMessages,
              errorText: response.status >= 400,
            })
          : response.bodyKind === "text"
            ? FAKE_TEXT
            : null,
    },
  };
}

const LINE_WIDTH = 80;

function isEmptyContainer(value: unknown): boolean {
  return (
    (Array.isArray(value) && value.length === 0) ||
    (isRecord(value) && Object.keys(value).length === 0)
  );
}

/** An array on one line, or null when it holds something that must break. */
function inlineArray(value: unknown[]): string | null {
  const parts: string[] = [];
  for (const element of value) {
    if (Array.isArray(element) && element.length > 0) {
      const inner = inlineArray(element);
      if (inner === null) return null;
      parts.push(inner);
    } else if (typeof element === "object" && element !== null) {
      if (!isEmptyContainer(element)) return null;
      parts.push(Array.isArray(element) ? "[]" : "{}");
    } else {
      parts.push(JSON.stringify(element));
    }
  }
  // Several arrays side by side are broken onto lines, as a matrix is.
  const nested = value.filter(
    (element) => Array.isArray(element) && element.length > 0,
  );
  if (value.length > 1 && nested.length === value.length) return null;
  return `[${parts.join(", ")}]`;
}

function formatNode(value: unknown, indent: number, lead: number): string {
  const pad = "  ".repeat(indent + 1);
  const close = "  ".repeat(indent);
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const inline = inlineArray(value);
    // One more column for the comma that may follow.
    if (inline !== null && lead + inline.length + 1 <= LINE_WIDTH) {
      return inline;
    }
    const lines = value.map(
      (element) => pad + formatNode(element, indent + 1, pad.length),
    );
    return `[\n${lines.join(",\n")}\n${close}]`;
  }
  if (isRecord(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) return "{}";
    const lines = entries.map(([name, inner]) => {
      const key = `${pad}${JSON.stringify(name)}: `;
      return key + formatNode(inner, indent + 1, key.length);
    });
    return `{\n${lines.join(",\n")}\n${close}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * JSON laid out the way the repository's formatter lays it out: two spaces,
 * objects one key per line, an array of plain values on one line when it
 * fits. Written here so that no formatter process has to be started with the
 * shell's environment.
 */
export function formatJson(value: unknown): string {
  return `${formatNode(value, 0, 0)}\n`;
}

export interface Sanitised {
  fixture: Fixture;
  /** Derived facts only: what the recording settles. */
  findings: string[];
}

export function sanitiseCapture(
  capture: Capture,
  options: {
    literals?: ReadonlyArray<string>;
    /** Error messages kept word for word; the hand-written list by default. */
    keptMessages?: ReadonlyArray<string>;
  } = {},
): Sanitised {
  if (!SESSION_NAMES.includes(capture.session)) {
    throw new Error("The capture names a session this tool does not know.");
  }
  const literals = [...sessionLiterals(capture), ...(options.literals ?? [])];
  const fixture: Fixture = {
    session: capture.session,
    options: { issue: capture.options.issue === true },
    exchanges: capture.exchanges.map((exchange, index) =>
      sanitiseExchange(
        exchange,
        index,
        literals,
        options.keptMessages ?? KEPT_ERROR_MESSAGES,
      ),
    ),
  };
  return { fixture, findings: deriveFindings(capture, fixture) };
}

// ---------------------------------------------------------------------------
// Findings: what the recording settles, as derived facts
// ---------------------------------------------------------------------------

function describeBody(exchange: Exchange): string {
  const { bodyKind, body } = exchange.response;
  if (bodyKind === "empty") return "empty body";
  if (bodyKind === "text") return "a body that is not JSON";
  if (Array.isArray(body)) return `JSON array of ${body.length}`;
  if (isRecord(body))
    return `JSON object with ${Object.keys(body).length} keys`;
  return `JSON ${body === null ? "null" : typeof body}`;
}

function walk(
  value: unknown,
  path: string,
  visit: (path: string, key: string | null, value: unknown) => void,
  key: string | null = null,
): void {
  visit(path, key, value);
  if (Array.isArray(value)) {
    for (const element of value) walk(element, `${path}[]`, visit, key);
  } else if (isDateMap(value)) {
    for (const [mapKey, inner] of Object.entries(value)) {
      visit(`${path}{key}`, null, mapKey);
      walk(inner, `${path}{value}`, visit, null);
    }
  } else if (isRecord(value)) {
    for (const [name, inner] of Object.entries(value)) {
      const safe = isKeptKey(name, []) ? name : "(key)";
      // A key inside an object that is itself a key's value is joined with " > ": two names
      // joined by a dot (`GeolocationInfo.Latitude`) read as a hostname to the scan, which
      // then refuses the findings. After `[]` or `{value}` the dot stays.
      const joined =
        path === ""
          ? safe
          : /[\]}]$/.test(path)
            ? `${path}.${safe}`
            : `${path} > ${safe}`;
      walk(inner, joined, visit, safe);
    }
  }
}

/** How many object keys of a body the fixture does not keep. */
function countReplacedKeys(value: unknown): number {
  if (Array.isArray(value)) {
    return value.reduce<number>(
      (sum, element) => sum + countReplacedKeys(element),
      0,
    );
  }
  if (isDateMap(value)) {
    return Object.values(value).reduce<number>(
      (sum, inner) => sum + countReplacedKeys(inner),
      0,
    );
  }
  if (!isRecord(value)) return 0;
  let count = 0;
  for (const [name, inner] of Object.entries(value)) {
    if (!isKeptKey(name, [])) count += 1;
    count += countReplacedKeys(inner);
  }
  return count;
}

function add(map: Map<string, Set<string>>, key: string, value: string): void {
  const set = map.get(key) ?? new Set<string>();
  set.add(value);
  map.set(key, set);
}

function listOf(body: unknown, key: string): Record<string, unknown>[] {
  const value = isRecord(body) ? body[key] : undefined;
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function orderOf(values: Array<number | string>): string {
  if (values.length < 2) return "not enough items to tell";
  const pairs = values.slice(1).map((value, index) => {
    const previous = values[index] as number | string;
    return value === previous ? 0 : value > previous ? 1 : -1;
  });
  if (pairs.every((pair) => pair < 0)) return "descending";
  if (pairs.every((pair) => pair > 0)) return "ascending";
  return "neither ascending nor descending";
}

function yesNo(value: boolean): string {
  return value ? "yes" : "no";
}

function scriptFindings(byLabel: Map<string, Exchange>): string[] {
  const out: string[] = [];
  const body = (label: string) => byLabel.get(label)?.response.body;

  const releases = listOf(body("releases/list"), "Items");
  if (byLabel.has("releases/list")) {
    const page = body("releases/list");
    const total = isRecord(page) ? page.TotalItems : undefined;
    const more = isRecord(page) ? page.HasMoreItems : undefined;
    out.push(
      `releases, no page asked: ${releases.length} items, TotalItems ${typeof total === "number" ? total : "absent"}, HasMoreItems ${typeof more === "boolean" ? more : "absent"}`,
      more === true
        ? `releases default page size: ${releases.length}`
        : "releases default page size: not reached by this session (the spec says 1000)",
      `releases order by Id: ${orderOf(releases.map((release) => release.Id).filter((id): id is number => typeof id === "number"))}`,
      `releases order by DateReleased: ${orderOf(releases.map((release) => release.DateReleased).filter((date): date is string => typeof date === "string"))}`,
    );
  }
  if (byLabel.has("releases/list/before-publish")) {
    const unpublished = listOf(body("releases/list/before-publish"), "Items");
    out.push(
      `a release is listed after the first upload and before the publish that follows it: ${yesNo(unpublished.length > 0)}`,
    );
  }
  const published = new Set<string>();
  for (const [label, exchange] of byLabel) {
    if (!label.startsWith("releases/list")) continue;
    for (const release of listOf(exchange.response.body, "Items")) {
      const value = release.DatePublished;
      const dateClass = typeof value === "string" ? dateClassOf(value) : null;
      published.add(
        value === null
          ? "null"
          : value === undefined
            ? "absent"
            : dateClass
              ? describeDateClass(dateClass)
              : "another string",
      );
    }
  }
  if (published.size > 0) {
    out.push(
      `DatePublished forms seen on releases: ${[...published].sort().join("; ")}`,
    );
  }
  for (const label of [
    "releases/list/page-of-one",
    "releases/list/second-page",
    "releases/list/past-the-end",
  ]) {
    const page = body(label);
    if (!isRecord(page)) continue;
    out.push(
      `${label}: ${listOf(page, "Items").length} items, CurrentPage ${typeof page.CurrentPage === "number" ? page.CurrentPage : "absent"}, HasMoreItems ${typeof page.HasMoreItems === "boolean" ? page.HasMoreItems : "absent"}`,
    );
  }

  const chartKeys = (label: string, chart: string): string[] | null => {
    const stats = body(label);
    const value = isRecord(stats) ? stats[chart] : undefined;
    return isRecord(value) ? Object.keys(value).sort() : null;
  };
  const charts = [
    "RequestsServedChart",
    "AverageCpuTimeChart",
    "TotalCpuTimeChart",
  ];
  for (const label of [...byLabel.keys()].filter((name) =>
    name.startsWith("stats/"),
  )) {
    const counts = charts.map((chart) => {
      const keys = chartKeys(label, chart);
      return `${chart} ${keys === null ? "absent" : `${keys.length} buckets`}`;
    });
    out.push(`${label}: ${counts.join(", ")}`);
    const keys = chartKeys(label, "RequestsServedChart");
    const dateTo = byLabel
      .get(label)
      ?.request.query.find((pair) => pair.name === "dateTo")?.value;
    if (keys && dateTo) {
      const last = keys[keys.length - 1];
      out.push(
        `${label}: last bucket is the dateTo day: ${last === undefined ? "no buckets to tell" : yesNo(last.slice(0, 10) === dateTo.slice(0, 10))}`,
      );
    }
  }
  for (const [full, dateOnly] of [
    ["stats/iso", "stats/date-only"],
    ["stats/iso/hourly", "stats/date-only/hourly"],
    ["stats/iso-from/date-only-to", "stats/date-only"],
  ] as const) {
    const a = chartKeys(full, "RequestsServedChart");
    const b = chartKeys(dateOnly, "RequestsServedChart");
    if (a === null || b === null) continue;
    out.push(
      `${full} returns the same buckets as ${dateOnly}: ${yesNo(a.join() === b.join())}${a.length === 0 && b.length === 0 ? " (both empty: this settles nothing)" : ""}`,
    );
  }

  const variablesNamed = (label: string, name: string) =>
    listOf(body(label), "EdgeScriptVariables").filter(
      (variable) =>
        typeof variable.Name === "string" &&
        variable.Name.toLowerCase() === name.toLowerCase(),
    );
  const sentMixed = byLabel.get("variable/upsert/mixed-case")?.request.body;
  const mixed = isRecord(sentMixed) ? sentMixed.Name : undefined;
  if (typeof mixed === "string" && byLabel.has("script/get/with-variables")) {
    const stored = variablesNamed("script/get/with-variables", mixed)[0]?.Name;
    out.push(
      `mixed-case variable name, as stored: ${
        typeof stored !== "string"
          ? "not found"
          : stored === mixed
            ? "as sent"
            : stored === mixed.toUpperCase()
              ? "upper-cased"
              : stored === mixed.toLowerCase()
                ? "lower-cased"
                : "changed otherwise"
      }`,
    );
    if (byLabel.has("script/get/after-case-variant")) {
      const count = variablesNamed(
        "script/get/after-case-variant",
        mixed,
      ).length;
      out.push(
        `same variable name in another case: ${count === 1 ? "updates the existing variable" : `${count} variables hold the name afterwards`}`,
      );
    }
  }
  const sentVariable = byLabel.get("variable/upsert/create")?.request.body;
  const sentSecret = byLabel.get("secret/upsert/create")?.request.body;
  const variableName = isRecord(sentVariable) ? sentVariable.Name : undefined;
  const secretName = isRecord(sentSecret) ? sentSecret.Name : undefined;
  if (typeof variableName === "string" && typeof secretName === "string") {
    const secretsNamed = (name: string) =>
      listOf(body("secrets/list/after-conflicts"), "Secrets").filter(
        (secret) =>
          typeof secret.Name === "string" &&
          secret.Name.toLowerCase() === name.toLowerCase(),
      ).length;
    const after = "script/get/after-conflicts";
    if (byLabel.has(after) && byLabel.has("secrets/list/after-conflicts")) {
      out.push(
        `after setting a secret under the variable's name: a variable holds it ${yesNo(variablesNamed(after, variableName).length > 0)}, a secret holds it ${yesNo(secretsNamed(variableName) > 0)}`,
        `after setting a variable under the secret's name: a variable holds it ${yesNo(variablesNamed(after, secretName).length > 0)}, a secret holds it ${yesNo(secretsNamed(secretName) > 0)}`,
      );
    }
  }
  return out;
}

function creationFindings(byLabel: Map<string, Exchange>): string[] {
  const out: string[] = [];
  const response = (label: string) => byLabel.get(label)?.response;
  const zonesOf = (label: string) =>
    listOf(response(label)?.body, "LinkedPullZones");
  const kind = (value: unknown) =>
    value === null
      ? "null"
      : value === undefined
        ? "absent"
        : value === ""
          ? "an empty string"
          : typeof value;

  for (const label of ["creation/with-pull-zone", "creation/get"]) {
    if (!byLabel.has(label)) continue;
    const zones = zonesOf(label);
    const first = zones[0];
    out.push(
      `${label}: ${zones.length} linked pull zones${first ? `, the first with Id ${kind(first.Id)}, PullZoneName ${kind(first.PullZoneName)}, DefaultHostname ${kind(first.DefaultHostname)}` : ""}`,
    );
  }
  if (byLabel.has("creation/pullzone/get")) {
    const hostnames = listOf(
      response("creation/pullzone/get")?.body,
      "Hostnames",
    );
    const system = hostnames.filter(
      (hostname) => hostname.IsSystemHostname === true,
    );
    const first = hostnames[0];
    out.push(
      `the new pull zone: ${hostnames.length} hostnames, ${system.length} of them system${first ? `; the first has ${Object.keys(first).length} keys, HasCertificate ${kind(first.HasCertificate) === "boolean" ? first.HasCertificate : kind(first.HasCertificate)}, ForceSSL ${kind(first.ForceSSL) === "boolean" ? first.ForceSSL : kind(first.ForceSSL)}` : ""}`,
    );
  }
  const scriptRead = response("creation/get")?.body;
  const zoneRead = response("creation/pullzone/get")?.body;
  if (isRecord(scriptRead) && isRecord(zoneRead)) {
    // Forms and equalities the fixture cannot hold, since it keeps no value: what the fake's creation is aligned to.
    const schemed = (value: unknown) =>
      typeof value !== "string"
        ? kind(value)
        : /^https:\/\//.test(value)
          ? "https://<host>"
          : /^http:\/\//.test(value)
            ? "http://<host>"
            : "a bare host";
    const bare = (value: unknown) =>
      typeof value === "string"
        ? value
            .toLowerCase()
            .replace(/^https?:\/\//, "")
            .replace(/\/+$/, "")
        : undefined;
    const entry = listOf(scriptRead, "LinkedPullZones")[0];
    const hostnames = listOf(zoneRead, "Hostnames");
    const system = hostnames.filter(
      (hostname) => hostname.IsSystemHostname === true,
    );
    const others = hostnames.filter(
      (hostname) => hostname.IsSystemHostname !== true,
    );
    out.push(
      `the script's hostnames: DefaultHostname ${schemed(scriptRead.DefaultHostname)}, SystemHostname ${schemed(scriptRead.SystemHostname)}; the zone entry's DefaultHostname ${schemed(entry?.DefaultHostname)}, equal to the script's: ${yesNo(entry?.DefaultHostname === scriptRead.DefaultHostname)}`,
      `the zone's hostnames: ${hostnames.every((hostname) => schemed(hostname.Value) === "a bare host") ? "all bare hosts" : "not all bare hosts"}, all managed: ${yesNo(hostnames.every((hostname) => hostname.IsManagedHostname === true))}`,
      `the zone's system hostname is the script's SystemHostname without its scheme: ${yesNo(system.length === 1 && bare(system[0]?.Value) === bare(scriptRead.SystemHostname))}`,
      `every other hostname of the zone is the script's DefaultHostname without its scheme: ${yesNo(others.length > 0 && others.every((hostname) => bare(hostname.Value) === bare(scriptRead.DefaultHostname)))} (${others.length} other)`,
      `the zone's name starts with the script's name: ${yesNo(typeof zoneRead.Name === "string" && typeof scriptRead.Name === "string" && zoneRead.Name.startsWith(scriptRead.Name))}`,
    );
  }
  const secondScript = response("creation/name-taken")?.body;
  const firstScript = response("creation/with-pull-zone")?.body;
  if (isRecord(secondScript) && isRecord(firstScript)) {
    out.push(
      `the second creation's answer: the name of the first: ${yesNo(secondScript.Name === firstScript.Name)}, an Id of its own: ${yesNo(typeof secondScript.Id === "number" && secondScript.Id !== firstScript.Id)}, ${listOf(secondScript, "LinkedPullZones").length} linked pull zones, DefaultHostname ${kind(secondScript.DefaultHostname)}`,
    );
  }
  if (byLabel.has("creation/pullzone/get")) {
    // What could tie a zone to its script from the zone's side: the spec names it.
    const zone = response("creation/pullzone/get")?.body;
    const script = response("creation/with-pull-zone")?.body;
    const linked = isRecord(zone) ? zone.EdgeScriptId : undefined;
    const id = isRecord(script) ? script.Id : undefined;
    out.push(
      `the new pull zone's EdgeScriptId: ${typeof linked === "number" ? (linked === id ? "the Id of the script" : "a number that is not the Id of the script") : kind(linked)}`,
    );
  }
  const taken = response("creation/name-taken");
  if (taken) {
    out.push(
      `a second script of the same name: ${taken.status}, ${taken.bodyKind === "empty" ? "no body" : `a ${taken.bodyKind} body`}`,
    );
  }
  const after = response("creation/pullzone/get/after-script-delete");
  if (after && isRecord(after.body)) {
    const linked = after.body.EdgeScriptId;
    const script = response("creation/with-pull-zone")?.body;
    // A number that is not positive is no account's id, and is printed; any other is only described.
    out.push(
      `the pull zone's EdgeScriptId after its script was deleted: ${typeof linked === "number" ? (linked <= 0 ? String(linked) : linked === (isRecord(script) ? script.Id : undefined) ? "still the Id of the script" : "another positive number") : kind(linked)}`,
    );
  }
  if (after) {
    out.push(
      `the pull zone after its script was deleted: ${after.status} (${after.status === 404 ? "the API removed it with the script" : after.status === 200 ? "it outlives the script" : "neither there nor gone"})`,
    );
  }
  return out;
}

function pullZoneFindings(byLabel: Map<string, Exchange>): string[] {
  const out: string[] = [];
  const body = (label: string) => byLabel.get(label)?.response.body;
  const sent = byLabel.get("hostname/add")?.request.body;
  const domain = isRecord(sent) ? sent.Hostname : undefined;

  const describeHostname = (label: string) => {
    if (typeof domain !== "string" || !byLabel.has(label)) return;
    const hostname = listOf(body(label), "Hostnames").find(
      (entry) =>
        typeof entry.Value === "string" &&
        entry.Value.toLowerCase() === domain.toLowerCase(),
    );
    if (!hostname) {
      out.push(`${label}: the added hostname is not in the zone's list`);
      return;
    }
    const kind = (value: unknown) =>
      value === null
        ? "null"
        : value === undefined
          ? "absent"
          : value === ""
            ? "an empty string"
            : typeof value;
    out.push(
      `${label}: the added hostname has ${Object.keys(hostname).length} keys, ForceSSL ${kind(hostname.ForceSSL) === "boolean" ? hostname.ForceSSL : kind(hostname.ForceSSL)}, HasCertificate ${kind(hostname.HasCertificate) === "boolean" ? hostname.HasCertificate : kind(hostname.HasCertificate)}, Certificate ${kind(hostname.Certificate)}, CertificateKey ${kind(hostname.CertificateKey)}`,
    );
  };
  describeHostname("pullzone/get/with-custom-hostname");
  describeHostname("pullzone/get/with-certificate");

  if (byLabel.has("pullzone/get") && byLabel.has("pullzone/get/after-remove")) {
    const before = listOf(body("pullzone/get"), "Hostnames").length;
    const after = listOf(body("pullzone/get/after-remove"), "Hostnames").length;
    out.push(
      `the zone has as many hostnames after the session as before: ${yesNo(before === after)}`,
    );
  }
  if (typeof domain === "string" && byLabel.has("dnszone/search")) {
    const zones = listOf(body("dnszone/search"), "Items");
    out.push(
      `dnszone/search: a zone was returned ${yesNo(zones.length > 0)} (the commands find a domain's zone by listing every zone; they send this search only for the id of a zone they have just created, which no session records)`,
    );
  }
  return out;
}

function deriveFindings(capture: Capture, fixture: Fixture): string[] {
  const out: string[] = [
    `Session: ${capture.session}, ${capture.exchanges.length} exchanges${capture.session === "pullzone" ? `, certificate issued: ${yesNo(capture.options.issue)}` : ""}.`,
    "Derived facts only. No value from the account is in this file.",
    "",
    "What each request got:",
  ];
  const dates = new Map<string, Set<string>>();
  const nulls = new Set<string>();
  const fractions = new Set<string>();
  const enums = new Map<string, Set<string>>();
  const errorText: string[] = [];
  const unknownKeys: string[] = [];
  const byLabel = new Map<string, Exchange>();

  capture.exchanges.forEach((exchange, index) => {
    byLabel.set(exchange.label, exchange);
    const sanitised = fixture.exchanges[index];
    const route = sanitised
      ? `${sanitised.request.method} ${sanitised.request.path}`
      : "(unknown route)";
    const { status, contentType } = sanitised?.response ?? exchange.response;
    out.push(
      `  ${exchange.label}: ${status}, ${contentType ?? "no content type"}, ${describeBody(exchange)}`,
    );
    if (exchange.response.bodyKind !== "json") return;
    const replaced = countReplacedKeys(exchange.response.body);
    if (replaced > 0) {
      unknownKeys.push(`  ${exchange.label}: ${replaced}`);
    }
    walk(exchange.response.body, "", (path, key, value) => {
      const where = `${route} ${path === "" ? "(body)" : path}`;
      if (value === null) nulls.add(where);
      if (typeof value === "number") {
        if (!Number.isInteger(value)) fractions.add(where);
        if (key !== null && ENUM_FIELDS.includes(key)) {
          // An enum's value is a small whole number. Anything else under such a name is not printed: it could be an id.
          add(
            enums,
            where,
            Number.isInteger(value) && value >= -1 && value < 100
              ? String(value)
              : "(not an enum value)",
          );
        }
      }
      if (typeof value === "string") {
        const dateClass = dateClassOf(value);
        if (dateClass) add(dates, where, describeDateClass(dateClass));
      }
    });
    if (status >= 400 && isRecord(sanitised?.response.body)) {
      const raw = exchange.response.body;
      for (const name of ERROR_TEXT_FIELDS) {
        const kept = sanitised.response.body[name];
        if (!isRecord(raw) || typeof raw[name] !== "string") continue;
        errorText.push(
          `  ${exchange.label} ${name}: ${kept === raw[name] ? "kept" : name === "Message" ? "replaced (not on the list of kept messages)" : "replaced (not a plain code, or something the session sent)"}`,
        );
      }
    }
  });

  const section = (title: string, lines: string[]) => {
    out.push("", title);
    if (lines.length === 0) out.push("  (none)");
    else out.push(...lines.sort());
  };
  const joined = (map: Map<string, Set<string>>) =>
    [...map].map(
      ([where, values]) => `  ${where}: ${[...values].sort().join(" | ")}`,
    );
  section("Date formats, by route and field:", joined(dates));
  section("Enum values seen, by route and field:", joined(enums));
  section(
    "Fields seen null:",
    [...nulls].map((where) => `  ${where}`),
  );
  section(
    "Numbers seen with a fraction:",
    [...fractions].map((where) => `  ${where}`),
  );
  section("Error text:", errorText);
  section(
    "Keys the spec does not name, replaced by key-N (read them in the raw capture):",
    unknownKeys,
  );
  out.push("", "What the session set out to settle:");
  const specific =
    capture.session === "script"
      ? scriptFindings(byLabel)
      : capture.session === "creation"
        ? creationFindings(byLabel)
        : pullZoneFindings(byLabel);
  out.push(...specific.map((line) => `  ${line}`));
  return out;
}

// ---------------------------------------------------------------------------
// Command line
// ---------------------------------------------------------------------------

const FIXTURES = join(import.meta.dir, "fixtures");

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function main(argv: string[]): Promise<void> {
  const literalsFlag = argv.indexOf("--literals");
  const literalsPath = literalsFlag === -1 ? undefined : argv[literalsFlag + 1];
  const capturePath = argv.find(
    (argument, index) =>
      !argument.startsWith("--") &&
      (literalsFlag === -1 || index !== literalsFlag + 1),
  );
  if (!capturePath || (literalsFlag !== -1 && !literalsPath)) {
    fail("Usage: sanitise.ts <capture.json> [--literals <file>]");
  }
  for (const path of [capturePath, literalsPath]) {
    if (path === undefined) continue;
    const absolute = resolve(path);
    if (insideOwnTree(absolute) || insideGitWorkTree(absolute)) {
      fail("Captures and literal lists stay outside any git repository.");
    }
  }
  const capture = (await Bun.file(capturePath).json()) as Capture;
  if (capture.complete !== true) {
    fail("The capture is from a session that stopped early. Record it again.");
  }
  const extra = literalsPath
    ? (await Bun.file(literalsPath).text())
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "")
    : [];

  const { fixture, findings } = sanitiseCapture(capture, { literals: extra });

  const fixturePath = join(FIXTURES, `${fixture.session}.json`);
  // Exchanges written by hand from the spec survive a new recording.
  if (existsSync(fixturePath)) {
    const previous = (await Bun.file(fixturePath).json()) as Fixture;
    const labels = new Set(fixture.exchanges.map((exchange) => exchange.label));
    const fromSpec = previous.exchanges.filter(
      (exchange) => exchange.source === "spec" && !labels.has(exchange.label),
    );
    fixture.exchanges.push(...fromSpec);
    if (fromSpec.length > 0) {
      console.log(`Kept ${fromSpec.length} exchanges marked "spec".`);
    }
  }

  const json = formatJson(fixture);
  const text = `${findings.join("\n")}\n`;

  // Nothing is written unless both outputs are clean.
  const offenders = [...scanText(json), ...scanText(text)];
  if (offenders.length > 0) {
    for (const finding of offenders) {
      console.error(
        `${finding.pattern} at line ${finding.line}, ${finding.length} characters`,
      );
    }
    fail("The sanitised output does not pass the scan. Nothing was written.");
  }
  const counts = searchLiterals(
    [...sessionLiterals(capture), ...SESSION_FAKES.secretValues, ...extra],
    [json, text],
    MIN_LITERAL,
  );
  const found = counts.filter((entry) => entry.count > 0);
  if (found.length > 0) {
    for (const entry of found) {
      console.error(
        `literal ${entry.index} (length ${entry.length}): ${entry.count}`,
      );
    }
    fail("The sanitised output holds a session literal. Nothing was written.");
  }

  await Bun.write(fixturePath, json);
  await Bun.write(join(FIXTURES, `${fixture.session}.findings.txt`), text);
  console.log(
    `Wrote fixtures/${fixture.session}.json (${fixture.exchanges.length} exchanges) and its findings.`,
  );
  console.log(
    `${counts.length} session literals searched, none found. Now run literal-search.ts and bun test.`,
  );
}

if (import.meta.main) {
  await main(process.argv.slice(2));
}
