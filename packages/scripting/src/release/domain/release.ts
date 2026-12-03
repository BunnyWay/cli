import { Data, Either, Option, Schema } from "effect";
import { ReleaseId, type ScriptId } from "../../script/domain/script.ts";

/**
 * What a publish names a release by. Never empty: it is put in a path, and
 * an empty one would name no release at all.
 */
export const ReleaseUuid = Schema.NonEmptyString.pipe(
  Schema.brand("ReleaseUuid"),
);
export type ReleaseUuid = typeof ReleaseUuid.Type;

/** A release's uuid from text an answer holds, when it can be one. */
export const releaseUuidFrom = (text: string): Option.Option<ReleaseUuid> =>
  Schema.decodeOption(ReleaseUuid)(text);

/** A release is live when it is the one the script serves; every other one is archived. */
export type ReleaseStatus = "live" | "archived";

/**
 * One version of a script's code, as it was released. A release someone
 * deleted does not exist: nothing here holds one.
 */
export interface Release {
  readonly id: ReleaseId;
  /** None for a release that cannot be published again. */
  readonly uuid: Option.Option<ReleaseUuid>;
  readonly status: ReleaseStatus;
  readonly author: Option.Option<string>;
  readonly authorEmail: Option.Option<string>;
  readonly note: Option.Option<string>;
  readonly commitSha: Option.Option<string>;
  readonly releasedAt: Option.Option<Date>;
  /** None for a release that was never published. */
  readonly publishedAt: Option.Option<Date>;
}

/** How many releases to read at most. */
export const ReleaseLimit = Schema.Number.pipe(
  Schema.int(),
  Schema.positive(),
  Schema.brand("ReleaseLimit"),
);
export type ReleaseLimit = typeof ReleaseLimit.Type;

/** A limit from a number someone typed, when it can be one. */
export const releaseLimitFrom = (value: number): Option.Option<ReleaseLimit> =>
  Schema.decodeOption(ReleaseLimit)(value);

/**
 * Whether a script is serving a release, from a listing of its releases
 * and the release the script itself names as current. A listed release
 * that is live settles it. Otherwise the script's word counts only for a
 * release the listing does not hold, since a listing cut by a limit, or
 * to a first page, may not reach it; a current release that is listed and
 * not live is not served.
 */
export const servesARelease = (
  listed: ReadonlyArray<Release>,
  current: Option.Option<ReleaseId>,
): boolean =>
  listed.some((release) => release.status === "live") ||
  (Option.isSome(current) &&
    !listed.some((release) => release.id === current.value));

/** A release id from a number someone typed, when it can be one: a positive whole number. */
export const releaseIdFrom = (value: number): Option.Option<ReleaseId> =>
  Schema.decodeOption(ReleaseId)(value);

/** A release that can be published again: it has the uuid a publish names it by. */
export interface PublishableRelease {
  readonly id: ReleaseId;
  readonly uuid: ReleaseUuid;
}

/** The script has no release of that id. A deleted release is not one. */
export class ReleaseNotFound extends Data.TaggedError("ReleaseNotFound")<{
  readonly script: ScriptId;
  /** As asked for: it need not be a number a release can have. */
  readonly release: number;
}> {}

/** The release exists and has no uuid, so nothing can publish it again. */
export class ReleaseNotPublishable extends Data.TaggedError(
  "ReleaseNotPublishable",
)<{
  readonly release: ReleaseId;
}> {}

/**
 * The search for a release stopped before the history ended: the API kept
 * saying there was more past what a search reads. The release may exist;
 * "not found" would be a guess.
 */
export class ReleaseSearchIncomplete extends Data.TaggedError(
  "ReleaseSearchIncomplete",
)<{
  readonly script: ScriptId;
  readonly release: ReleaseId;
  /** How many releases were looked at before the search stopped. */
  readonly searched: number;
}> {}

/** The release as something to publish, or the reason it cannot be. */
export const publishable = (
  release: Release,
): Either.Either<PublishableRelease, ReleaseNotPublishable> =>
  Option.match(release.uuid, {
    onSome: (uuid) => Either.right({ id: release.id, uuid }),
    onNone: () =>
      Either.left(new ReleaseNotPublishable({ release: release.id })),
  });
