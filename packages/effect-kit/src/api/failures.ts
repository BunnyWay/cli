import { Data } from "effect";

/** No credential is configured, so no request was sent. */
export class NotLoggedIn extends Data.TaggedError("NotLoggedIn") {}

/** The named profile is not in the configuration, so there is no credential to use. No request was sent. */
export class ProfileNotFound extends Data.TaggedError("ProfileNotFound")<{
  readonly profile: string;
}> {}

/** Why an account credential could not be had, before any request. */
export type CredentialFailure = NotLoggedIn | ProfileNotFound;

export interface ApiValidationError {
  readonly field?: string;
  readonly message: string;
}

/**
 * The API refused the request: an error status. `message` is the API's own
 * when its body is one of Bunny's error shapes, else a default for the
 * status.
 */
export class ApiRejected extends Data.TaggedError("ApiRejected")<{
  readonly operation: string;
  readonly status: number;
  readonly message: string;
  readonly field?: string;
  readonly validationErrors?: ReadonlyArray<ApiValidationError>;
}> {}

/**
 * The API answered with success, but not the success the spec describes: a
 * body the schema rejects, or a success status the spec does not declare.
 * A write that ends here has usually happened, but not always: a proxy
 * answers 200 with a page of its own for a request that never arrived.
 *
 * `cause` quotes the response and is never shown as it is: see
 * `describeCause`.
 */
export class ApiDrift extends Data.TaggedError("ApiDrift")<{
  readonly operation: string;
  readonly status: number;
  readonly cause: unknown;
}> {}

/**
 * What stands as a drift's `cause` once `withoutAnswerBodies` has been
 * applied: the description of the cause it replaces, built from the
 * operation, the status and field paths, and nothing else of it. The
 * answer itself is gone: no description and no inspection of the failure
 * can quote it afterwards.
 */
export class AnswerWithheld extends Data.TaggedClass("AnswerWithheld")<{
  readonly description: string;
}> {}

/**
 * The answer was not JSON where JSON was due, on any status: usually a
 * proxy's page. `excerpt` is the start of the body, capped and redacted.
 */
export class ApiGarbled extends Data.TaggedError("ApiGarbled")<{
  readonly operation: string;
  readonly status: number;
  readonly contentType: string;
  readonly excerpt: string;
}> {}

/**
 * No answer arrived: the connection failed, was refused or was cut.
 *
 * `code` is the system's name for why (`ECONNREFUSED`, `ENOTFOUND`), when
 * the transport gave one: a fixed word, safe to print. `cause` is what the
 * transport failed with, for `--verbose`, through `describeCause`.
 */
export class ApiUnreachable extends Data.TaggedError("ApiUnreachable")<{
  readonly operation: string;
  readonly code?: string;
  readonly cause?: unknown;
}> {}

/**
 * The request was refused before it was sent, because its input does not
 * fit the operation. `paths` names the offending fields and never their
 * values, which may be a secret.
 */
export class ApiInputRejected extends Data.TaggedError("ApiInputRejected")<{
  readonly operation: string;
  readonly paths: ReadonlyArray<string>;
}> {}

/** Every way a call to a Bunny API fails, once a credential exists. */
export type ApiFailure =
  | ApiRejected
  | ApiDrift
  | ApiGarbled
  | ApiUnreachable
  | ApiInputRejected;

/**
 * How a port that reaches an account can fail without its domain having a
 * name for it: no credential, or the API failing. A use case does not look
 * inside one; a refusal it reacts to has a domain error.
 */
export type RemoteFailure = ApiFailure | CredentialFailure;
