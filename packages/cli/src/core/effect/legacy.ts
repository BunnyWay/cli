import { Data, Effect, Option } from "effect";

export interface LegacyValidationError {
  readonly field?: string;
  readonly message?: string;
}

/**
 * A `UserError` or `ApiError` thrown by code still on the old stack, kept
 * whole so it is presented exactly as that code would have presented it.
 */
export class LegacyFailure extends Data.TaggedError("LegacyFailure")<{
  readonly message: string;
  readonly hint?: string;
  readonly status?: number;
  readonly field?: string;
  readonly validationErrors?: ReadonlyArray<LegacyValidationError>;
}> {}

interface ThrownUserError {
  readonly isUserError: true;
  readonly message: string;
  readonly hint?: unknown;
  readonly status?: unknown;
  readonly field?: unknown;
  readonly validationErrors?: unknown;
}

// By shape, as `defineCommand` reads it: two copies of the error classes make `instanceof` false.
const isThrownUserError = (thrown: unknown): thrown is ThrownUserError =>
  typeof thrown === "object" &&
  thrown !== null &&
  "isUserError" in thrown &&
  thrown.isUserError === true &&
  "message" in thrown &&
  typeof thrown.message === "string";

const stringProperty = (value: unknown, name: string): string | undefined => {
  if (typeof value !== "object" || value === null || !(name in value)) {
    return undefined;
  }
  const property: unknown = Reflect.get(value, name);
  return typeof property === "string" ? property : undefined;
};

const validationErrorsOf = (
  value: unknown,
): ReadonlyArray<LegacyValidationError> | undefined => {
  if (!Array.isArray(value)) return undefined;
  return value.map((entry: unknown) => {
    const field = stringProperty(entry, "field");
    const message = stringProperty(entry, "message");
    return {
      ...(field === undefined ? {} : { field }),
      ...(message === undefined ? {} : { message }),
    };
  });
};

const toLegacyFailure = (thrown: ThrownUserError): LegacyFailure => {
  const validationErrors = validationErrorsOf(thrown.validationErrors);
  return new LegacyFailure({
    message: thrown.message,
    ...(typeof thrown.hint === "string" ? { hint: thrown.hint } : {}),
    ...(typeof thrown.status === "number" ? { status: thrown.status } : {}),
    ...(typeof thrown.field === "string" ? { field: thrown.field } : {}),
    ...(validationErrors === undefined ? {} : { validationErrors }),
  });
};

/**
 * What code on the old stack threw, when it is a `UserError` or an
 * `ApiError`. For a caller that types the rest of what that code throws
 * itself, where `fromLegacy` would make a defect of it.
 */
export const legacyFailureFrom = (
  thrown: unknown,
): Option.Option<LegacyFailure> =>
  isThrownUserError(thrown)
    ? Option.some(toLegacyFailure(thrown))
    : Option.none();

/**
 * Run code from the old promise stack inside an effect. What it throws as a
 * `UserError` or an `ApiError` becomes a `LegacyFailure`; anything else is a
 * defect, as on the old stack.
 *
 * It takes a function, not a promise: a promise would start the old code
 * when the effect is built, before it runs, and only once under a retry.
 */
export const fromLegacy = <A>(
  run: () => A | Promise<A>,
): Effect.Effect<A, LegacyFailure> =>
  Effect.tryPromise({
    try: async () => run(),
    catch: (thrown) => thrown,
  }).pipe(
    Effect.catchAll((thrown) =>
      Option.match(legacyFailureFrom(thrown), {
        onSome: (failure) => Effect.fail(failure),
        onNone: () => Effect.die(thrown),
      }),
    ),
  );
