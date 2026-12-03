import { describe, expect } from "bun:test";
import { describeKnownCause } from "@bunny.net/effect-kit/api";
import { effectTest } from "@bunny.net/effect-kit/testing";
import { Context, Effect, Option } from "effect";
import { ReleaseId } from "../../script/domain/script.ts";
import { SEEDED } from "../../testing/account.ts";
import {
  DEFAULT_PER_PAGE,
  type FakeApi,
} from "../../testing/fake-api/handler.ts";
import { CANARY } from "../../testing/fake-api/seed.ts";
import { MOUNTS, scriptingOverFake } from "../../testing/over-fake.ts";
import { ReleaseLimit } from "../domain/release.ts";
import { ReleaseRepository } from "../ports/release-repository.ts";
import { MAX_PAGES } from "./http-release-repository.ts";

/** What the HTTP adapter does that the contract cannot state: the requests it sends as a history grows past a page, and each way an answer can fail it. */

const RELEASES = `/compute/script/${SEEDED.alpha}/releases`;
const LIST = "getEdgeScriptReleaseEndpointGetReleases";

/**
 * A history of `count` releases, newest first, every tenth one deleted, on an
 * API that cuts it into pages as the spec describes. The recorded API sends
 * the whole history at once; the adapter still pages, and these tests hold
 * that, until the production recording settles it.
 */
const longHistory = (fake: FakeApi, count: number, paged = true) => {
  fake.state.pagedReleases = paged;
  const entry = fake.state.scripts.get(SEEDED.alpha);
  if (entry === undefined) throw new Error("the fake holds no alpha");
  entry.releases = Array.from({ length: count }, (_, index) => ({
    Id: 9000 - index,
    Deleted: index % 10 === 9,
    Code: CANARY.releaseCode,
    Uuid: `uuid-${9000 - index}`,
    Note: null,
    Author: null,
    AuthorEmail: null,
    CommitSha: null,
    Status: 0 as const,
    DateReleased: "2026-03-01T00:00:00Z",
    DatePublished: "0001-01-01T00:00:00",
  }));
};

const asked = (fake: FakeApi) =>
  fake.log
    .filter((request) => request.path.endsWith("/releases"))
    .map(
      (request) =>
        `${request.path}${request.query.map(([key, value]) => `?${key}=${value}`).join("")}`,
    );

const limit = (value: number) => Option.some(ReleaseLimit.make(value));

for (const mount of MOUNTS) {
  describe(`the release adapter, ${mount}`, () => {
    effectTest(
      "with no limit it sends one request with no query, whatever the API says about more",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          longHistory(fake, 2500);
          const listed = yield* Context.get(services, ReleaseRepository).list(
            SEEDED.alpha,
            Option.none(),
          );
          expect(asked(fake)).toEqual([RELEASES]);
          expect(listed).toHaveLength(900);
        }),
    );

    effectTest(
      "on the API as recorded, one answer holds the whole history and a limit cuts it",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          longHistory(fake, 2500, false);
          const listed = yield* Context.get(services, ReleaseRepository).list(
            SEEDED.alpha,
            limit(1500),
          );
          expect(asked(fake)).toEqual([RELEASES]);
          expect(listed).toHaveLength(1500);
          expect(
            yield* Context.get(services, ReleaseRepository).list(
              SEEDED.alpha,
              Option.none(),
            ),
          ).toHaveLength(2250);
        }),
    );

    effectTest(
      "with a limit it asks for further pages by number until it holds enough, counts no deleted release, and stops there",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          longHistory(fake, 3500);
          const listed = yield* Context.get(services, ReleaseRepository).list(
            SEEDED.alpha,
            limit(1000),
          );
          // The first page of a thousand holds nine hundred that are not deleted: one more page, and not a third.
          expect(asked(fake)).toEqual([RELEASES, `${RELEASES}?page=2`]);
          expect(listed).toHaveLength(1000);
          expect(listed[0]?.id).toBe(ReleaseId.make(9000));
          expect(new Set(listed.map((release) => release.id)).size).toBe(1000);
        }),
    );

    effectTest(
      "a limit the first page already holds sends no second request",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          longHistory(fake, 3500);
          const listed = yield* Context.get(services, ReleaseRepository).list(
            SEEDED.alpha,
            limit(900),
          );
          expect(asked(fake)).toEqual([RELEASES]);
          expect(listed).toHaveLength(900);
        }),
    );

    effectTest("a limit past the end of the history stops at its end", () =>
      Effect.gen(function* () {
        const { fake, services } = yield* scriptingOverFake(mount);
        longHistory(fake, 2001);
        const listed = yield* Context.get(services, ReleaseRepository).list(
          SEEDED.alpha,
          limit(5000),
        );
        expect(asked(fake)).toEqual([
          RELEASES,
          `${RELEASES}?page=2`,
          `${RELEASES}?page=3`,
        ]);
        expect(listed).toHaveLength(1801);
      }),
    );

    effectTest(
      "an API that answers an empty page and still says there is more is not asked again",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          fake.faults.push({
            method: "GET",
            path: RELEASES,
            status: 200,
            body: { Items: [], HasMoreItems: true },
          });
          expect(
            yield* Context.get(services, ReleaseRepository).list(
              SEEDED.alpha,
              limit(10),
            ),
          ).toEqual([]);
          expect(asked(fake)).toHaveLength(1);
        }),
    );

    effectTest(
      "an API that ignores the page number and always says there is more is asked once more, and no release is listed twice",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          fake.faults.push({
            method: "GET",
            path: RELEASES,
            status: 200,
            body: {
              Items: [{ Id: 3 }, { Id: 2 }, { Id: 1 }],
              HasMoreItems: true,
            },
          });
          const listed = yield* Context.get(services, ReleaseRepository).list(
            SEEDED.alpha,
            limit(10),
          );
          expect(listed.map((release) => release.id)).toEqual([
            ReleaseId.make(3),
            ReleaseId.make(2),
            ReleaseId.make(1),
          ]);
          expect(asked(fake)).toHaveLength(2);
        }),
    );

    effectTest(
      "a page met before ends the reading even when it holds a deleted release",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          fake.faults.push({
            method: "GET",
            path: RELEASES,
            status: 200,
            body: {
              Items: [{ Id: 3 }, { Id: 2, Deleted: true }, { Id: 1 }],
              HasMoreItems: true,
            },
          });
          const listed = yield* Context.get(services, ReleaseRepository).list(
            SEEDED.alpha,
            limit(10),
          );
          expect(listed.map((release) => release.id)).toEqual([
            ReleaseId.make(3),
            ReleaseId.make(1),
          ]);
          expect(asked(fake)).toHaveLength(2);
        }),
    );

    effectTest(
      "a long run of pages that hold nothing to list is read up to a cap, and no further",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          fake.state.pagedReleases = true;
          const entry = fake.state.scripts.get(SEEDED.alpha);
          if (entry === undefined) throw new Error("the fake holds no alpha");
          // Sixty pages of deleted releases, each one new: only the cap stops the reading before the history does.
          const pages = MAX_PAGES + 10;
          entry.releases = Array.from(
            { length: pages * DEFAULT_PER_PAGE },
            (_, index) => ({
              Id: 9_000_000 - index,
              Deleted: true,
              Code: null,
              Uuid: null,
              Note: null,
              Author: null,
              AuthorEmail: null,
              CommitSha: null,
              Status: 0 as const,
              DateReleased: "2026-03-01T00:00:00Z",
              DatePublished: "0001-01-01T00:00:00",
            }),
          );
          expect(
            yield* Context.get(services, ReleaseRepository).list(
              SEEDED.alpha,
              limit(10),
            ),
          ).toEqual([]);
          expect(asked(fake)).toHaveLength(MAX_PAGES);
        }),
    );

    effectTest("a release's code never reaches the model", () =>
      Effect.gen(function* () {
        const { services } = yield* scriptingOverFake(mount);
        const listed = yield* Context.get(services, ReleaseRepository).list(
          SEEDED.alpha,
          Option.none(),
        );
        expect(listed.length).toBeGreaterThan(0);
        expect(Bun.inspect(listed).split(CANARY.releaseCode).length - 1).toBe(
          0,
        );
      }),
    );

    for (const [name, item, field] of [
      ["a release without an id", { Status: 0 }, "[0].Id is missing"],
      [
        "a release whose date is not one",
        { Id: 1, DateReleased: "last week" },
        "[0].DateReleased",
      ],
      [
        // The spec has no `null` there and no recording shows one: the API writes its zero date.
        "a release whose date is null",
        { Id: 1, DatePublished: null },
        "[0].DatePublished",
      ],
      [
        "a release whose status the spec does not list",
        { Id: 1, Status: 7 },
        "[0].Status",
      ],
    ] as const) {
      effectTest(`${name} is drift naming the operation and the field`, () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          fake.faults.push({
            method: "GET",
            path: RELEASES,
            status: 200,
            body: { Items: [item] },
          });
          const failure = yield* Effect.flip(
            Context.get(services, ReleaseRepository).list(
              SEEDED.alpha,
              Option.none(),
            ),
          );
          expect(failure).toMatchObject({
            _tag: "ApiDrift",
            operation: LIST,
            status: 200,
          });
          expect(describeKnownCause(failure)).toContain(field);
        }),
      );
    }

    effectTest(
      "dates left out or sent as the zero date are no date, and a release with no status is archived",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          fake.faults.push({
            method: "GET",
            path: RELEASES,
            status: 200,
            body: {
              Items: [
                { Id: 2 },
                {
                  Id: 3,
                  DateReleased: "0001-01-01T00:00:00",
                  DatePublished: "0001-01-01T00:00:00Z",
                },
              ],
            },
          });
          const listed = yield* Context.get(services, ReleaseRepository).list(
            SEEDED.alpha,
            Option.none(),
          );
          expect(
            listed.map((release) => [
              release.status,
              Option.isNone(release.releasedAt),
              Option.isNone(release.publishedAt),
            ]),
          ).toEqual(Array(2).fill(["archived", true, true]));
        }),
    );

    effectTest("a server error keeps its status and the API's message", () =>
      Effect.gen(function* () {
        const { fake, services } = yield* scriptingOverFake(mount);
        fake.faults.push({
          method: "GET",
          path: RELEASES,
          status: 500,
          body: { Message: "The history is down." },
        });
        expect(
          yield* Effect.flip(
            Context.get(services, ReleaseRepository).list(
              SEEDED.alpha,
              Option.none(),
            ),
          ),
        ).toMatchObject({
          _tag: "ApiRejected",
          status: 500,
          message: "The history is down.",
        });
      }),
    );
  });
}
