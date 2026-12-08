import { describe, expect } from "bun:test";
import { effectTest } from "@bunny.net/effect-kit/testing";
import { HttpClient } from "@effect/platform";
import { Cause, Effect, Either, Exit, Option, Redacted } from "effect";
import {
  regionCodeFrom,
  zoneNameFrom,
  zonePasswordFrom,
} from "../storage/domain/access.ts";
import { createFakeStorage } from "./fake-api/storage.ts";
import {
  guardedStorageHttp,
  NotLoopback,
  storageEndpointAt,
  storageListener,
  storedAssetsOverListener,
  tracedStorageHttp,
  zoneMarkerOverListener,
} from "./storage.ts";

/**
 * The loopback helper's own test: the guard every storage test relies on
 * is shown to refuse, and to let loopback through.
 */

/** Whether a failed exit holds the guard's own refusal, somewhere in what it failed with. */
const refusedByGuard = (exit: Exit.Exit<unknown, unknown>): boolean => {
  if (!Exit.isFailure(exit)) return false;
  const seen = new Set<unknown>();
  const holds = (value: unknown): boolean => {
    if (value instanceof NotLoopback) return true;
    if (typeof value !== "object" || value === null || seen.has(value)) {
      return false;
    }
    seen.add(value);
    return "cause" in value && holds(value.cause);
  };
  return [...Cause.failures(exit.cause), ...Cause.defects(exit.cause)].some(
    holds,
  );
};

describe("the loopback guard of the storage tests", () => {
  // Reserved names: nothing resolves them, and the guard refuses before anything would ask.
  for (const url of [
    "http://storage.invalid/zone/",
    "https://storage.invalid/zone/",
    "http://localhost.invalid:8080/zone/",
    "http://127.0.0.1.invalid/zone/",
  ]) {
    effectTest(
      `a request to ${url} fails on the guard, before anything is sent`,
      () =>
        Effect.gen(function* () {
          const exit = yield* Effect.exit(
            Effect.flatMap(HttpClient.HttpClient, (http) => http.get(url)).pipe(
              Effect.scoped,
              Effect.provide(guardedStorageHttp),
            ),
          );
          // The guard's own refusal, and not a failure to resolve or to connect.
          expect(refusedByGuard(exit)).toBe(true);
        }),
    );
  }

  effectTest(
    "the traced transport is behind the same guard: a request elsewhere is refused before anything is sent, and before anything is traced as answered",
    () =>
      Effect.gen(function* () {
        const kinds: string[] = [];
        const exit = yield* Effect.exit(
          Effect.flatMap(HttpClient.HttpClient, (http) =>
            http.get("http://storage.invalid/zone/"),
          ).pipe(
            Effect.scoped,
            Effect.provide(
              tracedStorageHttp((event) => kinds.push(event.kind)),
            ),
          ),
        );
        expect(refusedByGuard(exit)).toBe(true);
        expect(kinds).not.toContain("response");
      }),
  );

  effectTest(
    "a request to a loopback literal goes through, and is not the guard's to refuse",
    () =>
      Effect.gen(function* () {
        const fake = createFakeStorage();
        const { baseUrl } = yield* storageListener(fake);
        expect(baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
        const response = yield* Effect.flatMap(HttpClient.HttpClient, (http) =>
          http.get(`${baseUrl}/assets/`),
        ).pipe(Effect.provide(guardedStorageHttp));
        // No key was sent: the host answered, which is all this row is for.
        expect(response.status).toBe(401);
        expect(fake.log).toHaveLength(1);
      }),
  );
});

describe("the helper's listener and endpoint", () => {
  effectTest(
    "each run of storedAssetsOverListener has a storage host of its own",
    () =>
      Effect.gen(function* () {
        const one = yield* storedAssetsOverListener();
        const other = yield* storedAssetsOverListener();
        expect(one.fake).not.toBe(other.fake);
        expect(one.baseUrl).not.toBe(other.baseUrl);
        one.fake.state.zones.get("assets")?.files.clear();
        expect(
          other.fake.state.zones.get("assets")?.files.size,
        ).toBeGreaterThan(0);
      }),
  );

  effectTest(
    "each run of zoneMarkerOverListener has a storage host of its own, and its two ports reach that one host",
    () =>
      Effect.gen(function* () {
        const one = yield* zoneMarkerOverListener();
        const other = yield* zoneMarkerOverListener();
        expect(one.fake).not.toBe(other.fake);
        expect(one.baseUrl).not.toBe(other.baseUrl);
        const password = one.fake.state.zones.get("assets")?.password ?? "";
        const access = {
          region: Option.getOrThrow(regionCodeFrom("DE")),
          zone: Either.getOrThrow(zoneNameFrom("assets")),
          password: zonePasswordFrom(Redacted.make(password)),
        };
        yield* one.marker.read(access);
        yield* one.assets.list(access, () => true);
        expect(one.fake.log.length).toBeGreaterThan(1);
        expect(other.fake.log).toEqual([]);
        // A host that is handed in is the one that is served.
        const given = createFakeStorage();
        expect((yield* zoneMarkerOverListener(given)).fake).toBe(given);
      }),
  );

  effectTest(
    "the endpoint is the context's own, made by its constructor for the listener's address",
    () =>
      Effect.gen(function* () {
        const { baseUrl } = yield* storageListener(createFakeStorage());
        expect(storageEndpointAt(baseUrl).override).toEqual(
          Option.some(baseUrl),
        );
        expect(() =>
          storageEndpointAt("https://storage.bunnycdn.com"),
        ).toThrow();
      }),
  );
});
