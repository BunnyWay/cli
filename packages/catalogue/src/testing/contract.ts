/**
 * Check a recorded answer against the spec: decode it with the generated
 * client's response Schema for its operation and status, as a real call
 * would, and list every place it doesn't fit.
 *
 * - Drift: the client rejects the answer (a wrong type, a missing field, a
 *   status or body the spec doesn't declare). A real call fails on it.
 * - Undeclared: fields the answer has and the Schema doesn't. The client
 *   drops them quietly, so a command can't show them.
 *
 * Paths use `[]` for any array index (`Hostnames[].Value`), so one entry in
 * the allowlist covers every item.
 */
import { Exit, Schema, SchemaIssue } from "effect";
import type { Cassette } from "./cassette.ts";

export interface Mismatch {
  /** `Items[].Hostnames[].Value`; empty for the whole body. */
  readonly path: string;
  readonly message: string;
}

export interface ContractResult {
  readonly drift: ReadonlyArray<Mismatch>;
  readonly undeclared: ReadonlyArray<string>;
}

/**
 * Each client's generated `client.js`, beside its entry point. The database
 * package doesn't re-export its response Schemas, so they're read from the
 * file every package generates the same way.
 */
const generatedClient = async (name: string): Promise<Readonly<Record<string, unknown>>> =>
  import(new URL("./src/generated/client.js", import.meta.resolve(`@bunny.net/api-client-effect-v4-${name}`)).href);

const modules: Readonly<Record<Cassette["client"], Readonly<Record<string, unknown>>>> = {
  core: await generatedClient("core"),
  compute: await generatedClient("compute"),
  database: await generatedClient("database"),
};

const format = SchemaIssue.makeFormatterDefault();

/** `PullZonePublic_Index` → `PullZonePublicIndex`, as the generated client names its exports. */
const exportName = (operationId: string, status: number) => {
  const joined = operationId.replace(/_/g, "");

  return `${joined.charAt(0).toUpperCase()}${joined.slice(1)}ResponseStatus${status}`;
};

/** The generated response Schema for an operation and status, if the spec declares one. */
export const responseSchema = (cassette: Cassette): Schema.Top | undefined =>
  modules[cassette.client]?.[exportName(cassette.operationId, cassette.response.status)] as Schema.Top | undefined;

const join = (path: ReadonlyArray<PropertyKey>) =>
  path
    .map((segment, index) =>
      typeof segment === "number" ? "[]" : index === 0 ? String(segment) : `.${String(segment)}`,
    )
    .join("");

const firstLine = (text: string) => (text.split("\n")[0] ?? text).slice(0, 160);

interface Leaf {
  readonly path: ReadonlyArray<PropertyKey>;
  readonly issue: SchemaIssue.Issue;
}

/** Every leaf issue with its path. A union reports the deepest member issues, not "matches no member". */
const leaves = (issue: SchemaIssue.Issue, path: ReadonlyArray<PropertyKey> = []): ReadonlyArray<Leaf> => {
  switch (issue._tag) {
    case "Pointer":
      return leaves(issue.issue, [...path, ...issue.path]);
    case "Composite":
      return issue.issues.flatMap((inner) => leaves(inner, path));
    case "Filter":
    case "Encoding":
      return leaves(issue.issue, path);
    case "AnyOf": {
      const inner = issue.issues.flatMap((member) => leaves(member, path));
      const deeper = inner.filter((leaf) => leaf.path.length > path.length);

      return deeper.length > 0 ? deeper : [{ path, issue }];
    }
    default:
      return [{ path, issue }];
  }
};

/** The JSON type found at a path, never the value. */
const kindAt = (body: unknown, path: ReadonlyArray<PropertyKey>): string => {
  let value: unknown = body;
  for (const segment of path) {
    if (typeof value !== "object" || value === null) return "nothing";
    value = (value as Record<PropertyKey, unknown>)[segment];
  }
  if (value === undefined) return "nothing";

  return value === null ? "null" : Array.isArray(value) ? "an array" : typeof value;
};

const describe = (issue: SchemaIssue.Issue, found: string) => {
  switch (issue._tag) {
    case "MissingKey":
      return "missing, but the spec requires it";
    case "UnexpectedKey":
      return "not in the spec";
    case "InvalidType":
    case "AnyOf":
      return `${firstLine(format(issue))}, got ${found}`;
    default:
      return firstLine(format(issue));
  }
};

const decode = (schema: Schema.Top, body: unknown, onExcessProperty: "ignore" | "error") =>
  Schema.decodeUnknownExit(schema as Schema.Decoder<unknown>)(body, { errors: "all", onExcessProperty });

const unique = <A>(values: ReadonlyArray<A>, key: (value: A) => string) => [
  ...new Map(values.map((value) => [key(value), value])).values(),
];

/** Check one recording against the spec. */
export const checkCassette = (cassette: Cassette): ContractResult => {
  const schema = responseSchema(cassette);
  if (!schema) {
    return {
      drift: [{ path: "", message: `status ${cassette.response.status} isn't declared for ${cassette.operationId}` }],
      undeclared: [],
    };
  }
  const body = cassette.response.body;

  const strict = decode(schema, body, "ignore");
  const drift = Exit.isFailure(strict)
    ? unique(
        strict.cause.reasons.flatMap((reason) =>
          reason._tag === "Fail" && Schema.isSchemaError(reason.error)
            ? leaves(reason.error.issue).map((leaf) => ({
                path: join(leaf.path),
                message: describe(leaf.issue, kindAt(body, leaf.path)),
              }))
            : [{ path: "", message: String(reason) }],
        ),
        (mismatch) => `${mismatch.path} ${mismatch.message}`,
      )
    : [];

  const excess = decode(schema, body, "error");
  const undeclared = Exit.isFailure(excess)
    ? [
        ...new Set(
          excess.cause.reasons.flatMap((reason) =>
            reason._tag === "Fail" && Schema.isSchemaError(reason.error)
              ? leaves(reason.error.issue)
                  .filter((leaf) => leaf.issue._tag === "UnexpectedKey")
                  .map((leaf) => join(leaf.path))
              : [],
          ),
        ),
      ].sort()
    : [];

  return { drift, undeclared };
};

/** A known mismatch, kept visible with the reason it's tolerated. */
export interface AllowedDrift {
  readonly command: string;
  readonly path: string;
  readonly reason: string;
}

/** Format drift for a failing test: one line per field, with the operation. */
export const describeDrift = (cassette: Cassette, drift: ReadonlyArray<Mismatch>) =>
  [
    `${cassette.command} (${cassette.operationId}, ${cassette.request.method} ${cassette.request.path} → ${cassette.response.status}) doesn't match the spec:`,
    ...drift.map((mismatch) => `  ${mismatch.path || "(body)"}: ${mismatch.message}`),
    "Fix the spec upstream, or add each field to packages/catalogue/test/drift-allowlist.json with a reason.",
  ].join("\n");
