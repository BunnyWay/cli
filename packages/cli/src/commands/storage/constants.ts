import * as BunnyStorage from "@bunny.net/storage-sdk";
import { UserError } from "@/core/errors.ts";
import type { StorageZoneModel } from "./api.ts";

export interface StorageRegion {
  code: string;
  name: string;
}

// `.bunny/storage.json` is written by `bunny storage link` and resolved by storage commands.
export const STORAGE_MANIFEST = "storage.json";

export interface StorageZoneManifest {
  id: number;
  name?: string;
}

export const ZONE_TIER_CHOICES = ["hdd", "ssd"] as const;

export const SSD_PRIMARY_REGION = "DE";
/** Main region highlighted first when `storage zones create` asks for one. */
export const DEFAULT_MAIN_REGION = "DE";
export type ZoneTierChoice = (typeof ZONE_TIER_CHOICES)[number];

const ZONE_TIERS: Record<
  ZoneTierChoice,
  { value: 0 | 1; short: string; long: string }
> = {
  hdd: { value: 0, short: "HDD", long: "Standard (HDD)" },
  ssd: { value: 1, short: "SSD", long: "Edge (SSD)" },
};

export function zoneTierValue(choice: ZoneTierChoice): 0 | 1 {
  return ZONE_TIERS[choice].value;
}

export function zoneTierChoice(zone: StorageZoneModel): ZoneTierChoice {
  return zone.ZoneTier === ZONE_TIERS.ssd.value ? "ssd" : "hdd";
}

export function zoneTierLabel(
  zone: StorageZoneModel,
  form: "short" | "long" = "short",
): string {
  const tier = Object.values(ZONE_TIERS).find((t) => t.value === zone.ZoneTier);
  return tier?.[form] ?? "-";
}

/** One row of `GET /storagezone/regions`: a region as one tier offers it. */
export interface StorageRegionRow {
  readonly Code?: string | null;
  readonly Name?: string | null;
  readonly Tier?: number;
  readonly IsMainRegionSupported?: boolean;
  readonly IsS3Supported?: boolean;
  readonly PricePerGigabyte?: number;
}

export interface RegionScope {
  tier?: ZoneTierChoice;
  s3?: boolean;
}

// Stream names its regions from this list; storage commands read the live set from the API.
export const STORAGE_REGIONS: StorageRegion[] = [
  { code: "DE", name: "Frankfurt" },
  { code: "UK", name: "London" },
  { code: "ES", name: "Madrid" },
  { code: "CZ", name: "Prague" },
  { code: "SE", name: "Stockholm" },
  { code: "LA", name: "Los Angeles" },
  { code: "MI", name: "Miami" },
  { code: "NY", name: "New York" },
  { code: "WA", name: "Seattle" },
  { code: "HK", name: "Hong Kong" },
  { code: "SG", name: "Singapore" },
  { code: "SYD", name: "Sydney" },
  { code: "JP", name: "Tokyo" },
  { code: "BR", name: "Sao Paulo" },
  { code: "JH", name: "Johannesburg" },
];

const toRegion = (row: StorageRegionRow): StorageRegion => ({
  code: (row.Code ?? "").toUpperCase(),
  name: row.Name ?? row.Code ?? "",
});

/** The rows of the zone's tier, S3-capable ones only when S3 is on; a zone with no tier set is Standard. */
function tierRows(
  rows: ReadonlyArray<StorageRegionRow>,
  scope: RegionScope,
): StorageRegionRow[] {
  const tier = zoneTierValue(scope.tier ?? "hdd");
  return rows.filter(
    (row) => row.Tier === tier && (!scope.s3 || row.IsS3Supported === true),
  );
}

/** Every region code any tier offers, in the API's order. */
export function allRegions(
  rows: ReadonlyArray<StorageRegionRow>,
): StorageRegion[] {
  const seen = new Map<string, StorageRegion>();
  for (const row of rows) {
    const region = toRegion(row);
    if (region.code && !seen.has(region.code)) seen.set(region.code, region);
  }
  return [...seen.values()];
}

export function mainRegionChoices(
  rows: ReadonlyArray<StorageRegionRow>,
  scope: RegionScope = {},
): StorageRegion[] {
  return tierRows(rows, scope)
    .filter((row) => row.IsMainRegionSupported === true)
    .map(toRegion);
}

/** "Edge (SSD), replication only" for a code no Standard row offers, "No S3" for one no row offers with S3. */
export function regionTierNote(
  rows: ReadonlyArray<StorageRegionRow>,
  code: string,
): string {
  const wanted = code.toUpperCase();
  const mine = rows.filter((row) => (row.Code ?? "").toUpperCase() === wanted);
  if (mine.length === 0) return "-";
  if (!mine.some((row) => row.Tier === zoneTierValue("hdd")))
    return "Edge (SSD), replication only";
  if (!mine.some((row) => row.IsS3Supported)) return "No S3";
  return "-";
}

export function sdkRegionKey(
  code: string | null | undefined,
): string | undefined {
  const wanted = (code ?? "").toLowerCase();
  return Object.entries(BunnyStorage.regions.StorageRegion).find(
    ([, value]) => value === wanted,
  )?.[0];
}

// Replication spans every region the zone's tier and S3 setting allow, minus the primary itself.
export function replicationChoices(
  rows: ReadonlyArray<StorageRegionRow>,
  primaryCode?: string,
  scope: RegionScope = {},
): StorageRegion[] {
  const primary = primaryCode?.toUpperCase();
  return tierRows(rows, scope)
    .map(toRegion)
    .filter((region) => region.code !== primary);
}

/** Replication regions preselected by `storage zones create`, minus any the zone can't use. */
export function suggestedReplicationRegions(
  rows: ReadonlyArray<StorageRegionRow>,
  scope: RegionScope = {},
): string[] {
  const preferred = scope.tier === "ssd" ? ["NY", "MI"] : ["NY", "LA"];
  const available = new Set(
    replicationChoices(rows, undefined, scope).map((region) => region.code),
  );
  return preferred.filter((code) => available.has(code));
}

function scopeLabel(scope: RegionScope): string {
  const tier = scope.tier === "ssd" ? "Edge (SSD)" : "Standard (HDD)";
  return scope.s3 ? `${tier} with S3` : tier;
}

// Uppercase, validate, and drop the primary region from a list of replication codes.
// `existing` is what the zone already replicates to, which stays valid whether or not it is still on offer.
export function normalizeReplicationRegions(
  rows: ReadonlyArray<StorageRegionRow>,
  regions: ReadonlyArray<string>,
  primaryCode?: string,
  scope: RegionScope = {},
  existing: ReadonlyArray<string> = [],
): string[] {
  const primary = primaryCode?.toUpperCase();
  const normalized = regions
    .flatMap((region) => region.split(","))
    .map((region) => region.trim().toUpperCase())
    .filter(Boolean);

  const known = new Set(allRegions(rows).map((region) => region.code));
  const allowed = new Set([
    ...replicationChoices(rows, undefined, scope).map((region) => region.code),
    ...existing.map((region) => region.toUpperCase()),
  ]);
  const rejected = normalized.filter((region) => !allowed.has(region));
  if (rejected.length > 0) {
    const unknown = rejected.filter((region) => !known.has(region));
    if (unknown.length > 0) {
      throw new UserError(
        `Unknown replication region(s): ${unknown.join(", ")}.`,
        `Valid regions: ${[...known].join(", ")}.`,
      );
    }
    throw new UserError(
      `Replication region(s) ${rejected.join(", ")} are not available on ${scopeLabel(scope)} zones.`,
      `Available: ${[...allowed].join(", ")}.`,
    );
  }
  return normalized.filter((region) => region !== primary);
}
