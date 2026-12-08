import { describe, expect, test } from "bun:test";
import { Either, Option } from "effect";
import { type RegionCode, regionCodeFrom } from "../domain/access.ts";
import { StorageEndpoint, storageEndpointFrom } from "../domain/endpoint.ts";
import { StorageRegionUnsupported } from "../domain/failures.ts";
import { baseFor, STORAGE_REGIONS } from "./http-stored-assets.ts";

/**
 * The choice of address, alone: this file builds no client and no
 * transport, so nothing in it can send. It is the path every real sync
 * takes to a storage host, held without a request being made.
 */

const region = (text: string): RegionCode =>
  Option.getOrThrow(regionCodeFrom(text));

const made = (override: Option.Option<string>): StorageEndpoint =>
  Either.getOrThrow(
    storageEndpointFrom({ override, apiElsewhere: Option.none() }),
  );

const REGIONS = made(Option.none());
const OVERRIDE = made(Option.some("http://127.0.0.1:8080"));

/** The nine storage hosts, written out: what `@bunny.net/storage-sdk` 0.3.1 names for each region. */
const HOSTS: ReadonlyArray<readonly [code: string, address: string]> = [
  ["de", "https://storage.bunnycdn.com/"],
  ["uk", "https://uk.storage.bunnycdn.com/"],
  ["ny", "https://ny.storage.bunnycdn.com/"],
  ["la", "https://la.storage.bunnycdn.com/"],
  ["sg", "https://sg.storage.bunnycdn.com/"],
  ["se", "https://se.storage.bunnycdn.com/"],
  ["br", "https://br.storage.bunnycdn.com/"],
  ["jh", "https://jh.storage.bunnycdn.com/"],
  ["syd", "https://syd.storage.bunnycdn.com/"],
];

const UNKNOWN = ["zz", "xx", "dee", "us", "eu", "ber"];

describe("baseFor", () => {
  test.each(HOSTS)("under the region table, %s is %s", (code, address) => {
    expect(
      Either.map(baseFor(REGIONS, region(code)), (base) => base.href),
    ).toEqual(Either.right(address));
  });

  test("the rows above are the whole table, and each is the table's own address", () => {
    expect(Object.keys(STORAGE_REGIONS).sort()).toEqual(
      HOSTS.map(([code]) => code).sort(),
    );
    for (const [code, address] of HOSTS) {
      expect([
        code,
        new URL(STORAGE_REGIONS[code] ?? "http://none").href,
      ]).toEqual([code, address]);
    }
  });

  test.each(
    HOSTS,
  )("under an override, %s is the override's address and never %s", (code) => {
    expect(
      Either.map(baseFor(OVERRIDE, region(code)), (base) => base.href),
    ).toEqual(Either.right("http://127.0.0.1:8080/"));
  });

  test.each(
    UNKNOWN,
  )("a region that is not in the table, %s, is refused under the region table", (code) => {
    expect(baseFor(REGIONS, region(code))).toEqual(
      Either.left(new StorageRegionUnsupported({ region: region(code) })),
    );
  });

  test.each(
    UNKNOWN,
  )("and %s is refused under an override too: the table is asked whichever endpoint is in force", (code) => {
    expect(baseFor(OVERRIDE, region(code))).toEqual(
      Either.left(new StorageRegionUnsupported({ region: region(code) })),
    );
  });

  test("a region's code is looked up as its own entry, never as something the table inherits", () => {
    // A cast, since no region code is made of these: the lookup itself must not find them.
    for (const name of [
      "constructor",
      "toString",
      "__proto__",
      "hasOwnProperty",
    ]) {
      expect(Either.isLeft(baseFor(REGIONS, name as RegionCode))).toBe(true);
      expect(Either.isLeft(baseFor(OVERRIDE, name as RegionCode))).toBe(true);
    }
  });

  describe("an endpoint that storageEndpointFrom did not make", () => {
    const ELSEWHERE = "https://elsewhere.example";

    test("the genuine one, beside them, is taken", () => {
      expect(Either.isRight(baseFor(OVERRIDE, region("de")))).toBe(true);
    });

    test("an object of the same shape, cast, with another address: refused before a host is chosen", () => {
      const forged = { override: Option.some(ELSEWHERE) } as StorageEndpoint;
      expect(() => baseFor(forged, region("de"))).toThrow(
        "storageEndpointFrom did not make",
      );
    });

    test("a copy of a genuine one made with Object.assign: refused", () => {
      const copy = Object.assign({}, OVERRIDE);
      // The address is behind a private field: a copy takes nothing of it.
      expect(Object.keys(copy)).toEqual([]);
      expect(() => baseFor(copy, region("de"))).toThrow(
        "storageEndpointFrom did not make",
      );
    });

    test("a structural copy on the class's own prototype, with another address: refused", () => {
      const structural: StorageEndpoint = Object.create(
        StorageEndpoint.prototype,
        { override: { value: Option.some(ELSEWHERE) } },
      );
      expect(structural instanceof StorageEndpoint).toBe(true);
      expect(() => baseFor(structural, region("de"))).toThrow(
        "storageEndpointFrom did not make",
      );
    });

    test("a genuine one cannot be aimed elsewhere after it was made", () => {
      const held = OVERRIDE.override;
      expect(() => {
        Object.assign(held, { value: ELSEWHERE });
      }).not.toThrow();
      // What was changed is a copy the getter handed out: the endpoint answers the address it was made with.
      expect(Either.getOrThrow(baseFor(OVERRIDE, region("de"))).origin).toBe(
        Option.getOrThrow(OVERRIDE.override),
      );
      expect(Option.getOrThrow(OVERRIDE.override)).not.toBe(ELSEWHERE);
    });

    test("the class's own getter cannot be replaced", () => {
      expect(() => {
        Object.defineProperty(StorageEndpoint.prototype, "override", {
          get: () => Option.some(ELSEWHERE),
        });
      }).toThrow();
      expect(Option.getOrThrow(OVERRIDE.override)).not.toBe(ELSEWHERE);
    });

    test("a forged one is refused for a region that is not in the table too: the check comes first", () => {
      const forged = { override: Option.some(ELSEWHERE) } as StorageEndpoint;
      expect(() => baseFor(forged, region("zz"))).toThrow(
        "storageEndpointFrom did not make",
      );
    });
  });
});
