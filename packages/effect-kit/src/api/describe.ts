import { ParseResult } from "effect";
import { AnswerWithheld } from "./failures.ts";
import { excerptOf, redactBody, redactText } from "./redact.ts";

const NOTHING_WITHHELD: ReadonlySet<string> = new Set();

/**
 * What a failure may print.
 *
 * A decode failure quotes the response it failed on, and an input failure
 * quotes the request: a script's deployment key, a secret's value. So the
 * message of such a cause is never shown. `describeKnownCause` builds a
 * description from what is safe by construction: the operation, the status,
 * the request line, the path of each offending field and what the schema
 * expected there, never the value found. `describeCause` adds, for
 * `--verbose`, what can only be redacted as well as patterns allow: the
 * body of an undeclared status, and the first line of any other error's
 * message.
 */

const MAX_DEPTH = 5;
const MAX_ISSUES = 12;
const MAX_EXPECTATION = 80;

export interface FieldProblem {
  /** The field, as a path from the root: `Items[0].DeploymentKey`. Empty for the root. */
  readonly path: string;
  /** What is wrong there, never the value found. */
  readonly problem: string;
}

const pathOf = (keys: ReadonlyArray<PropertyKey>): string =>
  keys.reduce<string>((path, key) => {
    if (typeof key === "number") return `${path}[${key}]`;
    const name = String(key);
    return path === "" ? name : `${path}.${name}`;
  }, "");

const several = <A>(value: A | ReadonlyArray<A>): ReadonlyArray<A> =>
  Array.isArray(value) ? value : [value as A];

const expectation = (ast: { toString(): string }): string => {
  const text = String(ast);
  return text.length > MAX_EXPECTATION
    ? `${text.slice(0, MAX_EXPECTATION)}…`
    : text;
};

const problemsOf = (
  issue: ParseResult.ParseIssue,
  path: ReadonlyArray<PropertyKey>,
): ReadonlyArray<FieldProblem> => {
  switch (issue._tag) {
    case "Pointer":
      return problemsOf(issue.issue, [...path, ...several(issue.path)]);
    case "Composite":
      return several(issue.issues).flatMap((inner) => problemsOf(inner, path));
    case "Refinement":
    case "Transformation":
      return problemsOf(issue.issue, path);
    case "Missing":
      return [{ path: pathOf(path), problem: "is missing" }];
    case "Unexpected":
      return [{ path: pathOf(path), problem: "is not expected" }];
    case "Forbidden":
      return [{ path: pathOf(path), problem: "is not allowed" }];
    case "Type":
      return [
        { path: pathOf(path), problem: `is not ${expectation(issue.ast)}` },
      ];
  }
};

/** The fields a schema rejected and what it expected of each. Never a value. */
export const fieldProblems = (
  error: ParseResult.ParseError,
): ReadonlyArray<FieldProblem> => problemsOf(error.issue, []);

const renderProblems = (problems: ReadonlyArray<FieldProblem>): string => {
  const shown = problems
    .slice(0, MAX_ISSUES)
    .map(
      ({ path, problem }) => `${path === "" ? "the value" : path} ${problem}`,
    );
  const more = problems.length - shown.length;
  return [...shown, ...(more > 0 ? [`and ${more} more`] : [])].join("; ");
};

const property = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null && name in value
    ? Reflect.get(value, name)
    : undefined;

const text = (value: unknown, fallback: string): string =>
  typeof value === "string" ? value : fallback;

const stackFrames = (value: unknown): string => {
  const stack = property(value, "stack");
  if (typeof stack !== "string") return "";
  // The first lines repeat the message, which may quote a body; the frames do not.
  const frames = stack.split("\n").filter((line) => /^\s+at /.test(line));
  return frames.length === 0 ? "" : `\n${redactText(frames.join("\n"))}`;
};

/**
 * The description of a cause whose structure is known, or nothing.
 *
 * `strict` leaves out everything that came from a body or from another
 * error's message: what is left is the operation, the status, the request
 * line and field paths.
 */
const describeTagged = (
  value: unknown,
  depth: number,
  strict: boolean,
  withheld: ReadonlySet<string>,
): string | undefined => {
  const operation = text(property(value, "operation"), "the request");
  const status = property(value, "status");
  const cause = property(value, "cause");
  // By class, not by tag: a body that names this tag is described as any other object, redacted and cut.
  if (value instanceof AnswerWithheld) return value.description;
  const within = (inner: unknown): string =>
    strict
      ? (describeTagged(inner, depth + 1, true, withheld) ??
        "no further detail")
      : describeAt(inner, depth + 1, withheld);
  switch (property(value, "_tag")) {
    case "ParseError":
      return ParseResult.isParseError(value)
        ? renderProblems(fieldProblems(value))
        : undefined;
    case "ApiDrift":
      // The client's own failure names the operation and the status itself; an adapter's reading of the answer does not.
      return ParseResult.isParseError(cause)
        ? `${operation}: the HTTP ${String(status)} answer lacks what the CLI needs: ${within(cause)}`
        : within(cause);
    case "ApiUnreachable":
      return cause === undefined ? undefined : within(cause);
    case "BunnyDecodeError":
      return `${operation}: the HTTP ${String(status)} answer does not match the spec: ${within(cause)}`;
    case "BunnyInputError":
      return `${operation}: the input does not match the spec: ${within(cause)}`;
    case "BunnyUnexpectedStatusError":
      return strict
        ? `${operation}: HTTP ${String(status)} is not a status the spec declares`
        : `${operation}: HTTP ${String(status)} is not a status the spec declares; body: ${describeAt(property(value, "body"), depth + 1, withheld)}`;
    case "BunnyResponseError":
      return `${operation}: HTTP ${String(property(property(value, "response"), "status"))}`;
    case "RequestError":
    case "ResponseError": {
      const request = property(value, "request");
      const line = `${text(property(request, "method"), "?")} ${redactText(text(property(request, "url"), "?"))}`;
      return `${String(property(value, "_tag"))} (${text(property(value, "reason"), "?")}) on ${line}: ${within(cause)}`;
    }
    case "GarbledBody":
      return `a body that is not JSON (content-type: ${text(property(value, "contentType"), "") || "unset"})`;
    default:
      return undefined;
  }
};

const describeAt = (
  value: unknown,
  depth: number,
  withheld: ReadonlySet<string>,
): string => {
  if (value === undefined || value === null) return "no further detail";
  if (depth > MAX_DEPTH) return "…";
  if (typeof value === "string") return excerptOf(value, withheld);
  if (typeof value !== "object") return excerptOf(String(value), withheld);
  const tagged = describeTagged(value, depth, false, withheld);
  if (tagged !== undefined) return tagged;
  if (value instanceof Error) {
    // The first line only. A rendered decode failure puts the schema on its first line and the values found on the lines below.
    const [headline = ""] = value.message.split("\n");
    const inner = property(value, "cause");
    return `${value.name}: ${excerptOf(headline, withheld)}${
      inner === undefined
        ? ""
        : ` (caused by ${describeAt(inner, depth + 1, withheld)})`
    }`;
  }
  try {
    return excerptOf(JSON.stringify(redactBody(value, 0, withheld)), withheld);
  } catch {
    return "a value that cannot be shown";
  }
};

/**
 * A description of anything a failure or a defect carries.
 *
 * For a decode or an input failure it is built from field paths and
 * expectations, never the value found. An undeclared status is shown with
 * its body, redacted by name, and any other error with the first line of
 * its message, capped and redacted by name and by pattern: both are a best
 * effort, for `--verbose`. Where nobody asked for detail, use
 * `describeKnownCause`.
 *
 * `withheld` (from `withheldNames`) names properties a host leaves out of a
 * body besides the secret-named ones: the same list it gives its transport.
 */
export const describeCause = (
  cause: unknown,
  withheld: ReadonlySet<string> = NOTHING_WITHHELD,
): string => describeAt(cause, 0, withheld);

/**
 * The description of a cause this module knows the structure of (a
 * `ParseError`, a client's failure, one of the kit's), or nothing for any
 * other value. It is built from the operation, the status, the request
 * line and field paths only: no body, and no other error's message. A
 * field path can hold a key of the data itself (a record's key, a refused
 * extra property), the request line holds the URL's path, and a body that
 * is not JSON is named by its content type; nothing else of what the cause
 * quotes is in it. That is what makes it fit to print
 * where nobody asked for detail.
 */
export const describeKnownCause = (cause: unknown): string | undefined =>
  describeTagged(cause, 0, true, NOTHING_WITHHELD);

/** `describeCause`, followed by the stack frames when the cause has any. */
export const describeCauseWithStack = (
  cause: unknown,
  withheld: ReadonlySet<string> = NOTHING_WITHHELD,
): string => `${describeCause(cause, withheld)}${stackFrames(cause)}`;
