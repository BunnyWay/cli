import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Context, type Effect, type Option } from "effect";
import type {
  ReleaseId,
  ScriptId,
  ScriptNotFound,
} from "../../script/domain/script.ts";
import type {
  PublishableRelease,
  Release,
  ReleaseLimit,
  ReleaseSearchIncomplete,
} from "../domain/release.ts";

export interface ReleaseRepositoryService {
  /**
   * A script's releases, in the API's order, which is newest first.
   *
   * With no limit it is the start of the history: as many as the API
   * hands over at once, and so not all of them for a script released
   * very often. With a limit it reads on until it holds that many, or the
   * history ends, and returns no more than the limit.
   */
  readonly list: (
    script: ScriptId,
    limit: Option.Option<ReleaseLimit>,
  ) => Effect.Effect<ReadonlyArray<Release>, ScriptNotFound | RemoteFailure>;
  /**
   * The release of that id, wherever it sits in the history, or none when
   * the history ends without it. A deleted release is never found. When the
   * history does not end within what a search reads, the search fails with
   * `ReleaseSearchIncomplete` and does not answer "none".
   */
  readonly find: (
    script: ScriptId,
    release: ReleaseId,
  ) => Effect.Effect<
    Option.Option<Release>,
    ScriptNotFound | ReleaseSearchIncomplete | RemoteFailure
  >;
  /**
   * Makes a release of the code the script holds and serves it. It makes
   * one every time, changed code or not (recorded).
   */
  readonly publishLatest: (
    script: ScriptId,
  ) => Effect.Effect<void, ScriptNotFound | RemoteFailure>;
  /**
   * Serves a past release again. The release was read from this script's
   * history; one the API does not know is refused by it, and that refusal
   * is handed on as it is.
   */
  readonly publish: (
    script: ScriptId,
    release: PublishableRelease,
  ) => Effect.Effect<void, ScriptNotFound | RemoteFailure>;
}

/** The releases of the account's scripts. */
export class ReleaseRepository extends Context.Tag(
  "@bunny.net/scripting/ReleaseRepository",
)<ReleaseRepository, ReleaseRepositoryService>() {}
