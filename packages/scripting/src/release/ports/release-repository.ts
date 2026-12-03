import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Context, type Effect, type Option } from "effect";
import type { ScriptId, ScriptNotFound } from "../../script/domain/script.ts";
import type { Release, ReleaseLimit } from "../domain/release.ts";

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
}

/** The releases of the account's scripts. */
export class ReleaseRepository extends Context.Tag(
  "@bunny.net/scripting/ReleaseRepository",
)<ReleaseRepository, ReleaseRepositoryService>() {}
