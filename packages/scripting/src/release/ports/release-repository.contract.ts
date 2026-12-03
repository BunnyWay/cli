import { expect } from "bun:test";
import { defineContract } from "@bunny.net/effect-kit/testing";
import { Effect, Either, Option } from "effect";
import { ReleaseId, type ScriptId } from "../../script/domain/script.ts";
import type { ScriptRepositoryService } from "../../script/ports/script-repository.ts";
import {
  publishable,
  type Release,
  ReleaseLimit,
  ReleaseUuid,
} from "../domain/release.ts";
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
  /** The scripts of the same account: a publish is read back there, as the release the script serves. */
  readonly scripts: ScriptRepositoryService;
  /** The id of the release of that script someone deleted. */
  readonly deleted: ReleaseId;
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

    "find returns each release of the history as the listing holds it": (s) =>
      Effect.gen(function* () {
        const { script, releases } = s.released;
        for (const release of releases) {
          expect(yield* s.repository.find(script, release.id)).toEqual(
            Option.some(release),
          );
        }
      }),

    "find returns none for an id the history does not hold, and for a deleted release":
      (s) =>
        Effect.gen(function* () {
          const { script } = s.released;
          expect(
            yield* s.repository.find(script, ReleaseId.make(987_654)),
          ).toEqual(Option.none());
          expect(yield* s.repository.find(script, s.deleted)).toEqual(
            Option.none(),
          );
          expect(
            yield* s.repository.find(s.unreleased, ReleaseId.make(1)),
          ).toEqual(Option.none());
        }),

    "find fails with ScriptNotFound when no script has the id": (s) =>
      Effect.gen(function* () {
        const failure = yield* Effect.flip(
          s.repository.find(s.missing, ReleaseId.make(1)),
        );
        expect(failure).toMatchObject({
          _tag: "ScriptNotFound",
          id: s.missing,
        });
      }),

    "publishLatest adds one release at the head of the history, the only live one, and the script serves it":
      (s) =>
        Effect.gen(function* () {
          const { script, releases } = s.released;
          yield* s.repository.publishLatest(script);
          const after = yield* s.repository.list(script, Option.none());
          expect(after).toHaveLength(releases.length + 1);
          const [made, ...rest] = after;
          if (made === undefined) throw new Error("no release was made");
          expect(rest.map((release) => release.id)).toEqual(
            releases.map((release) => release.id),
          );
          expect(
            after.filter((r) => r.status === "live").map((r) => r.id),
          ).toEqual([made.id]);
          expect((yield* s.scripts.get(script)).currentRelease).toEqual(
            Option.some(made.id),
          );
          // What was made is a release like any other: it is found, and it can be published again.
          expect(yield* s.repository.find(script, made.id)).toEqual(
            Option.some(made),
          );
          expect(Either.isRight(publishable(made))).toBe(true);
        }),

    "publishLatest makes a release every time, and of a script that had none": (
      s,
    ) =>
      Effect.gen(function* () {
        yield* s.repository.publishLatest(s.unreleased);
        yield* s.repository.publishLatest(s.unreleased);
        const after = yield* s.repository.list(s.unreleased, Option.none());
        expect(after.map((release) => release.status)).toEqual([
          "live",
          "archived",
        ]);
      }),

    "publish serves that release again: it is the only live one, the history holds the same releases, and the script names it":
      (s) =>
        Effect.gen(function* () {
          const { script, releases } = s.released;
          const archived = releases.find(
            (release) =>
              release.status === "archived" && Option.isSome(release.uuid),
          );
          if (archived === undefined) {
            throw new Error("no archived release that can be published");
          }
          const again = Either.getOrThrow(publishable(archived));
          yield* s.repository.publish(script, again);
          const after = yield* s.repository.list(script, Option.none());
          expect(after.map((release) => release.id)).toEqual(
            releases.map((release) => release.id),
          );
          expect(
            after.filter((r) => r.status === "live").map((r) => r.id),
          ).toEqual([archived.id]);
          expect((yield* s.scripts.get(script)).currentRelease).toEqual(
            Option.some(archived.id),
          );
        }),

    "publishLatest and publish fail with ScriptNotFound when no script has the id":
      (s) =>
        Effect.gen(function* () {
          const failures = [
            yield* Effect.flip(s.repository.publishLatest(s.missing)),
            yield* Effect.flip(
              s.repository.publish(s.missing, {
                id: ReleaseId.make(1),
                uuid: ReleaseUuid.make("a-uuid"),
              }),
            ),
          ];
          expect(failures).toMatchObject([
            { _tag: "ScriptNotFound", id: s.missing },
            { _tag: "ScriptNotFound", id: s.missing },
          ]);
        }),

    // No clause for a publish of a release the script does not hold: the port promises nothing there, and the two adapters differ (the API's 400; nothing, in memory).
  });
