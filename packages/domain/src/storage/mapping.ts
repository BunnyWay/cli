/**
 * From the API's resources to a storage zone: the anti-corruption layer.
 * API quirks are named here, once:
 *
 * - `ZoneTier` 0 is Standard (HDD), 1 is Edge (SSD).
 * - The storage zone lists its pull zones; how one maps to the address it
 *   serves on is the pull zone's business (its mapping), so the use cases
 *   hand this file each one already as `{ id, name, url }`.
 */
import type { StorageRegionModel, StorageZoneModel } from "@bunny.net/api-client-effect-v4-core";
import { Option } from "effect";
import { decodeObject } from "../kernel/errors.ts";
import { type ClientFormat, StorageConnection, StorageZone, type Tier } from "./model.ts";

/** A storage zone as `storage.zones.get` and `storage.zones.create` answer. */
export type ZoneWire = StorageZoneModel;

/** A pull zone serving the zone, as the storage zone shows it. */
export type ServingWire = (typeof StorageZone.Encoded)["pullZones"][number];

/** A main region a zone of `tier` can live in: it takes main zones, and its tier is the zone's. */
export const holdsMainZone = (region: StorageRegionModel, tier: Tier) =>
  region.IsMainRegionSupported !== false && tierOf(region.Tier) === tier;

const OBJECT = "Storage zone";

/**
 * Each tier as the API says it: `ZoneTier`'s value and name, which a region's
 * `Tier` shares. Keyed by `Tier`, so a tier the overlay adds or renames fails
 * to compile here until it's mapped.
 */
export const ZONE_TIERS: Readonly<Record<Tier, { readonly value: number; readonly name: string }>> = {
  hdd: { value: 0, name: "Standard" },
  ssd: { value: 1, name: "Edge" },
};

/** A zone's tier from its `ZoneTier`: anything but Edge's value is Standard, as the API defaults. */
export const tierOf = (zoneTier: number | undefined): Tier => (zoneTier === ZONE_TIERS.ssd.value ? "ssd" : "hdd");
export const zoneTierName = (tier: Tier) => ZONE_TIERS[tier].name;

export const storageZoneFromResources = (zone: ZoneWire, pullZones: ReadonlyArray<ServingWire>) => {
  const region = zone.Region ?? "";
  const encoded: typeof StorageZone.Encoded = {
    id: zone.Id ?? 0,
    name: zone.Name ?? "",
    region,
    tier: tierOf(zone.ZoneTier),
    replicas: [...(zone.ReplicationRegions ?? [])],
    pullZones: [...pullZones],
    connection: {
      hostname: zone.StorageHostname ?? "storage.bunnycdn.com",
      region: region.toLowerCase(),
      password: zone.Password ?? "",
    },
  };

  return decodeObject(StorageZone, OBJECT, zone.Id)(encoded);
};

/** `StorageZoneType` 1: the zone takes S3 requests. */
const S3_SUPPORTED = 1;

/**
 * How to connect to a zone. The S3 endpoint is the zone's `S3Hostname`, else
 * its region's (`https://de-s3.storage.bunnycdn.com`), as the released CLI made it.
 */
export const connectionFromZone = (zone: ZoneWire, options: { readonly readOnly: boolean; readonly show: boolean }) => {
  const region = (zone.Region ?? "").toLowerCase();
  const hostname = zone.StorageHostname ?? "storage.bunnycdn.com";
  const password = (options.readOnly ? zone.ReadOnlyPassword : zone.Password) ?? null;
  const s3Host = zone.S3Hostname || `${region}-s3.storage.bunnycdn.com`;
  const encoded: typeof StorageConnection.Encoded = {
    id: zone.Id ?? 0,
    hostname,
    baseUrl: `https://${hostname}/${zone.Name ?? ""}/`,
    username: zone.Name ?? "",
    region,
    readOnly: options.readOnly,
    password: options.show ? password : null,
    s3Endpoint:
      zone.StorageZoneType === S3_SUPPORTED ? (/^https?:\/\//.test(s3Host) ? s3Host : `https://${s3Host}`) : null,
  };

  return decodeObject(StorageConnection, OBJECT, zone.Id)(encoded);
};

/** Single-quote a value for a shell's `eval`, escaping any quote inside it. */
const shellQuoted = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;

/**
 * A client's config for a connection, from the overlay's template (content/storage/formats).
 * Undefined when the client needs S3 and the zone has none, or the password is missing.
 */
export const renderClientConfig = (
  format: ClientFormat,
  connection: StorageConnection,
  sdkRegions: Readonly<Record<string, string>>,
): string | undefined => {
  const password = Option.getOrUndefined(connection.password);
  const endpoint = Option.getOrUndefined(connection.s3Endpoint);
  if (password === undefined || (format.needs === "s3" && endpoint === undefined)) return undefined;
  const sdkRegion = sdkRegions[connection.region];
  const values: Record<string, string> = {
    zone: connection.username,
    username: connection.username,
    password,
    endpoint: endpoint ?? "",
    endpointHost: (endpoint ?? "").replace(/^https?:\/\//, ""),
    region: connection.region,
    hostname: connection.hostname,
    sdkRegion: sdkRegion ? `BunnyStorageSDK.regions.StorageRegion.${sdkRegion}` : JSON.stringify(connection.region),
  };
  return format.lines
    .map((line) =>
      line.replace(/\{([a-zA-Z]+)\}/g, (whole, key: string) => {
        const value = values[key];
        if (value === undefined) return whole;
        return format.shellQuote ? shellQuoted(value) : value;
      }),
    )
    .join("\n");
};
