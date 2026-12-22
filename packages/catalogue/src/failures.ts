/**
 * What running a command can fail with, and how each failure reads.
 *
 * The generated clients fail in many ways (a typed error status, a status
 * the spec doesn't list, a body that doesn't decode, a dropped connection).
 * `execute` folds them into five kinds, so the CLI, the MCP server and the
 * resources engine decide exit codes and wording once:
 *
 * | Failure            | When                                                      |
 * | ------------------ | --------------------------------------------------------- |
 * | `ApiRejected`      | The API answered with an error status                     |
 * | `ApiDrift`         | A success the spec doesn't describe (status or body)      |
 * | `ApiGarbled`       | An answer that isn't the JSON it should be                |
 * | `ApiUnreachable`   | No answer at all: DNS, TLS, a dropped connection          |
 * | `ApiInputRejected` | The input doesn't fit the operation; nothing was sent     |
 *
 * `present` turns any failure into the one error document every front end
 * prints: `{ error, hint, status, field, validationErrors }`. Nothing in it
 * is built from a request or response body except the API's own message, so
 * it never echoes a secret back.
 */
import type {
  BunnyClientError,
  BunnyCredentialsError,
  BunnyDecodeError,
  BunnyInputError,
  BunnyResponseError,
  BunnyUnexpectedStatusError,
} from "@bunny.net/api-client-effect-v4-runtime";
import { Data } from "effect";
import type { HttpClientError } from "effect/http";

/** The API answered with an error status. `reason` is its own explanation, when the body has one. */
export class ApiRejected extends Data.TaggedError("ApiRejected")<{
  readonly operation: string;
  readonly status: number;
  readonly reason?: string;
  readonly field?: string;
  readonly validationErrors?: Readonly<Record<string, ReadonlyArray<string>>>;
  /** The raw error body, for `--verbose` and agents. Can echo the request: never put it in a message. */
  readonly body?: unknown;
}> {
  override get message() {
    return `HTTP ${this.status} from ${this.operation}${this.reason ? `: ${this.reason}` : ""}`;
  }
}

/** A success the spec doesn't describe: an undeclared status, or a body its schema rejects. */
export class ApiDrift extends Data.TaggedError("ApiDrift")<{
  readonly operation: string;
  readonly status: number;
  /** Which part didn't match, from field paths only (never the value found). */
  readonly detail?: string;
}> {
  override get message() {
    return `${this.operation} answered ${this.status} in a shape the API spec doesn't describe`;
  }
}

/** An answer that isn't JSON where JSON was due, such as a proxy's error page. */
export class ApiGarbled extends Data.TaggedError("ApiGarbled")<{
  readonly operation: string;
  readonly status?: number;
}> {
  override get message() {
    return `${this.operation} answered${this.status ? ` ${this.status}` : ""} with something that isn't JSON`;
  }
}

/** No answer: the request never completed. */
export class ApiUnreachable extends Data.TaggedError("ApiUnreachable")<{
  readonly operation: string;
  readonly reason: string;
}> {
  override get message() {
    return `Couldn't reach the bunny.net API (${this.reason})`;
  }
}

/** The input doesn't fit the operation, so nothing was sent. */
export class ApiInputRejected extends Data.TaggedError("ApiInputRejected")<{
  readonly operation: string;
  readonly detail: string;
}> {
  override get message() {
    return `Invalid input for ${this.operation}: ${this.detail}`;
  }
}

/** No API key could be found. */
export class NotLoggedIn extends Data.TaggedError("NotLoggedIn")<{
  readonly operation?: string;
}> {
  override get message() {
    return "No bunny.net API key found";
  }
}

export type ApiFailure = ApiRejected | ApiDrift | ApiGarbled | ApiUnreachable | ApiInputRejected | NotLoggedIn;

/** The error document every front end prints for a failure. */
export interface ErrorDocument {
  readonly error: string;
  readonly hint?: string;
  readonly status?: number;
  readonly field?: string;
  readonly validationErrors?: Readonly<Record<string, ReadonlyArray<string>>>;
  /** What a change that stopped part-way already made. */
  readonly completed?: unknown;
}

/** A failure as people and agents see it. `unexpected` failures exit 2, the rest exit 1. */
export interface Presentation {
  readonly document: ErrorDocument;
  readonly unexpected: boolean;
  /** A line for `--verbose` only. */
  readonly detail?: string;
}

/** Bunny's error bodies: core's `{ ErrorKey, Field, Message }` and problem details `{ title, detail, errors }`. */
const readErrorBody = (body: unknown) => {
  if (typeof body !== "object" || body === null) {
    return { reason: typeof body === "string" && body.length < 200 && !body.includes("<") ? body : undefined };
  }
  const fields = body as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined);
  const errors = fields.errors;
  // `{ "Name": ["…"] }` (ASP.NET), or `[{ "field": "name", "message": "…" }]` (Magic Containers).
  const validationErrors = Array.isArray(errors)
    ? errors.reduce<Record<string, Array<string>>>((all, entry) => {
        const item = (entry ?? {}) as Record<string, unknown>;
        const key = text(item.field) ?? text(item.Field) ?? "";
        const message = text(item.message) ?? text(item.Message);
        if (message) all[key] = [...(all[key] ?? []), message];
        return all;
      }, {})
    : typeof errors === "object" && errors !== null
      ? Object.fromEntries(
          Object.entries(errors as Record<string, unknown>).map(([key, value]) => [
            key,
            (Array.isArray(value) ? value : [value]).map(String),
          ]),
        )
      : undefined;
  const field = text(fields.Field) ?? text(fields.field);

  return {
    reason: text(fields.Message) ?? text(fields.message) ?? text(fields.detail) ?? text(fields.title),
    ...(field ? { field } : {}),
    ...(validationErrors && Object.keys(validationErrors).length > 0 ? { validationErrors } : {}),
  };
};

/**
 * Each issue Schema reports, as `<path>: <issue>` (`body.autoScaling: missing`),
 * or the path alone. Schema writes an issue's text, then
 * `  at ["body"]["autoScaling"]` under it. The text can quote the value found,
 * so an answer's drift gets paths only; input is the caller's own.
 */
export const pathsOf = (cause: { readonly message: string }, withIssues = false) => {
  const issues: Array<string> = [];
  let pending: Array<string> = [];
  for (const line of cause.message.split("\n")) {
    const at = line.match(/^\s*at ((?:\[[^\]]+\])+)\s*$/);
    if (!at) {
      if (line.trim()) pending.push(line.trim());
      continue;
    }
    const path = [...at[1].matchAll(/\[([^\]]+)\]/g)].map((segment) => segment[1].replace(/^"(.*)"$/, "$1")).join(".");
    const text = pending.join(" ").replace(/^Missing key$/, "missing");
    const issue = text.length > 80 ? `${text.slice(0, 79)}…` : text;
    issues.push(withIssues && issue ? `${path}: ${issue}` : path);
    pending = [];
  }
  const unique = [...new Set(issues)];
  return unique.length > 0
    ? unique.slice(0, 5).join("; ") + (unique.length > 5 ? `; and ${unique.length - 5} more` : "")
    : undefined;
};

const rejected = (operation: string, status: number, body: unknown) =>
  new ApiRejected({ operation, status, body, ...readErrorBody(body) });

type ClientFailure =
  | BunnyClientError
  | BunnyResponseError<{ readonly status: number; readonly value: unknown }>
  | BunnyInputError
  | BunnyCredentialsError
  | BunnyDecodeError
  | BunnyUnexpectedStatusError
  | HttpClientError.HttpClientError;

/** The most specific reason a request didn't complete: `ECONNREFUSED`, `fetch failed`, a timeout. */
const transportReason = (reason: {
  readonly _tag: string;
  readonly description?: string;
  readonly cause?: unknown;
}) => {
  const cause = reason.cause as
    | { readonly message?: unknown; readonly cause?: { readonly code?: unknown } }
    | undefined;
  const code = cause?.cause?.code;

  return typeof code === "string"
    ? code
    : (reason.description ?? (typeof cause?.message === "string" ? cause.message : reason._tag));
};

/** Fold anything a generated client fails with into an `ApiFailure`. */
export const toApiFailure = (error: ClientFailure, operation: string): ApiFailure => {
  switch (error._tag) {
    case "BunnyResponseError":
      return rejected(error.operation, error.response.status, error.response.value);
    case "BunnyUnexpectedStatusError":
      return error.status >= 400
        ? rejected(error.operation, error.status, error.body)
        : new ApiDrift({ operation: error.operation, status: error.status, detail: "status not in the spec" });
    case "BunnyDecodeError":
      return new ApiDrift({ operation: error.operation, status: error.status, detail: pathsOf(error.cause) });
    case "BunnyInputError":
      return new ApiInputRejected({
        operation: error.operation,
        detail: pathsOf(error.cause, true) ?? "doesn't match the schema",
      });
    case "BunnyCredentialsError":
      return new NotLoggedIn({ operation: error.operation });
    case "HttpClientError": {
      const reason = error.reason;
      if (reason._tag === "DecodeError" || reason._tag === "EmptyBodyError") {
        return new ApiGarbled({ operation, status: "response" in reason ? reason.response.status : undefined });
      }
      if (reason._tag === "StatusCodeError") return rejected(operation, reason.response.status, undefined);

      return new ApiUnreachable({ operation, reason: transportReason(reason) });
    }
    default:
      // Not a client failure (a test double, a hand-written call): pass it on untouched.
      return error as unknown as ApiFailure;
  }
};

const credentialHint = "Check the API key: `--profile`, `--api-key` or BUNNYNET_API_KEY. Find it under Account → API.";

/** How each failure reads. One place, so the CLI and MCP say the same thing. */
export const present = (failure: { readonly _tag: string; readonly message: string }): Presentation => {
  const tagged = failure as ApiFailure | { readonly _tag: "other"; readonly message: string };
  switch (tagged._tag) {
    case "ApiRejected":
      return {
        document: {
          error: tagged.message,
          status: tagged.status,
          ...(tagged.status === 401 || tagged.status === 403 ? { hint: credentialHint } : {}),
          ...(tagged.field ? { field: tagged.field } : {}),
          ...(tagged.validationErrors ? { validationErrors: tagged.validationErrors } : {}),
        },
        unexpected: false,
      };
    case "ApiDrift":
      return {
        document: {
          error: tagged.message,
          status: tagged.status,
          hint: "The request may still have worked. Check before retrying, and report the mismatch.",
        },
        unexpected: false,
        detail: tagged.detail,
      };
    case "ApiGarbled":
      return {
        document: {
          error: tagged.message,
          ...(tagged.status ? { status: tagged.status } : {}),
          hint:
            tagged.status !== undefined && tagged.status < 300
              ? "Often a proxy or outage page. A change may still have worked: check before trying again."
              : "Often a proxy or outage page. Try again shortly.",
        },
        unexpected: false,
      };
    case "ApiUnreachable":
      return {
        document: {
          error: tagged.message,
          hint: tagged.reason.startsWith("timed out")
            ? "The API took too long to answer. A change may still have worked: check before trying again, or allow longer with --timeout <seconds> (0 for no limit)."
            : "Check your connection, or BUNNYNET_API_URL if you set it.",
        },
        unexpected: true,
      };
    case "ApiInputRejected":
      return { document: { error: tagged.message }, unexpected: false };
    case "NotLoggedIn":
      return {
        document: {
          error: tagged.message,
          hint: "Run `bunny login`, set BUNNYNET_API_KEY, or pass --api-key.",
        },
        unexpected: false,
      };
    default: {
      const extra = failure as { readonly hint?: unknown; readonly field?: unknown; readonly completed?: unknown };
      return {
        document: {
          error: failure.message,
          ...(typeof extra.hint === "string" ? { hint: extra.hint } : {}),
          ...(typeof extra.field === "string" ? { field: extra.field } : {}),
          // What a part-way change already made, so nothing is orphaned silently.
          ...(typeof extra.completed === "object" && extra.completed !== null ? { completed: extra.completed } : {}),
        },
        unexpected: false,
      };
    }
  }
};

/** The HTTP status of a failure, when it has one. */
export const statusOf = (failure: { readonly _tag: string }) =>
  failure._tag === "ApiRejected" || failure._tag === "ApiDrift" ? (failure as ApiRejected).status : undefined;
