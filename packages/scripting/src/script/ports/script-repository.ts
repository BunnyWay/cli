import type { RemoteFailure } from "@bunny.net/effect-kit/api";
import { Context, type Effect } from "effect";
import type {
  ListedScript,
  Script,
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
  /** Deletes a script for good, with its releases, its variables and its secrets. */
  readonly delete: (
    id: ScriptId,
  ) => Effect.Effect<void, ScriptNotFound | RemoteFailure>;
}

/** The scripts of the account. */
export class ScriptRepository extends Context.Tag(
  "@bunny.net/scripting/ScriptRepository",
)<ScriptRepository, ScriptRepositoryService>() {}
