import {
  type CredentialFailure,
  doneOnAnySuccess,
  readAnswer,
  withApiFailures,
} from "@bunny.net/effect-kit/api";
import { Effect, Option, Schema } from "effect";
import { type Compute, OPERATIONS } from "../../script/adapters/compute-api.ts";
import { missingScript } from "../../script/adapters/wire.ts";
import { instantOf } from "../../script/adapters/wire-instant.ts";
import { ReleaseId, type ScriptId } from "../../script/domain/script.ts";
import {
  type Release,
  ReleaseSearchIncomplete,
  releaseUuidFrom,
} from "../domain/release.ts";
import type { ReleaseRepositoryService } from "../ports/release-repository.ts";

const absent = <A, I>(schema: Schema.Schema<A, I>) =>
  Schema.optional(Schema.NullOr(schema));

/** What a release cannot do without: the spec marks every field optional, and a release without an id is not one. */
const WireRelease = Schema.Struct({
  Id: ReleaseId,
  Deleted: Schema.optional(Schema.Boolean),
  Uuid: absent(Schema.String),
  Note: absent(Schema.String),
  Author: absent(Schema.String),
  AuthorEmail: absent(Schema.String),
  CommitSha: absent(Schema.String),
  Status: Schema.optional(Schema.Literal(0, 1)),
  DateReleased: Schema.optional(Schema.ValidDateFromSelf),
  DatePublished: Schema.optional(Schema.ValidDateFromSelf),
});

const WirePage = Schema.Struct({
  Items: absent(Schema.Array(WireRelease)),
  HasMoreItems: Schema.optional(Schema.Boolean),
});

/** The release's code is not read: nothing in this family shows it. */
const releaseOf = (wire: typeof WireRelease.Type): Release => ({
  id: wire.Id,
  // An empty uuid is none: the domain has no such uuid.
  uuid: Option.flatMap(Option.fromNullable(wire.Uuid), releaseUuidFrom),
  status: wire.Status === 1 ? "live" : "archived",
  author: Option.fromNullable(wire.Author),
  authorEmail: Option.fromNullable(wire.AuthorEmail),
  note: Option.fromNullable(wire.Note),
  commitSha: Option.fromNullable(wire.CommitSha),
  releasedAt: instantOf(wire.DateReleased),
  publishedAt: instantOf(wire.DatePublished),
});

/** How many pages a limit or a search may read at most. A listing longer than this is cut there; a search says it did not finish. */
export const MAX_PAGES = 50;

/** How many releases a search asks for at a time: the most the API hands over. */
export const SEARCH_PAGE_SIZE = 1000;

/** `ReleaseRepository` over the Compute API. */
export const httpReleaseRepository = (
  compute: Compute<CredentialFailure>,
): ReleaseRepositoryService => {
  /** One answer of the listing, read: its releases, deleted ones too, and whether the API says there is more. */
  const read = (
    script: ScriptId,
    query: { readonly page: number; readonly perPage?: number } | undefined,
  ) =>
    Effect.gen(function* () {
      const api = yield* compute;
      const answer = yield* withApiFailures(
        api.listReleases({
          path: { id: script },
          ...(query === undefined ? {} : { query }),
        }),
      );
      const page = yield* readAnswer(
        WirePage,
        OPERATIONS.listReleases,
        answer.status,
      )(answer.value);
      const items = page.Items ?? [];
      return {
        items,
        // An empty page ends the history whatever it says: an API that kept answering "more" would never let go.
        more: (page.HasMoreItems ?? false) && items.length > 0,
      };
    });

  return {
    list: (script, limit) =>
      Effect.gen(function* () {
        const page = (number: number) =>
          Effect.map(
            // The first page is asked for as it always was, with no query: the API's own order and size.
            read(script, number === 1 ? undefined : { page: number }),
            ({ items, more }) => ({
              releases: items
                .filter((release) => release.Deleted !== true)
                .map(releaseOf),
              more,
              // Every release of the page, deleted ones too: a page is progress when it holds one not met before.
              ids: items.map((release) => release.Id),
            }),
          );

        const first = yield* page(1);
        if (Option.isNone(limit)) return first.releases;
        const held = [...first.releases];
        const met = new Set(first.ids);
        let more = first.more;
        // The server says when there is more, and is not taken at its word for ever: reading stops at a page that
        // brings nothing new (an API that ignores the page number answers the same one again) and after MAX_PAGES.
        for (
          let number = 2;
          more && held.length < limit.value && number <= MAX_PAGES;
          number++
        ) {
          const next = yield* page(number);
          const progress = next.ids.some((id) => !met.has(id));
          held.push(...next.releases.filter((release) => !met.has(release.id)));
          for (const id of next.ids) met.add(id);
          more = next.more && progress;
        }
        return held.slice(0, limit.value);
      }).pipe(missingScript(script)),

    // Page after page with the search's page size, until the release is found or the history ends. It gives up
    // after MAX_PAGES and says so: an API that never ended a history would otherwise be read for ever.
    find: (script, release) =>
      Effect.gen(function* () {
        let searched = 0;
        for (let number = 1; number <= MAX_PAGES; number++) {
          const { items, more } = yield* read(script, {
            page: number,
            perPage: SEARCH_PAGE_SIZE,
          }).pipe(missingScript(script));
          const found = items.find(
            (item) => item.Deleted !== true && item.Id === release,
          );
          if (found !== undefined) return Option.some(releaseOf(found));
          if (!more) return Option.none();
          searched += items.length;
        }
        return yield* Effect.fail(
          new ReleaseSearchIncomplete({ script, release, searched }),
        );
      }),

    publishLatest: (script) =>
      Effect.gen(function* () {
        const api = yield* compute;
        yield* doneOnAnySuccess(
          withApiFailures(
            // The spec gives this operation a `uuid` its path does not have; the client never reads it.
            api.publishLatest({ path: { id: script, uuid: null }, body: {} }),
          ),
        );
      }).pipe(missingScript(script)),

    // A 400 here is the API not knowing the uuid (recorded, with no body): it stays the API's refusal.
    publish: (script, release) =>
      Effect.gen(function* () {
        const api = yield* compute;
        yield* doneOnAnySuccess(
          withApiFailures(
            api.publishRelease({
              path: { id: script, uuid: release.uuid },
              body: {},
            }),
          ),
        );
      }).pipe(missingScript(script)),
  };
};
