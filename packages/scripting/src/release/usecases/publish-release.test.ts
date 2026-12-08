import { expect } from "bun:test";
import { effectTest } from "@bunny.net/effect-kit/testing";
import { Effect } from "effect";
import { ReleaseId } from "../../script/domain/script.ts";
import { SEEDED, seededAccount } from "../../testing/account.ts";
import { memoryReleaseRepository } from "../../testing/memory/release-repository.ts";
import { ReleaseSearchIncomplete, ReleaseUuid } from "../domain/release.ts";
import {
  ReleaseRepository,
  type ReleaseRepositoryService,
} from "../ports/release-repository.ts";
import { findPublishable } from "./publish-release.ts";

const over =
  (
    change: (
      repository: ReleaseRepositoryService,
    ) => ReleaseRepositoryService = (repository) => repository,
  ) =>
  <A, E>(effect: Effect.Effect<A, E, ReleaseRepository>) =>
    Effect.provideService(
      effect,
      ReleaseRepository,
      change(memoryReleaseRepository(seededAccount())),
    );

effectTest("a release with a uuid is found as something to publish", () =>
  Effect.gen(function* () {
    expect(yield* over()(findPublishable(SEEDED.alpha, 3004))).toEqual({
      id: ReleaseId.make(3004),
      uuid: ReleaseUuid.make("release-uuid-3004"),
    });
  }),
);

effectTest(
  "a release the history does not hold is not found, with the number as it was asked for",
  () =>
    Effect.gen(function* () {
      expect(
        yield* Effect.flip(over()(findPublishable(SEEDED.alpha, 4999))),
      ).toMatchObject({
        _tag: "ReleaseNotFound",
        script: SEEDED.alpha,
        release: 4999,
      });
    }),
);

effectTest(
  "a number no release can have is not found, and the history is not searched for it",
  () =>
    Effect.gen(function* () {
      const unsearched = over((repository) => ({
        ...repository,
        find: () => Effect.die("the history was searched"),
      }));
      for (const given of [0, -3, 1.5, Number.NaN]) {
        expect(
          yield* Effect.flip(unsearched(findPublishable(SEEDED.alpha, given))),
        ).toMatchObject({ _tag: "ReleaseNotFound", release: given });
      }
    }),
);

effectTest("a release with no uuid is there and cannot be published", () =>
  Effect.gen(function* () {
    expect(
      yield* Effect.flip(over()(findPublishable(SEEDED.alpha, 3001))),
    ).toMatchObject({ _tag: "ReleaseNotPublishable", release: 3001 });
  }),
);

effectTest(
  "a search that did not finish is handed on as it is, and is not a release not found",
  () =>
    Effect.gen(function* () {
      const incomplete = new ReleaseSearchIncomplete({
        script: SEEDED.alpha,
        release: ReleaseId.make(3004),
        searched: 50_000,
      });
      const cut = over((repository) => ({
        ...repository,
        find: () => Effect.fail(incomplete),
      }));
      expect(yield* Effect.flip(cut(findPublishable(SEEDED.alpha, 3004)))).toBe(
        incomplete,
      );
    }),
);

effectTest("a missing script is ScriptNotFound, not a release not found", () =>
  Effect.gen(function* () {
    expect(
      yield* Effect.flip(over()(findPublishable(SEEDED.missing, 3004))),
    ).toMatchObject({ _tag: "ScriptNotFound" });
  }),
);
