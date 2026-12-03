import type { Secret } from "../../environment/domain/env-entry.ts";
import type { Release } from "../../release/domain/release.ts";
import type { Script, ScriptId } from "../../script/domain/script.ts";
import type { StatisticsReport } from "../../statistics/domain/statistics.ts";

/** An account held in memory: what the in-memory adapters read. */
export interface MemoryAccount {
  readonly scripts: ReadonlyArray<Script>;
  /** Secrets by script. A script with no entry has none. */
  readonly secrets: ReadonlyMap<ScriptId, ReadonlyArray<Secret>>;
  /** Histories by script, newest first, without the releases someone deleted. A script with no entry was never released. */
  readonly releases: ReadonlyMap<ScriptId, ReadonlyArray<Release>>;
  /** Reports by script, over the one window the account knows. A script with no entry served nothing. */
  readonly statistics: ReadonlyMap<
    ScriptId,
    { readonly byDay: StatisticsReport; readonly byHour: StatisticsReport }
  >;
}
