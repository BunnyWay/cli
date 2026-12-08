import { Effect, Option } from "effect";

/**
 * Whether an answer the client did not accept is the API saying yes in its
 * own way: a 2xx of a status the spec does not declare, whose body is JSON
 * or empty, or a 2xx of a declared status whose body, JSON or absent, is
 * not what the spec describes.
 *
 * A body that is text is not the API's yes: a proxy's page, or JSON cut
 * short, says nothing about the write. Under an undeclared status the client
 * hands such a body over as text and it stays a drift, refused here; under a
 * declared status that carries JSON, a body that does not parse never gets
 * this far, since the kit reports it as a garbled answer.
 */
const isUndeclaredSuccess = (failure: { readonly _tag: string }): boolean => {
  if (failure._tag !== "ApiDrift") return false;
  if (!("status" in failure) || typeof failure.status !== "number") {
    return false;
  }
  if (failure.status < 200 || failure.status >= 300) return false;
  const cause: unknown = "cause" in failure ? failure.cause : undefined;
  if (typeof cause !== "object" || cause === null || !("_tag" in cause)) {
    return false;
  }
  // A declared status whose body, parsed or absent, does not fit its schema.
  if (cause._tag === "BunnyDecodeError") return true;
  return (
    cause._tag === "BunnyUnexpectedStatusError" &&
    "body" in cause &&
    typeof cause.body !== "string"
  );
};

/**
 * The body the API sent with a 2xx of a status the spec does not declare,
 * when it is JSON: what an adapter reads in place of the declared answer,
 * for a write whose answer it needs (a creation's, which holds the new
 * id). None for any other failure, and for a body that is text.
 *
 * It hands the body over undecoded: the caller reads it with its own
 * schema, and fails with a drift of its own when it does not fit.
 */
export const undeclaredSuccessBody = (failure: {
  readonly _tag: string;
}): Option.Option<unknown> => {
  if (!isUndeclaredSuccess(failure)) return Option.none();
  const cause: unknown = "cause" in failure ? failure.cause : undefined;
  return typeof cause === "object" &&
    cause !== null &&
    "_tag" in cause &&
    cause._tag === "BunnyUnexpectedStatusError" &&
    "body" in cause
    ? Option.some(cause.body)
    : Option.none();
};

/**
 * A write whose answer is not read is done on any 2xx the API sends. The
 * generated operations declare one success status each (204 for a delete),
 * and the runtime reports another as an answer it does not expect; but the
 * write has happened by then, and reporting a failure would send the person
 * to do it again. Recorded on staging and on production: 204. The same
 * holds for a body the client decodes and does not need: an upsert answers
 * 200 with the entry it created, and nothing here reads it.
 *
 * It names no API and no model: every family's adapters use it for a write
 * whose answer they do not read.
 *
 * This file is the one place an adapter looks inside a drift's cause: here
 * only at the kind of its body, and in `undeclaredSuccessBody` to hand a
 * JSON body over. A 2xx that carries text is left a failure, since a proxy
 * answers 200 with a page for a request that never reached the API.
 */
export const doneOnAnySuccess = <E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<unknown, E, R>,
): Effect.Effect<void, E, R> =>
  Effect.asVoid(Effect.catchIf(effect, isUndeclaredSuccess, () => Effect.void));
