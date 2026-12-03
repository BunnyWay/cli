import type {
  BunnyClientError,
  BunnyResponseError,
} from "@bunny.net/api-client-effect-runtime";
import { Effect, Schema } from "effect";
import { fieldProblems } from "./describe.ts";
import {
  ApiDrift,
  type ApiFailure,
  ApiGarbled,
  ApiInputRejected,
  ApiRejected,
  ApiUnreachable,
  type ApiValidationError,
} from "./failures.ts";
import { isGarbledBody } from "./transport.ts";

/** Everything a generated operation fails with. Matched on `_tag`: two copies of the runtime make `instanceof` false. */
export type ClientFailure = BunnyClientError | BunnyResponseError;

const DEFAULT_MESSAGES: Readonly<Record<number, string>> = {
  401: "Unauthorized. Check your API key.",
  403: "Forbidden. You don't have permission for this action.",
  404: "Not found.",
  409: "Conflict. The resource already exists or is in use.",
  500: "Internal server error.",
};

const defaultMessage = (status: number): string =>
  DEFAULT_MESSAGES[status] ?? `API request failed (${status}).`;

const property = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null && name in value
    ? Reflect.get(value, name)
    : undefined;

const nonEmptyString = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

const validationErrorsOf = (
  errors: unknown,
): ReadonlyArray<ApiValidationError> | undefined => {
  if (!Array.isArray(errors)) return undefined;
  const found = errors.flatMap((entry: unknown): ApiValidationError[] => {
    const message = nonEmptyString(property(entry, "message"));
    if (message === undefined) return [];
    const field = nonEmptyString(property(entry, "field"));
    return [field === undefined ? { message } : { field, message }];
  });
  return found.length === 0 ? undefined : found;
};

interface BodyMessage {
  readonly message: string;
  readonly field?: string;
  readonly validationErrors?: ReadonlyArray<ApiValidationError>;
}

/**
 * What an error body says, when it is one of the shapes Bunny's APIs use:
 * RFC 7807 (`detail` or `title`, with `errors`), `Message` with `Field`, or
 * a bare `message`. In that order, as the old stack reads them.
 */
const messageOf = (body: unknown): BodyMessage | undefined => {
  const problem =
    nonEmptyString(property(body, "detail")) ??
    nonEmptyString(property(body, "title"));
  if (problem !== undefined) {
    const validationErrors = validationErrorsOf(property(body, "errors"));
    return validationErrors === undefined
      ? { message: problem }
      : { message: problem, validationErrors };
  }
  const message = nonEmptyString(property(body, "Message"));
  if (message !== undefined) {
    const field = nonEmptyString(property(body, "Field"));
    return field === undefined ? { message } : { message, field };
  }
  const bare = nonEmptyString(property(body, "message"));
  return bare === undefined ? undefined : { message: bare };
};

const rejected = (operation: string, status: number, body: unknown) =>
  new ApiRejected({
    operation,
    status,
    ...(messageOf(body) ?? { message: defaultMessage(status) }),
  });

// A redirect is followed by the transport, so a 3xx seen here is an answer nobody acted on: not a success.
const isSuccess = (status: number): boolean => status >= 200 && status < 300;

/** A request, named the way a failure with no operation can still name it. */
const requestLine = (request: unknown): string => {
  const method = nonEmptyString(property(request, "method")) ?? "request";
  const url = nonEmptyString(property(request, "url"));
  if (url === undefined) return method;
  try {
    return `${method} ${new URL(url).pathname}`;
  } catch {
    return method;
  }
};

/** The system's name for a failed connection, when the cause or what it wraps carries one. A fixed word, never text. */
const codeOf = (cause: unknown, depth = 0): string | undefined => {
  const code = property(cause, "code");
  if (typeof code === "string" && /^[A-Z][A-Z0-9_]{2,40}$/.test(code)) {
    return code;
  }
  const inner = property(cause, "cause");
  return inner === undefined || depth > 3
    ? undefined
    : codeOf(inner, depth + 1);
};

const unreachable = (request: unknown, cause: unknown): ApiUnreachable => {
  const code = codeOf(cause);
  return new ApiUnreachable({
    operation: requestLine(request),
    ...(code === undefined ? {} : { code }),
    cause,
  });
};

/**
 * One failure of a generated operation as the failure a use case sees.
 *
 * Three cases are easy to get wrong, and each has a test:
 * - a success status the spec does not declare is drift, not a rejection:
 *   the write has happened;
 * - a body that fails to decode on an error status is still a rejection;
 * - an error status the spec does not declare, carrying one of Bunny's
 *   error bodies, is a rejection with that body's message.
 */
export const toApiFailure = (failure: ClientFailure): ApiFailure => {
  switch (failure._tag) {
    case "BunnyInputError":
      return new ApiInputRejected({
        operation: failure.operation,
        paths: fieldProblems(failure.cause).map((problem) => problem.path),
      });
    case "BunnyResponseError":
      return rejected(
        failure.operation,
        failure.response.status,
        failure.response.value,
      );
    case "BunnyDecodeError":
      return isSuccess(failure.status)
        ? new ApiDrift({
            operation: failure.operation,
            status: failure.status,
            cause: failure,
          })
        : rejected(failure.operation, failure.status, undefined);
    case "BunnyUnexpectedStatusError":
      return isSuccess(failure.status)
        ? new ApiDrift({
            operation: failure.operation,
            status: failure.status,
            cause: failure,
          })
        : rejected(failure.operation, failure.status, failure.body);
    case "RequestError":
      return unreachable(failure.request, failure.cause);
    case "ResponseError":
      return isGarbledBody(failure.cause)
        ? new ApiGarbled({
            operation: requestLine(failure.request),
            status: failure.response.status,
            contentType: failure.cause.contentType,
            excerpt: failure.cause.excerpt,
          })
        : unreachable(failure.request, failure.cause);
  }
};

/** Run a generated operation with its failures mapped to the kit's. */
export const withApiFailures = <A, R>(
  effect: Effect.Effect<A, ClientFailure, R>,
): Effect.Effect<A, ApiFailure, R> => Effect.mapError(effect, toApiFailure);

/**
 * Read an answer a client accepted as the value an adapter needs, or fail
 * with drift. A generated schema marks most fields optional; an adapter
 * states with its own schema what its model cannot do without. The spec
 * allows an answer that lacks it; for that adapter it is drift all the
 * same, since it cannot be read as what was asked for.
 */
export const readAnswer =
  <A, I>(schema: Schema.Schema<A, I>, operation: string, status: number) =>
  (answer: unknown): Effect.Effect<A, ApiDrift> =>
    Effect.mapError(
      Schema.decodeUnknown(schema)(answer),
      (cause) => new ApiDrift({ operation, status, cause }),
    );
