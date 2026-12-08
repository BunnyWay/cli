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
import { ReleaseLimit, ReleaseUuid } from "../domain/release.ts";
import { ReleaseRepository } from "../ports/release-repository.ts";
import { MAX_PAGES, SEARCH_PAGE_SIZE } from "./http-release-repository.ts";

/** What the HTTP adapter does that the contract cannot state: the requests it sends as a history grows past a page, and each way an answer can fail it. */

const RELEASES = `/compute/script/${SEEDED.alpha}/releases`;
const LIST = "getEdgeScriptReleaseEndpointGetReleases";

/**
 * A history of `count` releases, newest first, every tenth one deleted, on an
 * API that cuts it into pages as the spec describes. The recorded API sends
 * the whole history at once; the adapter still pages, and these tests hold
 * that, until the production recording settles it.
 */
const longHistory = (
  fake: FakeApi,
  count: number,
  paged = true,
  top = 9000,
) => {
  fake.state.pagedReleases = paged;
  const entry = fake.state.scripts.get(SEEDED.alpha);
  if (entry === undefined) throw new Error("the fake holds no alpha");
  entry.releases = Array.from({ length: count }, (_, index) => ({
    Id: top - index,
    Deleted: index % 10 === 9,
    Code: CANARY.releaseCode,
    Uuid: `uuid-${top - index}`,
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

    effectTest(
      "find asks for the first page with the search's page size, and no further when the release is there",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          const found = yield* Context.get(services, ReleaseRepository).find(
            SEEDED.alpha,
            ReleaseId.make(3004),
          );
          expect(Option.map(found, (release) => release.id)).toEqual(
            Option.some(ReleaseId.make(3004)),
          );
          expect(asked(fake)).toEqual([`${RELEASES}?page=1?perPage=1000`]);
        }),
    );

    effectTest(
      "find reads on, page after page, on a history the API cuts into pages, and stops at the page that holds the release",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          // Newest first from 9000: release 6500 is the 2501st, on the third page of a thousand.
          longHistory(fake, 3500);
          const found = yield* Context.get(services, ReleaseRepository).find(
            SEEDED.alpha,
            ReleaseId.make(6500),
          );
          expect(Option.isSome(found)).toBe(true);
          expect(asked(fake)).toEqual(
            [1, 2, 3].map((page) => `${RELEASES}?page=${page}?perPage=1000`),
          );
        }),
    );

    effectTest(
      "find answers none at the end of a paged history, for an unknown id and for a deleted release, after reading every page",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          longHistory(fake, 2500);
          const releases = Context.get(services, ReleaseRepository);
          // Every tenth release of this history is deleted: 8991 is the tenth.
          expect(
            yield* releases.find(SEEDED.alpha, ReleaseId.make(8991)),
          ).toEqual(Option.none());
          expect(yield* releases.find(SEEDED.alpha, ReleaseId.make(5))).toEqual(
            Option.none(),
          );
          expect(asked(fake)).toHaveLength(6);
        }),
    );

    effectTest(
      "find gives up after its cap of pages on a history that does not end there, and says so: it never answers none",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          // Ids from a million down, so that every release of a history this long has an id a release can have.
          longHistory(
            fake,
            (MAX_PAGES + 2) * SEARCH_PAGE_SIZE,
            true,
            1_000_000,
          );
          const releases = Context.get(services, ReleaseRepository);
          const failure = yield* Effect.flip(
            releases.find(SEEDED.alpha, ReleaseId.make(5)),
          );
          expect(failure).toMatchObject({
            _tag: "ReleaseSearchIncomplete",
            script: SEEDED.alpha,
            release: 5,
            searched: MAX_PAGES * SEARCH_PAGE_SIZE,
          });
          expect(asked(fake)).toHaveLength(MAX_PAGES);
          // The last page the cap allows is still searched.
          const last = 1_000_000 - (MAX_PAGES * SEARCH_PAGE_SIZE - 2);
          expect(
            Option.isSome(
              yield* releases.find(SEEDED.alpha, ReleaseId.make(last)),
            ),
          ).toBe(true);
        }),
    );

    effectTest(
      "find stops at an empty page though the API says there is more",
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
            yield* Context.get(services, ReleaseRepository).find(
              SEEDED.alpha,
              ReleaseId.make(3004),
            ),
          ).toEqual(Option.none());
          expect(asked(fake)).toHaveLength(1);
        }),
    );

    effectTest(
      "each publish sends the request the old command sent: POST, an empty object, the uuid in the path of one",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          const releases = Context.get(services, ReleaseRepository);
          yield* releases.publishLatest(SEEDED.alpha);
          yield* releases.publish(SEEDED.alpha, {
            id: ReleaseId.make(3004),
            uuid: ReleaseUuid.make("release-uuid-3004"),
          });
          expect(
            fake.log.map((request) => [
              request.method,
              request.path,
              request.query,
              request.body,
              request.status,
            ]),
          ).toEqual([
            ["POST", "/compute/script/1001/publish", [], {}, 204],
            [
              "POST",
              "/compute/script/1001/publish/release-uuid-3004",
              [],
              {},
              204,
            ],
          ]);
        }),
    );

    effectTest(
      "a publish by a uuid the API does not know is its 400 with no body, kept as the API's refusal; a 200 with a JSON body is done, one that carries text is not",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          const releases = Context.get(services, ReleaseRepository);
          const unknown = {
            id: ReleaseId.make(77),
            uuid: ReleaseUuid.make("no-such-uuid"),
          };
          expect(
            yield* Effect.flip(releases.publish(SEEDED.alpha, unknown)),
          ).toMatchObject({ _tag: "ApiRejected", status: 400 });
          fake.faults.push({
            method: "POST",
            path: /\/publish/,
            status: 200,
            body: { anything: true },
            times: 2,
          });
          yield* releases.publish(SEEDED.alpha, unknown);
          yield* releases.publishLatest(SEEDED.alpha);
          fake.faults.push({
            method: "POST",
            path: /\/publish/,
            status: 200,
            body: "<html>a proxy's page</html>",
            contentType: "text/html",
          });
          const failures = [
            yield* Effect.flip(releases.publish(SEEDED.alpha, unknown)),
            yield* Effect.flip(releases.publishLatest(SEEDED.alpha)),
          ];
          // Text under a status the operation does not declare: an answer the client did not expect, and no write claimed.
          expect(failures.map((failure) => failure._tag)).toEqual([
            "ApiDrift",
            "ApiDrift",
          ]);
        }),
    );

    effectTest(
      "a publish on a script that does not exist is ScriptNotFound with the API's field",
      () =>
        Effect.gen(function* () {
          const { services } = yield* scriptingOverFake(mount);
          const releases = Context.get(services, ReleaseRepository);
          // One result at a time: a matcher given the same object three times compares it once.
          const failures = [
            yield* Effect.flip(releases.publishLatest(SEEDED.missing)),
            yield* Effect.flip(
              releases.publish(SEEDED.missing, {
                id: ReleaseId.make(1),
                uuid: ReleaseUuid.make("a-uuid"),
              }),
            ),
            yield* Effect.flip(
              releases.find(SEEDED.missing, ReleaseId.make(1)),
            ),
          ];
          expect(
            failures.map((failure) => [
              failure._tag,
              "field" in failure ? failure.field : undefined,
            ]),
          ).toEqual(Array(3).fill(["ScriptNotFound", "EdgeScript"]));
        }),
    );

    effectTest(
      "a release the API lists with an empty uuid has none: nothing can name it in a publish",
      () =>
        Effect.gen(function* () {
          const { fake, services } = yield* scriptingOverFake(mount);
          const held = fake.state.scripts
            .get(SEEDED.alpha)
            ?.releases.find((release) => release.Id === 3004);
          if (held === undefined) throw new Error("the fake holds no 3004");
          held.Uuid = "";
          const found = yield* Context.get(services, ReleaseRepository).find(
            SEEDED.alpha,
            ReleaseId.make(3004),
          );
          expect(Option.flatMap(found, (release) => release.uuid)).toEqual(
            Option.none(),
          );
          expect(Option.isSome(found)).toBe(true);
        }),
    );
  });
}
