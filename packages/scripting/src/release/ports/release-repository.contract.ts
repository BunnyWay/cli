import { expect } from "bun:test";
import { defineContract } from "@bunny.net/effect-kit/testing";
import { Effect, Option } from "effect";
import type { ScriptId } from "../../script/domain/script.ts";
import { type Release, ReleaseLimit } from "../domain/release.ts";
import type { ReleaseRepositoryService } from "./release-repository.ts";

/** What a `ReleaseRepository` contract case is handed. */
export interface ReleaseRepositorySubject {
  readonly repository: ReleaseRepositoryService;
  /**
   * A script with a history, and that history newest first: at least three
   * releases, one live, one never published, one with no uuid. The account
   * also holds a deleted release of this script, which is not among them.
   */
  readonly released: {
    readonly script: ScriptId;
    readonly releases: ReadonlyArray<Release>;
  };
  /** A script that exists and was never released. */
  readonly unreleased: ScriptId;
  /** An id no script has. */
  readonly missing: ScriptId;
}

const limit = (value: number) => Option.some(ReleaseLimit.make(value));

export const releaseRepositoryContract =
  defineContract<ReleaseRepositorySubject>("ReleaseRepository", {
    "list returns a script's releases, newest first, as they were released": (
      s,
    ) =>
      Effect.gen(function* () {
        const { releases } = s.released;
        expect(releases.length).toBeGreaterThan(2);
        expect(releases.filter((r) => r.status === "live")).toHaveLength(1);
        expect(releases.some((r) => Option.isNone(r.publishedAt))).toBe(true);
        expect(releases.some((r) => Option.isNone(r.uuid))).toBe(true);
        expect(
          yield* s.repository.list(s.released.script, Option.none()),
        ).toEqual(releases);
      }),
    "list returns nothing for a script that was never released": (s) =>
      Effect.gen(function* () {
        expect(yield* s.repository.list(s.unreleased, Option.none())).toEqual(
          [],
        );
        expect(yield* s.repository.list(s.unreleased, limit(5))).toEqual([]);
      }),
    "with a limit, list returns that many from the start of the history, and no more than there are":
      (s) =>
        Effect.gen(function* () {
          const { script, releases } = s.released;
          expect(yield* s.repository.list(script, limit(1))).toEqual(
            releases.slice(0, 1),
          );
          expect(yield* s.repository.list(script, limit(2))).toEqual(
            releases.slice(0, 2),
          );
          expect(
            yield* s.repository.list(script, limit(releases.length + 10)),
          ).toEqual(releases);
        }),
    "list fails with ScriptNotFound when no script has the id": (s) =>
      Effect.gen(function* () {
        const failure = yield* Effect.flip(
          s.repository.list(s.missing, Option.none()),
        );
        expect(failure._tag).toBe("ScriptNotFound");
        expect(failure).toMatchObject({ id: s.missing });
      }),
  });
