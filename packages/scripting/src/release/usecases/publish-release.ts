import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Effect, Option } from "effect";
import type { ScriptId, ScriptNotFound } from "../../script/domain/script.ts";
import {
  type PublishableRelease,
  publishable,
  ReleaseNotFound,
  type ReleaseNotPublishable,
  type ReleaseSearchIncomplete,
  releaseIdFrom,
} from "../domain/release.ts";
import { ReleaseRepository } from "../ports/release-repository.ts";

/**
 * The release a number means for a script, as something to publish. A
 * number that no release can have (zero, a negative, a fraction) is not
 * found, and the history is not searched for it.
 */
export const findPublishable = (
  script: ScriptId,
  given: number,
): Effect.Effect<
  PublishableRelease,
  | ReleaseNotFound
  | ReleaseNotPublishable
  | ReleaseSearchIncomplete
  | ScriptNotFound
  | RemoteFailure,
  ReleaseRepository
> => {
  const missing = new ReleaseNotFound({ script, release: given });
  return Effect.gen(function* () {
    const id = yield* Option.match(releaseIdFrom(given), {
      onNone: () => Effect.fail(missing),
      onSome: Effect.succeed,
    });
    const repository = yield* ReleaseRepository;
    const found = yield* repository.find(script, id);
    if (Option.isNone(found)) return yield* Effect.fail(missing);
    return yield* publishable(found.value);
  });
};

/** Serve a past release again. */
export const publishRelease = (
  script: ScriptId,
  release: PublishableRelease,
): Effect.Effect<void, ScriptNotFound | RemoteFailure, ReleaseRepository> =>
  Effect.flatMap(ReleaseRepository, (repository) =>
    repository.publish(script, release),
  );

/** Make a release of the code the script holds, and serve it. */
export const publishLatest = (
  script: ScriptId,
): Effect.Effect<void, ScriptNotFound | RemoteFailure, ReleaseRepository> =>
  Effect.flatMap(ReleaseRepository, (repository) =>
    repository.publishLatest(script),
  );
