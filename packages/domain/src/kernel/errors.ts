/** What reading a business object can fail with, besides the API's own failures. */
import { Data, Effect, Schema } from "effect";

/** The object doesn't exist, or the id names something that isn't one (a DNS script is left out). */
export class ObjectNotFound extends Data.TaggedError("ObjectNotFound")<{
  readonly object: string;
  readonly id: unknown;
  readonly reason?: string;
}> {
  override get message() {
    return `${this.object} ${String(this.id)} not found${this.reason ? `: ${this.reason}` : ""}`;
  }
}

/** The API answered 404: what was asked for isn't there. */
export const isNotFound = (error: { readonly _tag: string; readonly status?: unknown }) =>
  error._tag === "ApiRejected" && error.status === 404;

/** A 404 as `ObjectNotFound`: `read("apps.get", …).pipe(notFoundAs("App", id))`. */
export const notFoundAs =
  (object: string, id: unknown) =>
  <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.catchIf(isNotFound, () => Effect.fail(new ObjectNotFound({ object, id }))));

/**
 * The API's resources add up to a business object that breaks one of its
 * rules. That's drift between the API and our model, reported with the rule
 * that failed, never silently patched over.
 */
export class InvalidObject extends Data.TaggedError("InvalidObject")<{
  readonly object: string;
  readonly id: unknown;
  readonly issue: string;
}> {
  override get message() {
    return `${this.object} ${String(this.id)} doesn't fit the model: ${this.issue}`;
  }
  get hint() {
    return "The API returned something the CLI's model doesn't allow. Please report it.";
  }
}

/**
 * `encoded` decoded as the business object, or `InvalidObject` with the
 * first line of what didn't fit: what a mapping ends with.
 */
export const decodeObject =
  <S extends Schema.Top>(schema: S, object: string, id: unknown) =>
  (encoded: unknown) =>
    Schema.decodeUnknownEffect(schema as unknown as Schema.Decoder<S["Type"]>)(encoded).pipe(
      Effect.mapError((error) => new InvalidObject({ object, id, issue: error.message.split("\n")[0] ?? "" })),
    );

/**
 * A change that needed several API calls stopped part-way. What was done
 * stays done (nothing is rolled back behind your back), and `completed`
 * says exactly what exists now, so nothing is orphaned silently.
 */
export class Incomplete extends Data.TaggedError("Incomplete")<{
  readonly step: string;
  readonly reason: string;
  readonly completed: Readonly<Record<string, unknown>>;
  /**
   * The id of the object a create made before it stopped, so a caller can
   * keep it (deploy writes it to bunny.jsonc) and finish the rest later.
   */
  readonly made?: string | number;
  /** What to do about it, when running it again picks up where it stopped. */
  readonly advice?: string;
}> {
  override get message() {
    return `${this.step} failed: ${this.reason}`;
  }
  get hint() {
    if (this.advice !== undefined) return this.advice;
    const done = Object.keys(this.completed);
    return done.length > 0
      ? `Already done: ${done.join(", ")}. Finish the rest by hand, or remove what was created.`
      : "Nothing was left behind. Try again.";
  }
}

/**
 * A failure part-way as `Incomplete`, saying what's done (copied when it
 * fails): `step.pipe(Effect.mapError(stoppedAt("Publishing", { code: "uploaded" })))`.
 */
export const stoppedAt =
  (step: string, completed: Readonly<Record<string, unknown>>, made?: string | number) =>
  (error: { readonly message: string }) =>
    new Incomplete({
      step,
      reason: error.message,
      completed: { ...completed },
      ...(made !== undefined ? { made } : {}),
    });

/**
 * Something that stops a deploy: a plan that can't be made, or a change that
 * failed. `resource` is the bunny.jsonc entry it's about (`storage.assets`).
 */
export class DeployError extends Data.TaggedError("DeployError")<{
  readonly resource: string;
  readonly message: string;
}> {}
