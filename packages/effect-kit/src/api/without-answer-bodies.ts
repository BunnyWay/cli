import { Effect } from "effect";
import { describeKnownCause } from "./describe.ts";
import { AnswerWithheld, ApiDrift, ApiGarbled } from "./failures.ts";

/** One failure with what it holds of an answer's body taken out. Any other failure is handed back as it is. */
const withheld = <E>(failure: E): E | ApiDrift | ApiGarbled => {
  if (failure instanceof ApiGarbled) {
    return new ApiGarbled({
      operation: failure.operation,
      status: failure.status,
      contentType: failure.contentType,
      excerpt: "",
    });
  }
  if (failure instanceof ApiDrift) {
    if (failure.cause instanceof AnswerWithheld) return failure;
    return new ApiDrift({
      operation: failure.operation,
      status: failure.status,
      cause: new AnswerWithheld({
        // The description nobody has to ask for: the operation, the status and field paths, never a body.
        description:
          describeKnownCause(failure) ??
          `${failure.operation}: the HTTP ${failure.status} answer is not shown`,
      }),
    });
  }
  return failure;
};

/**
 * Run an operation so that no failure of it holds its answer's body: the
 * companion of `untracedBodies`, for the same operations. An adapter
 * applies it last, after `withApiFailures` and after `doneOnAnySuccess` or
 * `undeclaredSuccessBody`, which read what this removes.
 *
 * Two failures quote an answer, and each is replaced by one that does not:
 *
 * - `ApiDrift` keeps the client's failure as its `cause`: under a status
 *   the spec does not declare that is the whole body, which
 *   `describeCause` prints, and for an answer that does not decode it is
 *   the values found. The cause becomes an `AnswerWithheld` holding the
 *   description `describeKnownCause` gives of it, so `describeCause` and
 *   `describeKnownCause` then say the same thing and the body is in
 *   neither, nor in the failure.
 * - `ApiGarbled` keeps the start of a body that is not JSON: its `excerpt`
 *   becomes empty.
 *
 * What stays: the operation, the status, the content type, and for an
 * answer that does not decode the path of each field that does not fit
 * and what the schema expected there. A path can hold a key of the answer
 * (a record's key, a refused extra property), never a value.
 *
 * `ApiRejected` is left as it is: its message, field and validation errors
 * are the API's refusal, read from one of its error shapes, and the rest
 * of an error body was never kept. `ApiUnreachable` is left too: no
 * answer's body is in it.
 */
export const withoutAnswerBodies = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | ApiDrift | ApiGarbled, R> =>
  Effect.mapError(effect, withheld);
