import {
  type ApiFailure,
  type CredentialFailure,
  describeCause,
  ProfileNotFound,
  withheldNames,
} from "@bunny.net/effect-kit/api";
import type { ErrorTable } from "./define-effect-command.ts";
import type { LegacyFailure } from "./legacy.ts";

/** The failures every family on the Effect bridge shares: no credential, an API failure, and what the old stack throws. */
export type SharedFailure = CredentialFailure | ApiFailure | LegacyFailure;

/**
 * How those failures read, for every family. A family's table spreads this
 * one and adds its own entries.
 *
 * No message here quotes a cause: a decode failure quotes the response it
 * failed on. Two things are taken from one, both safe by construction: the
 * system's code for an unreachable API, and, as the `detail` printed under
 * `--verbose` only, the kit's description of a drifted answer (by field,
 * never by value) and of a failed connection.
 *
 * `withhold` is the family's list of property names it keeps out of a
 * `--verbose` body besides the secret-named ones, the same it gives the
 * edge: the body of an answer under an undeclared status is part of that
 * `detail`.
 */
export const sharedErrorsFor = (
  withhold: ReadonlyArray<string>,
): ErrorTable<SharedFailure> => {
  const withheld = withheldNames(withhold);
  return {
    NotLoggedIn: {
      message: "Not logged in.",
      hint: 'Run "bunny login" to authenticate.',
    },
    ProfileNotFound: (failure) => ({
      message: `Profile "${failure.profile}" not found.`,
      hint: 'Run "bunny config profile list" to see your profiles.',
    }),
    ApiRejected: (failure) => ({
      message: failure.message,
      status: failure.status,
      ...(failure.field === undefined ? {} : { field: failure.field }),
      ...(failure.validationErrors === undefined
        ? {}
        : { validationErrors: failure.validationErrors }),
    }),
    ApiDrift: (failure) => ({
      message: `The API answered ${failure.operation} with HTTP ${failure.status} in a form this version of the CLI does not expect.`,
      hint: "Check for a newer version of the CLI. --verbose names the fields that do not fit.",
      detail: describeCause(failure, withheld),
    }),
    ApiGarbled: (failure) => ({
      // A body sent as JSON that does not parse is the API's own answer, cut or broken: none of it is shown, since any of it may be a secret.
      message: /json/i.test(failure.contentType)
        ? `API returned a ${failure.status} response that is not valid JSON.`
        : `API returned a non-JSON ${failure.status} response (content-type: ${failure.contentType || "unset"}). ` +
          "This usually means an intermediate proxy or CDN is intercepting the request. " +
          `Body starts with: ${failure.excerpt}`,
      status: failure.status,
    }),
    // A thrown exception on the old stack, which exits 2; the exit code stays.
    ApiUnreachable: (failure) => ({
      message: `Could not reach the bunny.net API (${failure.operation})${
        failure.code === undefined ? "" : `: ${failure.code}`
      }.`,
      detail: describeCause(failure, withheld),
      unexpected: true,
    }),
    ApiInputRejected: (failure) => ({
      message: `The request for ${failure.operation} is not valid: ${
        failure.paths.filter((path) => path !== "").join(", ") || "its input"
      } does not fit what the API accepts.`,
    }),
    LegacyFailure: (failure) => ({
      message: failure.message,
      ...(failure.hint === undefined ? {} : { hint: failure.hint }),
      ...(failure.status === undefined ? {} : { status: failure.status }),
      ...(failure.field === undefined ? {} : { field: failure.field }),
      ...(failure.validationErrors === undefined
        ? {}
        : { validationErrors: failure.validationErrors }),
    }),
  };
};

/**
 * The kit's failure of a profile that does not exist, for a command that
 * learned it some other way than by asking for the credential and words it
 * as every command does. A command may not import the kit's `api` entry,
 * so it is made here.
 */
export const profileNotFound = (profile: string): ProfileNotFound =>
  new ProfileNotFound({ profile });

/** The table of a family that withholds nothing. */
export const sharedErrors: ErrorTable<SharedFailure> = sharedErrorsFor([]);

/**
 * A failure described for a `--verbose` line, for a command that goes on
 * in spite of it and wants to say what it was. It is the kit's own
 * description: for an answer that does not decode, the operation, the
 * status and the fields that do not fit, never a value; for a refusal,
 * the API's own message; for a failure with nothing to add, its name.
 */
export const failureDetail = (failure: unknown): string =>
  describeCause(failure).replace(/:\s*$/, "");
