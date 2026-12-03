import type { Secret } from "../../environment/domain/env-entry.ts";
import type { Release } from "../../release/domain/release.ts";
import type { Script, ScriptId } from "../../script/domain/script.ts";
import type { StatisticsReport } from "../../statistics/domain/statistics.ts";

/**
 * An account that changes: what the in-memory adapters read and write.
 * Adapters built over one store see each other's writes, as the ports of one
 * API do. Each write replaces `account`; the seed it started from is not touched.
 */
export interface MemoryStore {
  account: MemoryAccount;
}

export const memoryStore = (account: MemoryAccount): MemoryStore => ({
  account,
});

/** An adapter given a plain account keeps a store of its own. */
export const storeOf = (source: MemoryAccount | MemoryStore): MemoryStore =>
  "account" in source ? source : memoryStore(source);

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
