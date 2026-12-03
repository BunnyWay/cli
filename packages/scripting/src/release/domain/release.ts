import { Option, Schema } from "effect";
import type { ReleaseId } from "../../script/domain/script.ts";

/** A release is live when it is the one the script serves; every other one is archived. */
export type ReleaseStatus = "live" | "archived";

/**
 * One version of a script's code, as it was released. A release someone
 * deleted does not exist: nothing here holds one.
 */
export interface Release {
  readonly id: ReleaseId;
  /** None for a release that cannot be published again. */
  readonly uuid: Option.Option<string>;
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
