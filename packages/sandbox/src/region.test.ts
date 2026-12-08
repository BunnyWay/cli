import { afterEach, describe, expect, test } from "bun:test";
import { ApiError } from "@bunny.net/openapi-client";
import { RegionLookupError } from "./errors.ts";
import { mcClient } from "./provision.ts";
import {
  coreApiUrlFor,
  distanceKm,
  findNearestRegion,
  suggestRegion,
  type UserLocation,
} from "./region.ts";

const geo = (
  RegionCode: string,
  CountryCode: string,
  Latitude: number,
  Longitude: number,
) => ({ RegionCode, CountryCode, Latitude, Longitude });

const FRANKFURT = geo("DE", "DE", 50.11, 8.68);
const WARSAW = geo("PL", "PL", 52.23, 21.01);
const NEW_YORK = geo("NY", "US", 40.71, -74.0);
const LOS_ANGELES = geo("LA", "US", 34.05, -118.24);
const GEO = [FRANKFURT, WARSAW, NEW_YORK, LOS_ANGELES];

const mc = (...ids: string[]) => ids.map((id) => ({ id, hasCapacity: true }));

const LJUBLJANA: UserLocation = { lat: 46.06, lng: 14.51, country: "SI" };
const KRAKOW: UserLocation = { lat: 50.06, lng: 19.94, country: "PL" };
const SEATTLE: UserLocation = { lat: 47.61, lng: -122.33, country: "US" };

describe("distanceKm", () => {
  test("measures the great-circle distance", () => {
    expect(distanceKm(50.11, 8.68, 50.11, 8.68)).toBe(0);
    expect(distanceKm(50.11, 8.68, 52.23, 21.01)).toBeCloseTo(893, -1);
  });
});

describe("suggestRegion", () => {
  test("picks the nearest region when the user's country has none", () => {
    expect(suggestRegion(mc("DE", "PL", "NY"), GEO, LJUBLJANA)).toBe("DE");
    expect(suggestRegion(mc("DE", "PL", "NY", "LA"), GEO, SEATTLE)).toBe("LA");
  });

  test("prefers a region in the user's country, the nearest of them", () => {
    expect(
      suggestRegion(mc("DE", "PL"), GEO, { ...LJUBLJANA, country: "pl" }),
    ).toBe("PL");
    expect(
      suggestRegion(mc("DE", "NY", "LA"), GEO, { ...KRAKOW, country: "US" }),
    ).toBe("NY");
  });

  test("skips regions without capacity or missing from the geo list", () => {
    expect(
      suggestRegion(
        [
          { id: "PL", hasCapacity: false },
          { id: "XX", hasCapacity: true },
          ...mc("NY"),
        ],
        GEO,
        KRAKOW,
      ),
    ).toBe("NY");
    expect(suggestRegion([{ id: "DE" }], GEO, KRAKOW)).toBeNull();
  });

  test("gives null without a candidate", () => {
    expect(suggestRegion([], GEO, KRAKOW)).toBeNull();
    expect(suggestRegion(mc("DE"), [], KRAKOW)).toBeNull();
  });
});

describe("coreApiUrlFor", () => {
  test("leaves the core client's default root when no override is set", () => {
    expect(coreApiUrlFor(undefined)).toBeUndefined();
  });

  test("strips the /mc suffix and trailing slashes", () => {
    expect(coreApiUrlFor("https://api.example.test/mc/")).toBe(
      "https://api.example.test",
    );
    expect(coreApiUrlFor("https://api.example.test")).toBe(
      "https://api.example.test",
    );
  });

  test("strips repeated trailing slashes", () => {
    expect(coreApiUrlFor("https://api.example.test/mc///")).toBe(
      "https://api.example.test",
    );
    expect(coreApiUrlFor("/".repeat(100_000))).toBe("");
    expect(coreApiUrlFor(`${"/".repeat(100_000)}x`)).toBe(
      `${"/".repeat(100_000)}x`,
    );
  });
});

describe("findNearestRegion", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

  type Route = (req: Request) => Response | Promise<Response>;

  // openapi-fetch hands fetch a Request, which carries the lookup's signal.
  function mockApi(routes: Record<string, Route>): string[] {
    const seen: string[] = [];
    globalThis.fetch = (async (input: Request) => {
      const url = new URL(input.url);
      seen.push(url.pathname);
      const route = routes[url.pathname];
      return route ? route(input) : json({ detail: "not found" }, 404);
    }) as typeof fetch;
    return seen;
  }

  const auth = { apiKey: "test-key", apiUrl: "https://api.example.test/mc" };

  test("picks the nearest region with capacity", async () => {
    const seen = mockApi({
      "/mc/regions": () =>
        json({ items: [{ id: "PL", hasCapacity: false }, ...mc("DE", "NY")] }),
      "/region": () => json(GEO),
      "/tools/latlng": () => json(KRAKOW),
    });
    expect(await findNearestRegion(mcClient(auth), auth)).toBe("DE");
    expect(seen.sort()).toEqual(["/mc/regions", "/region", "/tools/latlng"]);
  });

  test("throws RegionLookupError when the location lookup fails", async () => {
    mockApi({
      "/mc/regions": () => json({ items: mc("DE") }),
      "/region": () => json(GEO),
      "/tools/latlng": () => json({}, 500),
    });
    await expect(findNearestRegion(mcClient(auth), auth)).rejects.toThrow(
      RegionLookupError,
    );
  });

  test("throws RegionLookupError when no region has capacity", async () => {
    mockApi({
      "/mc/regions": () => json({ items: [{ id: "DE", hasCapacity: false }] }),
      "/region": () => json(GEO),
      "/tools/latlng": () => json(KRAKOW),
    });
    await expect(findNearestRegion(mcClient(auth), auth)).rejects.toThrow(
      RegionLookupError,
    );
  });

  test("throws RegionLookupError when the regions API errors", async () => {
    mockApi({
      "/region": () => json(GEO),
      "/tools/latlng": () => json(KRAKOW),
    });
    await expect(findNearestRegion(mcClient(auth), auth)).rejects.toThrow(
      RegionLookupError,
    );
  });

  test("throws RegionLookupError when the location has no coordinates", async () => {
    mockApi({
      "/mc/regions": () => json({ items: mc("DE") }),
      "/region": () => json(GEO),
      "/tools/latlng": () => json({ country: "PL" }),
    });
    await expect(findNearestRegion(mcClient(auth), auth)).rejects.toThrow(
      "could not locate the caller",
    );
  });

  test("lets an auth failure through as the API error", async () => {
    mockApi({
      "/mc/regions": () => json({ detail: "bad key" }, 401),
      "/region": () => json(GEO),
      "/tools/latlng": () => json(KRAKOW),
    });
    const err = await findNearestRegion(mcClient(auth), auth).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ApiError);
    expect(err).not.toBeInstanceOf(RegionLookupError);
  });

  test("rejects with the caller's reason when aborted mid-lookup", async () => {
    const controller = new AbortController();
    let inFlight = () => {};
    const started = new Promise<void>((resolve) => {
      inFlight = resolve;
    });
    // Like a real fetch: settles only when the request's signal aborts.
    const hang: Route = (req) => {
      inFlight();
      return new Promise((_, reject) => {
        req.signal.addEventListener("abort", () => reject(req.signal.reason));
      });
    };
    mockApi({ "/mc/regions": hang, "/region": hang, "/tools/latlng": hang });

    const lookup = findNearestRegion(mcClient(auth), auth, controller.signal);
    await started;
    controller.abort(new Error("cancelled"));
    await expect(lookup).rejects.toThrow("cancelled");
  });
});
