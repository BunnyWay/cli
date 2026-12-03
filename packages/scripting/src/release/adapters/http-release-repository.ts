import {
  type CredentialFailure,
  readAnswer,
  withApiFailures,
} from "@bunny.net/effect-kit/api";
import { Effect, Option, Schema } from "effect";
import { type Compute, OPERATIONS } from "../../script/adapters/compute-api.ts";
import { missingScript } from "../../script/adapters/wire.ts";
import { instantOf } from "../../script/adapters/wire-instant.ts";
import { ReleaseId } from "../../script/domain/script.ts";
import type { Release } from "../domain/release.ts";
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
  uuid: Option.fromNullable(wire.Uuid),
  status: wire.Status === 1 ? "live" : "archived",
  author: Option.fromNullable(wire.Author),
  authorEmail: Option.fromNullable(wire.AuthorEmail),
  note: Option.fromNullable(wire.Note),
  commitSha: Option.fromNullable(wire.CommitSha),
  releasedAt: instantOf(wire.DateReleased),
  publishedAt: instantOf(wire.DatePublished),
});

/** How many pages a limit may read at most. A history longer than this is cut there. */
export const MAX_PAGES = 50;

/** `ReleaseRepository` over the Compute API. */
export const httpReleaseRepository = (
  compute: Compute<CredentialFailure>,
): ReleaseRepositoryService => ({
  list: (script, limit) =>
    Effect.gen(function* () {
      const api = yield* compute;
      const page = (number: number) =>
        Effect.gen(function* () {
          const answer = yield* withApiFailures(
            api.listReleases({
              path: { id: script },
              // The first page is asked for as it always was, with no query: the API's own order and size.
              ...(number === 1 ? {} : { query: { page: number } }),
            }),
          );
          const read = yield* readAnswer(
            WirePage,
            OPERATIONS.listReleases,
            answer.status,
          )(answer.value);
          const items = read.Items ?? [];
          return {
            releases: items
              .filter((release) => release.Deleted !== true)
              .map(releaseOf),
            // An empty page ends the history whatever it says: an API that kept answering "more" would never let go.
            more: (read.HasMoreItems ?? false) && items.length > 0,
            // Every release of the page, deleted ones too: a page is progress when it holds one not met before.
            ids: items.map((release) => release.Id),
          };
        });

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
});
