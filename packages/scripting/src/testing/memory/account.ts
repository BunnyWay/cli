import type { Secret } from "../../environment/domain/env-entry.ts";
import type {
  PullZoneId,
  ZoneHostname,
} from "../../pullzone/domain/hostname.ts";
import type { StatedRule } from "../../pullzone/domain/script-rule.ts";
import type { Release } from "../../release/domain/release.ts";
import type { Script, ScriptId } from "../../script/domain/script.ts";
import type { StatisticsReport } from "../../statistics/domain/statistics.ts";

/** Pull zones held in memory: each zone's hostnames, in any order. */
export type MemoryPullZones = ReadonlyMap<
  PullZoneId,
  ReadonlyArray<ZoneHostname>
>;

/**
 * What a pull zone held in memory states beside its hostnames: its name,
 * its origin as the API states one (a type, and a storage zone's id), and
 * its edge rules under the wire's keys, as the pull-zone domain reads
 * them. A zone with no entry states none of it.
 */
export interface MemoryZoneSettings {
  readonly name: string | undefined;
  readonly originType: number | undefined;
  readonly storageZoneId: number | undefined;
  readonly rules: ReadonlyArray<StatedRule>;
}

export type MemoryZonesSettings = ReadonlyMap<PullZoneId, MemoryZoneSettings>;

/**
 * An account that changes: what the in-memory adapters read and write.
 * Adapters built over one store see each other's writes, as the ports of one
 * API do: a script created with a pull zone has a zone the hostnames port
 * reads, and the pull-zones port reads by its name. Each write replaces
 * `account`, `zones` or `zoneSettings`; the seeds they started from are
 * not touched.
 */
export interface MemoryStore {
  account: MemoryAccount;
  zones: MemoryPullZones;
  /** By zone, what `PullZones` reads and writes beside the hostnames. */
  zoneSettings: MemoryZonesSettings;
}

export const memoryStore = (
  account: MemoryAccount,
  zones: MemoryPullZones = new Map(),
  zoneSettings: MemoryZonesSettings = new Map(),
): MemoryStore => ({
  account,
  zones: new Map(zones),
  zoneSettings: new Map(zoneSettings),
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
