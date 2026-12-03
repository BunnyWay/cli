import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Context, type Effect } from "effect";
import type {
  ListedScript,
  NewScript,
  Script,
  ScriptCreationUnread,
  ScriptId,
  ScriptNotFound,
} from "../domain/script.ts";

export interface ScriptRepositoryService {
  /**
   * Scripts of the kinds this family creates, in order of name. On an
   * account with more scripts than the API returns at once it is the first
   * of the API's pages, sorted: some scripts, and not necessarily the first
   * ones by name.
   */
  readonly list: Effect.Effect<ReadonlyArray<ListedScript>, RemoteFailure>;
  /** One script of any kind, with its variables. */
  readonly get: (
    id: ScriptId,
  ) => Effect.Effect<Script, ScriptNotFound | RemoteFailure>;
  /**
   * Makes a script, and a pull zone for it when one is asked for. The
   * script it gives is the one `get` then returns, apart from its dates. A
   * name already in use is not refused when no pull zone is asked for: a
   * second script of that name is made (recorded; with a pull zone, what
   * the API does with a name in use is not known, and nothing is promised).
   * `ScriptCreationUnread` when the API said yes and its answer cannot be
   * read as a script.
   */
  readonly create: (
    script: NewScript,
  ) => Effect.Effect<Script, ScriptCreationUnread | RemoteFailure>;
  /** Deletes a script for good, with its releases, its variables and its secrets. */
  readonly delete: (
    id: ScriptId,
  ) => Effect.Effect<void, ScriptNotFound | RemoteFailure>;
}

/** The scripts of the account. */
export class ScriptRepository extends Context.Tag(
  "@bunny.net/scripting/ScriptRepository",
)<ScriptRepository, ScriptRepositoryService>() {}
