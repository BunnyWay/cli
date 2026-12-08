import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Effect, type Option } from "effect";
import type { ScriptId, ScriptNotFound } from "../../script/domain/script.ts";
import type { Release, ReleaseLimit } from "../domain/release.ts";
import { ReleaseRepository } from "../ports/release-repository.ts";

/** A script's releases, newest first: the start of its history, or up to a limit. */
export const listReleases = (
  script: ScriptId,
  limit: Option.Option<ReleaseLimit>,
): Effect.Effect<
  ReadonlyArray<Release>,
  ScriptNotFound | RemoteFailure,
  ReleaseRepository
> =>
  Effect.flatMap(ReleaseRepository, (releases) => releases.list(script, limit));
