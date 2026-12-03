import { Effect, Option } from "effect";
import { type Release, ReleaseUuid } from "../../release/domain/release.ts";
import type { ReleaseRepositoryService } from "../../release/ports/release-repository.ts";
import {
  ReleaseId,
  type ScriptId,
  ScriptNotFound,
} from "../../script/domain/script.ts";
import { type MemoryAccount, type MemoryStore, storeOf } from "./account.ts";

/**
 * `ReleaseRepository` over an account held in memory, which hands over a
 * whole history at once. A release it makes has no date: nothing here has a
 * clock. Publishing a release the script does not hold changes nothing and
 * succeeds: the API refuses it, and an in-memory adapter has no API failure
 * to give.
 */
export const memoryReleaseRepository = (
  source: MemoryAccount | MemoryStore,
): ReleaseRepositoryService => {
  const store = storeOf(source);
  const historyOf = (script: ScriptId) =>
    store.account.scripts.some((held) => held.id === script)
      ? Effect.succeed(store.account.releases.get(script) ?? [])
      : Effect.fail(new ScriptNotFound({ id: script }));
  /** The history with `live` as its one live release, and the script naming it as current. */
  const serve = (
    script: ScriptId,
    history: ReadonlyArray<Release>,
    live: ReleaseId,
  ) => {
    const { account } = store;
    store.account = {
      ...account,
      scripts: account.scripts.map((held) =>
        held.id === script
          ? { ...held, currentRelease: Option.some(live) }
          : held,
      ),
      releases: new Map(account.releases).set(
        script,
        history.map((release) => ({
          ...release,
          status: release.id === live ? "live" : "archived",
        })),
      ),
    };
  };
  return {
    list: (script, limit) =>
      Effect.map(
        Effect.suspend(() => historyOf(script)),
        (history) =>
          Option.match(limit, {
            onNone: () => history,
            onSome: (most) => history.slice(0, most),
          }),
      ),
    find: (script, release) =>
      Effect.map(
        Effect.suspend(() => historyOf(script)),
        (history) =>
          Option.fromNullable(history.find((held) => held.id === release)),
      ),
    publishLatest: (script) =>
      Effect.map(
        Effect.suspend(() => historyOf(script)),
        (history) => {
          const id = ReleaseId.make(
            Math.max(
              0,
              ...[...store.account.releases.values()].flatMap((releases) =>
                releases.map((release) => release.id),
              ),
            ) + 1,
          );
          const made: Release = {
            id,
            uuid: Option.some(ReleaseUuid.make(`memory-release-${id}`)),
            status: "live",
            author: Option.none(),
            authorEmail: Option.none(),
            note: Option.none(),
            commitSha: Option.none(),
            releasedAt: Option.none(),
            publishedAt: Option.none(),
          };
          serve(script, [made, ...history], id);
        },
      ),
    publish: (script, release) =>
      Effect.map(
        Effect.suspend(() => historyOf(script)),
        (history) => {
          // By its uuid, as the API finds it: an id with another's uuid names nothing.
          if (
            history.some(
              (held) =>
                held.id === release.id &&
                Option.contains(held.uuid, release.uuid),
            )
          ) {
            serve(script, history, release.id);
          }
        },
      ),
  };
};
