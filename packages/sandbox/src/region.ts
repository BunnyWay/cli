import {
  ApiError,
  createCoreClient,
  type createMcClient,
} from "@bunny.net/openapi-client";
import type { components as CoreComponents } from "@bunny.net/openapi-client/core";
import type { components as McComponents } from "@bunny.net/openapi-client/magic-containers";
import { RegionLookupError } from "./errors.ts";
import { resolveApiKey } from "./provision.ts";
import type { SandboxAuth } from "./types.ts";

type McClient = ReturnType<typeof createMcClient>;
type McRegion = Pick<McComponents["schemas"]["Region"], "id" | "hasCapacity">;
type GeoRegion = Pick<
  CoreComponents["schemas"]["RegionModel"],
  "RegionCode" | "CountryCode" | "Latitude" | "Longitude"
>;

/** Where the caller is, from GET /tools/latlng (the serving edge POP and the caller's country by IP). */
export interface UserLocation {
  lat: number;
  lng: number;
  country?: string;
}

const LOOKUP_TIMEOUT_MS = 5000;
const MC_REGIONS_LIST_LIMIT = 200;
const EARTH_RADIUS_KM = 6371;

/** Great-circle distance in km between two points given in degrees. */
export function distanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const rad = (deg: number): number => (deg * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * The nearest Magic Containers region with capacity, preferring one in the
 * user's own country when there is one. Same rule the dashboard uses to
 * preselect a region. Null when no region qualifies.
 */
export function suggestRegion(
  mcRegions: McRegion[],
  geoRegions: GeoRegion[],
  location: UserLocation,
): string | null {
  const geoByCode = new Map(
    geoRegions.map((region) => [region.RegionCode, region]),
  );
  const candidates = mcRegions.flatMap((mcRegion) => {
    const geo =
      mcRegion.id && mcRegion.hasCapacity
        ? geoByCode.get(mcRegion.id)
        : undefined;
    return geo?.Latitude !== undefined && geo.Longitude !== undefined
      ? [geo]
      : [];
  });

  const country = location.country?.toUpperCase();
  const inCountry = country
    ? candidates.filter(
        (region) => region.CountryCode?.toUpperCase() === country,
      )
    : [];
  const pool = inCountry.length ? inCountry : candidates;

  let nearest: GeoRegion | null = null;
  let nearestKm = Infinity;
  for (const region of pool) {
    const km = distanceKm(
      location.lat,
      location.lng,
      region.Latitude ?? 0,
      region.Longitude ?? 0,
    );
    if (km < nearestKm) {
      nearest = region;
      nearestKm = km;
    }
  }
  return nearest?.RegionCode ?? null;
}

/**
 * The sandbox's `apiUrl` overrides the Magic Containers base URL, but the
 * region list and caller location are core endpoints at the API root, so drop
 * the `/mc` suffix. Undefined keeps the core client's default root.
 */
export function coreApiUrlFor(
  mcApiUrl: string | undefined,
): string | undefined {
  if (mcApiUrl === undefined) return undefined;
  // A loop, not /\/+$/: that regex is quadratic on long runs of slashes.
  let end = mcApiUrl.length;
  while (end > 0 && mcApiUrl[end - 1] === "/") end--;
  const url = mcApiUrl.slice(0, end);
  return url.endsWith("/mc") ? url.slice(0, -3) : url;
}

/**
 * The nearest region with capacity for a new sandbox. Throws
 * RegionLookupError when a lookup fails or no region qualifies. An auth
 * failure throws the API's ApiError as is, and an aborted caller signal
 * rejects with its reason.
 */
export async function findNearestRegion(
  client: McClient,
  auth: SandboxAuth,
  signal?: AbortSignal,
): Promise<string> {
  const timeout = AbortSignal.timeout(LOOKUP_TIMEOUT_MS);
  const lookupSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;

  let region: string | null;
  try {
    const core = createCoreClient({
      apiKey: resolveApiKey(auth),
      apiUrl: coreApiUrlFor(auth.apiUrl),
      verbose: auth.verbose,
      userAgent: "bunny-sandbox-sdk",
      onDebug: auth.onDebug,
    });
    const [mc, geo, location] = await Promise.all([
      client.GET("/regions", {
        params: { query: { limit: MC_REGIONS_LIST_LIMIT } },
        signal: lookupSignal,
      }),
      core.GET("/region", { signal: lookupSignal }),
      core.GET("/tools/latlng", { signal: lookupSignal }),
    ]);
    const caller = location.data;
    if (
      !caller ||
      !Number.isFinite(caller.lat) ||
      !Number.isFinite(caller.lng)
    ) {
      throw new Error("could not locate the caller");
    }
    region = suggestRegion(mc.data?.items ?? [], geo.data ?? [], caller);
  } catch (err) {
    if (signal?.aborted) throw signal.reason;
    // A bad key fails the create call too, so picking a region would not help.
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      throw err;
    }
    const reason = err instanceof Error ? err.message : String(err);
    throw new RegionLookupError(
      `Could not determine the nearest region (${reason}).`,
      err,
    );
  }
  if (!region) {
    throw new RegionLookupError("No region with capacity was found.");
  }
  if (auth.verbose) {
    auth.onDebug?.(`Using region ${region}, the nearest with capacity.`);
  }
  return region;
}
